// matrix.test.mjs -- the version matrix proves versions, and refuses to claim them.
//
// Rules under test:
//   1. only a cell whose every required step ran and passed is verified;
//   2. `verified` is derived from the cells, so a bad run cannot promote a version;
//   3. evidence is parsed defensively -- corrupt JSON names the path, an unknown
//      schema is refused, and a claim its cells do not support is rejected.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MATRIX_SCHEMA_VERSION,
  REQUIRED_STEPS,
  familyOf,
  planMatrix,
  runCell,
  runMatrix,
  verifiedOf,
  serialize,
  parseEvidence,
} from '../src/matrix.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function allPass(version, fail = []) {
  return REQUIRED_STEPS.map((name) => ({
    name,
    ok: !fail.includes(name),
    detail: fail.includes(name) ? `${version} has no ${name} on this host` : `${name} ok`,
  }))
}

test('familyOf: modern, compat-0.2, and the two refusals', () => {
  assert.equal(familyOf('0.3.0-alpha.1'), 'modern')
  assert.equal(familyOf('0.3.0-rc.4'), 'modern')
  assert.equal(familyOf('0.4.0-alpha.1'), 'modern')
  assert.equal(familyOf('0.4.0-rc.1'), 'modern')
  assert.equal(familyOf('0.4.0-rc.2'), 'modern')
  assert.equal(familyOf('0.4.1'), 'modern')
  assert.equal(familyOf('0.2.3-alpha.4'), 'compat-0.2')
  assert.equal(familyOf('0.2.9'), 'compat-0.2')
  assert.throws(() => familyOf('0.2.2'), /no family covers 0\.2\.2/)
  assert.throws(() => familyOf('0.5.0'), /past the modern line/)
  assert.throws(() => familyOf('nope'), /not a host version/)
})

test('planMatrix: order kept, duplicates named, empty refused', () => {
  const rows = planMatrix(['0.3.0-rc.4', '0.2.3-alpha.4'])
  assert.deepEqual(rows.map((r) => [r.version, r.family]), [
    ['0.3.0-rc.4', 'modern'],
    ['0.2.3-alpha.4', 'compat-0.2'],
  ])
  assert.throws(() => planMatrix(['0.3.0-rc.4', '0.3.0-rc.4']), /listed twice: 0\.3\.0-rc\.4/)
  assert.throws(() => planMatrix([]), /at least one host version/)
})

test('a cell passes only when every required step ran and said ok', () => {
  const row = planMatrix(['0.3.0-rc.4'])[0]
  assert.deepEqual(runCell(row, { run: () => allPass(row.version) }), {
    version: '0.3.0-rc.4',
    family: 'modern',
    steps: REQUIRED_STEPS.map((name) => ({ name, ok: true, detail: `${name} ok` })),
    ok: true,
  })
})

test('a step that never ran is a failure, never a skip', () => {
  const row = planMatrix(['0.3.0-rc.4'])[0]
  const partial = allPass(row.version).filter((step) => step.name !== 'write')
  const cell = runCell(row, { run: () => partial })
  assert.equal(cell.ok, false)
  const write = cell.steps.find((step) => step.name === 'write')
  assert.equal(write.ok, false)
  assert.match(write.detail, /never ran/)
  assert.deepEqual(cell.steps.map((s) => s.name), [...REQUIRED_STEPS], 'the cell keeps the contract order')
})

test('a failing step keeps its own detail, and the matrix still runs the rest', () => {
  const rows = planMatrix(['0.3.0-rc.4', '0.2.3-alpha.4'])
  const cells = runMatrix(rows, {
    run: (row) => {
      if (row.version === '0.3.0-rc.4') throw new Error('no farm cell')
      return allPass(row.version, ['write'])
    },
  })
  assert.equal(cells.length, 2, 'one wall must not hide the versions behind it')
  assert.equal(cells[0].ok, false)
  assert.match(cells[0].steps[0].detail, /threw before naming a step: no farm cell/)
  assert.equal(cells[1].ok, false)
  assert.equal(cells[1].steps.find((s) => s.name === 'write').ok, false)
})

test('verifiedOf derives from the cells, never from the row list', () => {
  const rows = planMatrix(['0.3.0-rc.4', '0.2.3-alpha.4'])
  const cells = runMatrix(rows, {
    run: (row) => (row.version === '0.2.3-alpha.4' ? allPass(row.version) : allPass(row.version, ['read'])),
  })
  assert.deepEqual(cells.map((c) => c.ok), [false, true])
  assert.deepEqual(verifiedOf(cells), ['0.2.3-alpha.4'])
})

