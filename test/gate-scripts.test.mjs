// gate-scripts.test.mjs — the gate has to be able to say FAIL.
//
// verify-gate runs the whole local gate; release-check reconciles the two
// manifests, the CHANGELOG and the published file list without the network.
// Both are witnesses: this suite proves they pass on a good tree, fail on a
// broken one, and downgrade the network-only comparisons to SKIP instead of
// pretending they passed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// The plugin version is read from the manifest, never typed: a release bump must not turn
// this witness red. (It was a hard-coded 0.1.0-alpha.0 and failed on the rc.1 bump.)
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
const VERSION_RE = VERSION.split('.').join('\\.')

function run(args, cwd = ROOT) {
  const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' })
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
}

test('verify-gate passes the size step on this tree', () => {
  const r = run(['scripts/verify-gate.mjs', '--only', 'size'])
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /^PASS size — no file over 1000 lines: \d+ file\(s\)/m)
  assert.match(r.out, /verify-gate: 1 passed, 0 failed/)
})

test('verify-gate refuses an unknown step instead of ignoring it', () => {
  const r = run(['scripts/verify-gate.mjs', '--only', 'size,nope'])
  assert.equal(r.status, 1)
  assert.match(r.out, /^FAIL nope — unknown step$/m)
  assert.match(r.out, /1 passed, 1 failed/)
})

test('verify-gate reports every selected step, not just the first failure', () => {
  // A tree without a package.json cannot build, but the size step still runs.
  const empty = mkdtempSync(join(tmpdir(), 'gate-empty-'))
  const r = run([join(ROOT, 'scripts', 'verify-gate.mjs'), '--only', 'size,build', '--root', empty])
  assert.equal(r.status, 1)
  assert.match(r.out, /^FAIL size — no file over 1000 lines: no source files found$/m)
  assert.match(r.out, /^FAIL build — npm run build/m)
})

test('release-check reconciles this checkout offline and skips the network steps', () => {
  const r = run(['scripts/release-check.mjs'])
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /^PASS version-lockstep — package and plugin declare the same version: package (\S+) vs plugin \1$/m)
  assert.match(r.out, /^PASS engines-gate — both engines\.dsh ranges are ones the compat gate accepts: package modern\/declared, plugin modern\/declared$/m)
  assert.match(r.out, /^SKIP dist-tags — .*offline: pass --online to compare$/m)
  assert.match(r.out, /^SKIP gh-release — .*offline: pass --online to compare$/m)
  assert.match(r.out, /release-check: \d+ passed, 0 failed, 2 skipped/)
})

function fakeRoot(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'release-check-'))
  copyFileSync(join(ROOT, 'dsh.plugin.json'), join(dir, 'dsh.plugin.json'))
  copyFileSync(join(ROOT, 'CHANGELOG.md'), join(dir, 'CHANGELOG.md'))
  copyFileSync(join(ROOT, 'cordis.patch.yml'), join(dir, 'cordis.patch.yml'))
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  mutate(pkg)
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`)
  return dir
}

test('a version that drifted between the two manifests is a FAIL', () => {
  const dir = fakeRoot((pkg) => {
    pkg.version = '9.9.9'
  })
  const r = run([join(ROOT, 'scripts', 'release-check.mjs'), '--root', dir])
  assert.equal(r.status, 1)
  assert.match(r.out, new RegExp('^FAIL version-lockstep — .*package 9\\.9\\.9 vs plugin ' + VERSION_RE + '\u0024', 'm'))
  assert.match(r.out, new RegExp('^FAIL changelog — CHANGELOG carries the released version: CHANGELOG ' + VERSION_RE + ' vs package 9\\.9\\.9\u0024', 'm'))
  assert.match(r.out, /release-check: \d+ passed, 2 failed, \d+ skipped/)
})

test('an engines range the compat gate does not know is a FAIL', () => {
  const dir = fakeRoot((pkg) => {
    pkg.engines = { ...pkg.engines, dsh: '>=0.3.0 <0.4.0-0' }
  })
  const r = run([join(ROOT, 'scripts', 'release-check.mjs'), '--root', dir])
  assert.equal(r.status, 1)
  assert.match(r.out, /^FAIL engines-gate — .*package unsupported\/unknown-range/m)
})

test('a file list that stops shipping the plugin descriptor is a FAIL', () => {
  const dir = fakeRoot((pkg) => {
    pkg.files = pkg.files.filter((f) => f !== 'dsh.plugin.json')
  })
  const r = run([join(ROOT, 'scripts', 'release-check.mjs'), '--root', dir])
  assert.equal(r.status, 1)
  assert.match(r.out, /^FAIL files — npm file list ships every manifest the host reads: missing dsh\.plugin\.json$/m)
})