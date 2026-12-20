#!/usr/bin/env node
/**
 * test-shadow.mjs — the TDD shadow guard.
 *
 * Every source file must be referenced by at least one test, because a file
 * nothing exercises is a file nothing can regress. Two ways to pass:
 *   1. a test imports the file (by path or through a src-root path), or
 *   2. `test-shadow.allow.json` carries an entry with a reason — the only
 *      permitted kind of unexercised file, and one that can only shrink.
 *
 * Stale allow entries fail too: when a file becomes referenced, its exception
 * must be deleted, so the allow list is monotonically decreasing.
 *
 *   node scripts/test-shadow.mjs      exit 0 when clean, 1 otherwise
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC_ROOTS = ['src']
const EXT = new Set(['.ts', '.tsx'])
const SKIP = new Set(['node_modules', 'lib', 'dist', 'coverage', '.git', 'bdd'])

const rel = (p) => p.split('\\').join('/')

function scanSrc() {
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
      const dot = e.name.lastIndexOf('.')
      if (dot < 0 || !EXT.has(e.name.slice(dot))) continue
      const full = rel(join(dir, e.name).slice(ROOT.length + 1))
      if (!full.startsWith('src/')) continue
      out.push(full)
    }
  }
  for (const root of SRC_ROOTS) walk(join(ROOT, root), 0)
  return out.sort()
}

function testFiles() {
  const dir = join(ROOT, 'test')
  try {
    return readdirSync(dir).filter((n) => /\.(mjs|cjs|js|ts)$/.test(n)).map((n) => join(dir, n))
  } catch {
    return []
  }
}

const IMPORT_RE = /['"](?:\.\.\/|\.\/)*((?:src|client)\/[^'"]+?)['"]/g

function referencedBy(tests) {
  const hit = new Set()
  for (const file of tests) {
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(IMPORT_RE)) {
      const p = m[1].replace(/\.[^./]+$/, '')
      hit.add('src/' + p.replace(/^src\//, '') + '.ts')
      hit.add('src/' + p.replace(/^src\//, '') + '.tsx')
      hit.add('src/' + p.replace(/^src\//, '') + '.js')
    }
  }
  return hit
}

function loadAllow() {
  const path = join(ROOT, 'test-shadow.allow.json')
  if (!existsSync(path)) return { allow: [] }
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  return { allow: Array.isArray(raw.allow) ? raw.allow : [] }
}

const src = scanSrc()
const tests = testFiles()
const hit = referencedBy(tests)
const { allow } = loadAllow()
const allowed = new Set(allow.map((a) => a.src))

const problems = []

for (const file of src) {
  if (hit.has(file) || allowed.has(file)) continue
  problems.push('unexercised: ' + file + ' (no test references it, no allow reason)')
}

for (const entry of allow) {
  if (!entry.reason || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
    problems.push('allow without reason: ' + entry.src)
    continue
  }
  if (!src.includes(entry.src)) {
    problems.push('stale allow (file is gone): ' + entry.src + ' — delete the entry')
    continue
  }
  if (hit.has(entry.src)) {
    problems.push('stale allow (file is exercised now): ' + entry.src + ' — delete the entry')
  }
}

if (problems.length > 0) {
  console.error('test-shadow: ' + problems.length + ' problem(s)')
  for (const p of problems) console.error('  ' + p)
  process.exit(1)
}

console.log('test-shadow: ' + src.length + ' source file(s) exercised or exempt (' + allowed.size + ' exemption(s))')
