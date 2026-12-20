#!/usr/bin/env node
/**
 * gen-bdd-shadow.mjs — BDD shadow mirror generator (self-contained, zero deps).
 *
 * The manifest `scripts/bdd-shadow.json` is the only mapping source: one src
 * file = one mirror. Mirror content is derived from the source, so the same
 * source plus the same manifest yields the same bytes (idempotent).
 *
 *   node scripts/gen-bdd-shadow.mjs            print usage, exit 0
 *   node scripts/gen-bdd-shadow.mjs --init     scan srcRoots and rebuild manifest
 *   node scripts/gen-bdd-shadow.mjs --write    write every mirror from the manifest
 *   node scripts/gen-bdd-shadow.mjs --check    compare only; drift exits 1
 *
 * Mirror header (Gherkin comments, parsed by test/bdd-shadow.test.mjs):
 *   # @bdd-source: src/a.ts
 *   # @bdd-anchor: <exported symbol>   (>=1, at most 6)
 *   # @bdd-hash: <sha256/12>           (source fingerprint after normalisation)
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST_PATH = join(ROOT, 'scripts', 'bdd-shadow.json')
const DEFAULT_ROOTS = ['src']
const DEFAULT_EXT = ['.ts', '.tsx']
const SKIP_DIRS = new Set(['node_modules', 'lib', 'dist', 'assets', 'coverage', '.git'])

const USAGE = [
  'gen-bdd-shadow — BDD shadow mirror generator',
  '',
  '  node scripts/gen-bdd-shadow.mjs --init     scan srcRoots, rebuild manifest',
  '  node scripts/gen-bdd-shadow.mjs --write    write all mirrors',
  '  node scripts/gen-bdd-shadow.mjs --check    compare only; drift exits 1',
].join('\n')

const args = process.argv.slice(2)
const CHECK = args.includes('--check')
const INIT = args.includes('--init')
const WRITE = args.includes('--write')

if (args.length === 0) { console.log(USAGE); process.exit(0) }

const rel = (p) => p.split('\\').join('/')
const mirrorOf = (src) => 'bdd/' + src.replace(/\.[^./\\]+$/, '') + '.feature'

const ANCHORS = [
  /^\s*export\s+(?:declare\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
  /^\s*export\s+(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/,
  /^\s*export\s+(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
  /^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/,
]

function anchorsOf(text) {
  const found = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue
    const reexport = line.match(/^\s*export\s*\{([^}]*)\}/)
    if (reexport) {
      for (const part of reexport[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()
        if (name && /^[A-Za-z_$][\w$]*$/.test(name) && !found.includes(name)) found.push(name)
      }
      continue
    }
    for (const re of ANCHORS) {
      const m = line.match(re)
      if (m && !found.includes(m[1])) { found.push(m[1]); break }
    }
  }
  return found.length ? found.slice(0, 6) : ['module']
}

function normalizeForHash(text) {
  return text.replace(/\r\n/g, '\n').replace(/(STAR_VERSION\s*=\s*)(['"])[^'"]*\2/g, "$1'<ver>'")
}

function hashOf(text) {
  return createHash('sha256').update(normalizeForHash(text)).digest('hex').slice(0, 12)
}

function scanSources(roots) {
  const out = []
  const walk = (dir, depth) => {
    if (depth > 12) return
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue
        walk(join(dir, e.name), depth + 1)
        continue
      }
      const name = e.name
      const dot = name.lastIndexOf('.')
      if (dot < 0 || !DEFAULT_EXT.includes(name.slice(dot))) continue
      if (name.endsWith('.d.ts')) continue
      out.push(rel(join(dir, name).slice(ROOT.length + 1)))
    }
  }
  for (const root of roots) walk(join(ROOT, root), 0)
  return out.sort()
}

function render(src) {
  const text = readFileSync(join(ROOT, src), 'utf8')
  const anchors = anchorsOf(text)
  const mirror = mirrorOf(src)
  const name = src.replace(/\.[^./\\]+$/, '').replace(/^src\//, '')
  const lines = [
    '# @bdd-source: ' + src,
    ...anchors.map((a) => '# @bdd-anchor: ' + a),
    '# @bdd-hash: ' + hashOf(text),
    '',
    'Feature: ' + name,
    '  作为本仓维护者',
    '  我需要 ' + src + ' 的对外行为被规格化描述',
    '  以便该文件的公开契约被改动时能先被门禁拦下',
    '',
    '  Scenario: 【现状】' + name + ' 的导出面与锚点一致',
    '    Given 源码文件 "' + src + '" 存在于当前工作树',
    '    And 其导出面包含 ' + anchors.map((a) => '`' + a + '`').join('、'),
    '    When 运行本仓门禁测试（含 test/bdd-shadow.test.mjs）',
    '    Then 镜像 ' + mirror + ' 的锚点与源码导出一一对应',
    '',
    '  Scenario: 【现状】' + name + ' 的镜像与源码同 commit 维护',
    '    Given 源码文件 "' + src + '" 的内容指纹记录在镜像头部',
    '    When 源码被修改而镜像未随之重生成',
    '    Then `npm run bdd:check` 列出该镜像漂移并退码 1',
    '',
  ]
  return { content: lines.join('\n'), mirror }
}

function writeManifest(manifest) {
  const payload = {
    $schema: 'bdd-shadow/1',
    repo: manifest.repo,
    srcRoots: manifest.srcRoots,
    extensions: manifest.extensions,
    expect: manifest.expect,
    mirrors: manifest.mirrors,
  }
  mkdirSync(dirname(MANIFEST_PATH), { recursive: true })
  writeFileSync(MANIFEST_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8')
}

if (INIT) {
  const manifest = existsSync(MANIFEST_PATH)
    ? JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
    : { repo: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).name, srcRoots: DEFAULT_ROOTS, extensions: DEFAULT_EXT, mirrors: [] }
  const roots = manifest.srcRoots?.length ? manifest.srcRoots : DEFAULT_ROOTS
  const files = scanSources(roots)
  manifest.srcRoots = roots
  manifest.extensions = DEFAULT_EXT
  manifest.mirrors = files.map((src) => ({ src, mirror: mirrorOf(src) }))
  const anchors = files.reduce((n, src) => n + anchorsOf(readFileSync(join(ROOT, src), 'utf8')).length, 0)
  manifest.expect = { files: files.length, mirrors: files.length, anchors }
  writeManifest(manifest)
  console.log('gen-bdd-shadow --init: ' + files.length + ' mirror(s) listed (' + manifest.repo + ')')
  process.exit(0)
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))

if (!CHECK && !WRITE) { console.log(USAGE); process.exit(0) }

let drift = 0
let written = 0
for (const entry of manifest.mirrors) {
  const srcPath = join(ROOT, entry.src)
  if (!existsSync(srcPath)) { console.error('missing source: ' + entry.src); process.exit(2) }
  const { content } = render(entry.src)
  const target = join(ROOT, entry.mirror)
  let current = ''
  try { current = readFileSync(target, 'utf8') } catch { current = '' }
  if (current === content) continue
  if (CHECK) {
    console.error('drift: ' + entry.mirror)
    drift++
    continue
  }
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
  written++
}

if (CHECK) {
  if (drift > 0) {
    console.error('gen-bdd-shadow --check: ' + drift + ' mirror(s) drifted')
    process.exit(1)
  }
  console.log('gen-bdd-shadow --check: ' + manifest.mirrors.length + ' mirror(s) up to date (' + manifest.repo + ')')
  process.exit(0)
}

console.log('gen-bdd-shadow: ' + written + ' written, ' + (manifest.mirrors.length - written) + ' unchanged (' + manifest.repo + ')')
