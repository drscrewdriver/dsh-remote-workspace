// bdd-shadow.test.mjs — the four assertions that keep mirrors honest.
//
//   1:1    every source file under src/ has exactly one mirror entry, and back
//   hash   every mirror's @bdd-hash equals the source's normalized sha256 prefix
//   source every mirror names an existing source and carries its real anchors
//   orphan no mirror file exists that the manifest does not list
//
// The manifest (scripts/bdd-shadow.json) is the single source of truth; this
// test recomputes everything from the tree so a stale mirror cannot pass.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST = join(ROOT, 'scripts', 'bdd-shadow.json')
const SRC_ROOTS = ['src']
const EXT = new Set(['.ts', '.tsx'])
const SKIP = new Set(['node_modules', 'lib', 'dist', 'coverage', '.git'])

const rel = (p) => p.split('\\').join('/')

function scanSources() {
  const out = []
  const walk = (dir, depth) => {
    if (depth > 12) return
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (SKIP.has(e.name)) continue
        walk(join(dir, e.name), depth + 1)
        continue
      }
      const name = e.name
      const dot = name.lastIndexOf('.')
      if (dot < 0 || !EXT.has(name.slice(dot))) continue
      if (name.endsWith('.d.ts')) continue
      out.push(rel(join(dir, name).slice(ROOT.length + 1)))
    }
  }
  for (const root of SRC_ROOTS) walk(join(ROOT, root), 0)
  return out.sort()
}

function scanMirrors() {
  const out = []
  const walk = (dir) => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.isDirectory()) { walk(join(dir, e.name)); continue }
      if (e.name.endsWith('.feature')) out.push(rel(join(dir, e.name).slice(ROOT.length + 1)))
    }
  }
  walk(join(ROOT, 'bdd'))
  return out.sort()
}

export function normalizeForHash(text) {
  return text.replace(/\r\n/g, '\n').replace(/(STAR_VERSION\s*=\s*)(['"])[^'"]*\2/g, "$1'<ver>'")
}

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

function headerOf(mirror) {
  const text = readFileSync(join(ROOT, mirror), 'utf8')
  const lines = text.split(/\r?\n/)
  const source = lines.find((l) => l.startsWith('# @bdd-source: '))?.slice('# @bdd-source: '.length)
  const hash = lines.find((l) => l.startsWith('# @bdd-hash: '))?.slice('# @bdd-hash: '.length)
  const anchors = lines.filter((l) => l.startsWith('# @bdd-anchor: ')).map((l) => l.slice('# @bdd-anchor: '.length))
  return { source, hash, anchors }
}

function loadManifest() {
  assert.ok(existsSync(MANIFEST), 'scripts/bdd-shadow.json is missing — run `npm run bdd:gen` after `--init`')
  return JSON.parse(readFileSync(MANIFEST, 'utf8'))
}

test('1:1 — every source has exactly one mirror entry and back', () => {
  const manifest = loadManifest()
  const sources = scanSources()
  const listed = manifest.mirrors.map((m) => m.src)
  assert.deepEqual([...listed].sort(), sources)
  assert.equal(new Set(listed).size, listed.length, 'a source is listed twice')
  const mirrors = manifest.mirrors.map((m) => m.mirror).sort()
  assert.equal(new Set(mirrors).size, mirrors.length, 'two sources share one mirror path')
})

test('hash — every mirror records its source fingerprint', () => {
  const manifest = loadManifest()
  for (const entry of manifest.mirrors) {
    const expected = createHash('sha256')
      .update(normalizeForHash(readFileSync(join(ROOT, entry.src), 'utf8')))
      .digest('hex')
      .slice(0, 12)
    const actual = headerOf(entry.mirror).hash
    assert.equal(actual, expected, `${entry.mirror} is stale — run npm run bdd:gen`)
  }
})

test('source — every mirror names a live source and its real anchors', () => {
  const manifest = loadManifest()
  for (const entry of manifest.mirrors) {
    assert.ok(existsSync(join(ROOT, entry.src)), `missing source ${entry.src}`)
    assert.ok(existsSync(join(ROOT, entry.mirror)), `missing mirror ${entry.mirror}`)
    const head = headerOf(entry.mirror)
    assert.equal(head.source, entry.src)
    assert.deepEqual(head.anchors, anchorsOf(readFileSync(join(ROOT, entry.src), 'utf8')))
  }
})

test('orphan — no mirror exists that the manifest does not list', () => {
  const manifest = loadManifest()
  const listed = new Set(manifest.mirrors.map((m) => m.mirror))
  // A shadow mirror is a .feature carrying `# @bdd-source:`; handwritten
  // acceptance features under bdd/acceptance are not in this namespace.
  const shadows = scanMirrors().filter((m) => {
    try { return readFileSync(join(ROOT, m), 'utf8').includes('# @bdd-source: ') } catch { return false }
  })
  const orphans = shadows.filter((m) => !listed.has(m))
  assert.deepEqual(orphans, [], `orphan mirrors: ${orphans.join(', ')}`)
})
