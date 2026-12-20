// live-ssh.test.mjs -- the LIVE suite: one REAL sshd, opt-in by environment.
//
// Every other suite fakes the runner; this one spawns ssh. It is skipped unless
// DSH_REMOTE_LIVE_HOST names a reachable host (a ~/.ssh/config alias is enough), so
// the default gate stays hermetic -- and a skip is never counted as a pass by the
// release check, which requires DSH_REMOTE_LIVE=1 to treat a skip as a failure.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createSshFilesAdapter } from '../src/ssh-files.ts'

const HOST = process.env.DSH_REMOTE_LIVE_HOST ?? ''
const SKIP = HOST === '' ? 'set DSH_REMOTE_LIVE_HOST to a reachable ssh host' : false
const adapter = () => createSshFilesAdapter(HOST, { timeoutMs: 20_000 })
const stamp = process.env.DSH_REMOTE_LIVE_STAMP ?? String(Date.now())

test('live: home is the far side HOME, verbatim', { skip: SKIP }, async () => {
  const home = await adapter().home()
  assert.equal(typeof home, 'string')
  assert.ok(home.startsWith('/'), 'a POSIX home begins with /: ' + JSON.stringify(home))
})

test('live: list answers facts -- a directory, a file, and a link is not followed', { skip: SKIP }, async () => {
  const a = adapter()
  const home = await a.home()
  const listed = await a.list(home)
  assert.equal(listed.isDir, true)
  assert.ok(Array.isArray(listed.entries))
  for (const entry of listed.entries) {
    assert.equal(typeof entry.name, 'string')
    assert.equal(typeof entry.isDir, 'boolean')
    assert.equal(typeof entry.isSymlink, 'boolean')
  }
  const missing = await a.list(join(home, 'no-such-dir-' + stamp))
  assert.equal(missing.isDir, false)
})

test('live: a file only the far side has reads here, and never lands in this checkout', { skip: SKIP }, async () => {
  const a = adapter()
  const home = await a.home()
  const name = 'live-only-' + stamp + '.txt'
  const path = join(home, name)
  const text = 'remote only ' + stamp
  const { spawnSync } = await import('node:child_process')
  const made = spawnSync('ssh', ['-o', 'BatchMode=yes', '--', HOST, "printf %s '" + text + "' > '" + path + "'"], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  try {
    const read = await a.read(path)
    assert.equal(read.isDir, false)
    assert.equal(read.bytes.toString('utf8'), text)
    assert.ok(read.version.length > 0)
    assert.equal(existsSync(join(process.cwd(), name)), false, 'the checkout must not mirror a remote file')
  } finally {
    spawnSync('ssh', ['-o', 'BatchMode=yes', '--', HOST, 'rm -f ' + JSON.stringify(path)], { encoding: 'utf8' })
  }
})

test('live: write swaps the bytes, and a stale version is a conflict rather than a write', { skip: SKIP }, async () => {
  const a = adapter()
  const home = await a.home()
  const path = join(home, 'live-write-' + stamp + '.txt')
  const { spawnSync } = await import('node:child_process')
  assert.equal(spawnSync('ssh', ['-o', 'BatchMode=yes', '--', HOST, 'printf A > ' + JSON.stringify(path)], { encoding: 'utf8' }).status, 0)
  try {
    const first = await a.read(path)
    const saved = await a.write(path, Buffer.from('B'), { version: first.version })
    assert.notEqual(saved.version, first.version, 'a new save has a new stat version')
    const after = await a.read(path)
    assert.equal(after.bytes.toString('utf8'), 'B')
    await assert.rejects(() => a.write(path, Buffer.from('C'), { version: first.version }), (error) => {
      assert.equal(error.code, 'conflict')
      return true
    })
    const kept = await a.read(path)
    assert.equal(kept.bytes.toString('utf8'), 'B', 'a refused save never touches the file')
  } finally {
    spawnSync('ssh', ['-o', 'BatchMode=yes', '--', HOST, 'rm -f ' + JSON.stringify(path)], { encoding: 'utf8' })
  }
})

test('live: a link is reported as a link and its target is never listed through it', { skip: SKIP }, async () => {
  const a = adapter()
  const home = await a.home()
  const { spawnSync } = await import('node:child_process')
  const dir = join(home, 'live-dir-' + stamp)
  const link = join(home, 'live-link-' + stamp)
  assert.equal(spawnSync('ssh', ['-o', 'BatchMode=yes', '--', HOST, 'mkdir -p ' + JSON.stringify(dir) + ' && printf x > ' + JSON.stringify(join(dir, 'inner.txt')) + ' && ln -sfn ' + JSON.stringify(dir) + ' ' + JSON.stringify(link)], { encoding: 'utf8' }).status, 0)
  try {
    const linked = await a.list(link)
    assert.equal(linked.isSymlink, true)
    assert.equal(linked.isDir, false)
  } finally {
    spawnSync('ssh', ['-o', 'BatchMode=yes', '--', HOST, 'rm -f ' + JSON.stringify(link) + ' && rm -rf ' + JSON.stringify(dir)], { encoding: 'utf8' })
    rmSync(join(process.cwd(), 'live-dir-' + stamp), { recursive: true, force: true })
  }
})