test('serialize: the evidence carries its schema and the derived list', () => {
  const rows = planMatrix(['0.3.0-rc.4'])
  const cells = runMatrix(rows, { run: (row) => allPass(row.version) })
  const doc = serialize({ plugin: '@drscrewdriver/dsh-remote-workspace', ranAt: '2026-12-21T00:00:00.000Z', cells })
  assert.equal(doc.schemaVersion, MATRIX_SCHEMA_VERSION)
  assert.deepEqual(doc.verified, ['0.3.0-rc.4'])
  assert.equal(doc.cells[0].steps.length, REQUIRED_STEPS.length)
})

test('parseEvidence: corrupt named, schema refused, invented claim rejected', () => {
  const row = planMatrix(['0.3.0-rc.4'])[0]
  const good = serialize({ plugin: 'p', ranAt: 't', cells: runMatrix([row], { run: (r) => allPass(r.version) }) })
  assert.deepEqual(parseEvidence(JSON.stringify(good), 'evidence/matrix.json').verified, ['0.3.0-rc.4'])

  assert.throws(() => parseEvidence('{not json', 'evidence/matrix.json'), /evidence\/matrix\.json is not JSON/)
  assert.throws(
    () => parseEvidence(JSON.stringify({ ...good, schemaVersion: 99 }), 'evidence/matrix.json'),
    /schemaVersion 99; this build reads 1/,
  )
  const failed = serialize({ plugin: 'p', ranAt: 't', cells: runMatrix([row], { run: (r) => allPass(r.version, ['write']) }) })
  assert.deepEqual(failed.verified, [])
  assert.throws(
    () => parseEvidence(JSON.stringify({ ...failed, verified: ['0.3.0-rc.4'] }), 'evidence/matrix.json'),
    /claims unverified host version\(s\): 0\.3\.0-rc\.4/,
  )
})

function tmp() {
  return mkdtempSync(join(tmpdir(), 'drs-matrix-'))
}

const FIXTURE = [
  "const NAMES = ['doctor', 'create', 'bind', 'read', 'write']",
  'export function createRunner() {',
  '  return {',
  '    run(row) {',
  "      const fail = row.version === '0.3.0-rc.4' ? ['write'] : []",
  '      return NAMES.map((name) => ({ name, ok: !fail.includes(name), detail: name }))',
  '    },',
  '  }',
  '}',
].join('\n')

test('the CLI writes evidence-only-for-what-passed, and exits 1 otherwise', () => {
  const dir = tmp()
  const runner = join(dir, 'runner.mjs')
  writeFileSync(runner, FIXTURE)
  const out = join(dir, 'evidence', 'matrix.json')
  const r = spawnSync(process.execPath, ['scripts/verify-matrix.mjs', '--versions', '0.3.0-rc.4,0.2.3-alpha.4', '--runner', runner, '--out', out], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(r.status, 1, r.stderr)
  assert.match(r.stdout, /FAIL 0\.3\.0-rc\.4 \(modern\) — write: write/)
  assert.match(r.stdout, /PASS 0\.2\.3-alpha\.4 \(compat-0\.2\) — all 5 steps passed/)
  assert.match(r.stdout, /matrix: 1 verified, 1 unverified/)
  assert.ok(existsSync(out))
  const doc = JSON.parse(readFileSync(out, 'utf8'))
  assert.deepEqual(doc.verified, ['0.2.3-alpha.4'])
})

test('the CLI with no runner claims nothing, and says why', () => {
  const dir = tmp()
  const out = join(dir, 'matrix.json')
  const r = spawnSync(process.execPath, ['scripts/verify-matrix.mjs', '--versions', '0.3.0-rc.4', '--out', out], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(r.status, 1)
  assert.match(r.stdout, /matrix: 0 verified, 1 unverified/)
  assert.match(r.stdout, /no farm runner configured/)
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).verified, [])
})

test('the CLI refuses a version no family covers, before running anything', () => {
  const dir = tmp()
  const out = join(dir, 'matrix.json')
  const r = spawnSync(process.execPath, ['scripts/verify-matrix.mjs', '--versions', '0.2.2', '--out', out], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(r.status, 1)
  assert.match(r.stdout, /no family covers 0\.2\.2/)
  assert.equal(existsSync(out), false, 'a refused version leaves no evidence behind')
})
