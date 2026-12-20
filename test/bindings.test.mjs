// bindings.test.mjs -- the one document that says which remote workspaces exist.
//
// Six rules from the plan, each with a way to fail loudly:
//
//   1. Every binding carries exactly its six fields -- no secret, no `active` marker,
//      nothing a later version would silently carry forward.
//   2. A missing file is the first run (an empty v1 document), never an error.
//   3. A file that does not parse, does not validate, or was truncated is an error
//      naming the path. It is never read as "no workspaces".
//   4. Writes are tmp+rename, so a reader never sees half a document and a concurrent
//      pair of writes still leaves one parsable file with no temp file behind.
//   5. The file is 0600 and its directory 0700 (POSIX; Windows has no mode bits to
//      assert, so the check is skipped there -- the code still passes the modes).
//   6. upsert is idempotent on host+root (trailing slash included): asking twice
//      returns the same binding and writes once; a different root is a new workspace.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BindingStore,
  BINDING_FIELDS,
  bindingsPath,
  placeholderOf,
  validateDocument,
} from '../src/bindings.ts'

const isWindows = process.platform === 'win32'

async function freshHome() {
  return mkdtemp(join(tmpdir(), 'rw-bindings-'))
}

function binding(home, id, extra = {}) {
  return {
    id,
    host: 'build-box',
    root: '/data/proj',
    title: 'proj',
    placeholder: placeholderOf(home, id),
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  }
}

test('the document and the placeholder live under DSH_HOME, one placeholder per id', () => {
  assert.equal(bindingsPath('/home/u'), join('/home/u', 'state', 'remote-workspaces', 'bindings.json'))
  assert.equal(placeholderOf('/home/u', 'abc'), join('/home/u', 'remote-workspaces', 'abc', 'root'))
})

test('a binding carries exactly six fields: no secret, no active marker', () => {
  assert.deepEqual([...BINDING_FIELDS], ['id', 'host', 'root', 'title', 'placeholder', 'createdAt'])
})

test('an absent file is the first run, not an error', async () => {
  const home = await freshHome()
  const store = new BindingStore({ dshHome: home })
  assert.deepEqual(await store.read(), { version: 1, workspaces: {} })
  assert.deepEqual(await store.list(), [])
})

test('write then read round-trips, and the file and directory are private', async () => {
  const home = await freshHome()
  const store = new BindingStore({ dshHome: home })
  const b = binding(home, 'abc')
  await store.write({ version: 1, workspaces: { abc: b } })
  assert.deepEqual(await store.read(), { version: 1, workspaces: { abc: b } })
  assert.deepEqual(await store.list(), [b])
  if (!isWindows) {
    assert.equal((await stat(bindingsPath(home))).mode & 0o777, 0o600)
    assert.equal((await stat(join(home, 'state', 'remote-workspaces'))).mode & 0o777, 0o700)
  }
})

test('an unknown field at either level is a schema error that names it', () => {
  assert.throws(() => validateDocument({ version: 1, workspaces: {}, extra: true }), /extra/)
  assert.throws(() => validateDocument({ version: 2, workspaces: {} }), /version/)
  const home = '/home/u'
  assert.throws(() => validateDocument({ version: 1, workspaces: { a: binding(home, 'a', { password: 'x' }) } }), /password/)
  assert.throws(() => validateDocument({ version: 1, workspaces: { a: { id: 'a' } } }), /host|root|placeholder/)
  assert.throws(() => validateDocument(null), /object/)
})

test('a truncated file is an error naming the path, never an empty workspace set', async () => {
  const home = await freshHome()
  await mkdir(join(home, 'state', 'remote-workspaces'), { recursive: true })
  await writeFile(bindingsPath(home), '{"version":1,"workspaces":{"a":', 'utf8')
  const store = new BindingStore({ dshHome: home })
  await assert.rejects(store.read(), (err) => err.code === 'bindings/corrupt' && err.path === bindingsPath(home))
  await writeFile(bindingsPath(home), '{"version":1,"workspaces":{"a":{"id":"a"}}}', 'utf8')
  await assert.rejects(store.read(), (err) => err.code === 'bindings/corrupt')
})

test('concurrent writes leave one parsable document and no temp file behind', async () => {
  const home = await freshHome()
  const store = new BindingStore({ dshHome: home })
  await Promise.all([
    store.write({ version: 1, workspaces: { a: binding(home, 'a', { root: '/data/a' }) } }),
    store.write({ version: 1, workspaces: { b: binding(home, 'b', { root: '/data/b' }) } }),
  ])
  const doc = await store.read()
  assert.ok(doc.workspaces.a || doc.workspaces.b, 'the last write wins but the file still parses')
  const left = (await readdir(join(home, 'state', 'remote-workspaces'))).filter((n) => n.includes('.tmp'))
  assert.deepEqual(left, [])
})

test('upsert is idempotent on host+root and mints an id once', async () => {
  const home = await freshHome()
  const store = new BindingStore({ dshHome: home })
  const first = await store.upsert({ host: 'build-box', root: '/data/proj' })
  const second = await store.upsert({ host: 'build-box', root: '/data/proj', title: 'renamed' })
  assert.equal(second.id, first.id)
  assert.equal(second.createdAt, first.createdAt)
  assert.equal(second.title, 'renamed', 'a later title still lands on the same binding')
  const slashed = await store.upsert({ host: 'build-box', root: '/data/proj/' })
  assert.equal(slashed.id, first.id, 'a trailing slash is the same root')
  assert.equal((await store.list()).length, 1)
  const other = await store.upsert({ host: 'build-box', root: '/data/proj2' })
  assert.notEqual(other.id, first.id, 'proj2 is not proj')
  assert.equal((await store.list()).length, 2)
})

test('concurrent upserts of one root still yield exactly one binding', async () => {
  const home = await freshHome()
  const store = new BindingStore({ dshHome: home })
  const [a, b] = await Promise.all([
    store.upsert({ host: 'box', root: '/data/one' }),
    store.upsert({ host: 'box', root: '/data/one' }),
  ])
  assert.equal(a.id, b.id)
  assert.equal((await store.list()).length, 1)
})

test('remove drops exactly one binding and leaves the rest', async () => {
  const home = await freshHome()
  const store = new BindingStore({ dshHome: home })
  const a = await store.upsert({ host: 'box', root: '/data/a' })
  const b = await store.upsert({ host: 'box', root: '/data/b' })
  assert.equal(await store.remove(a.id), true)
  assert.deepEqual((await store.list()).map((w) => w.id), [b.id])
  assert.equal(await store.remove(a.id), false, 'removing twice is not an error, it is false')
  assert.equal(await store.bindingOf(a.id), null)
})

test('upsert never stores a secret it was handed', async () => {
  const home = await freshHome()
  const store = new BindingStore({ dshHome: home })
  const b = await store.upsert({ host: 'box', root: '/data/x', password: 'hunter2' })
  assert.deepEqual(Object.keys(b), [...BINDING_FIELDS])
  assert.ok(!(await readFile(bindingsPath(home), 'utf8')).includes('hunter2'))
})
// ── task_19: damage is set aside, an error is not damage, startup rebuild reads ──

test('a damaged document is moved aside as .corrupt-<ts>, and the bytes survive', async () => {
  const home = await freshHome()
  await mkdir(join(home, 'state', 'remote-workspaces'), { recursive: true })
  const damaged = '{"version":1,"workspaces":{"a":'
  await writeFile(bindingsPath(home), damaged, 'utf8')
  const store = new BindingStore({ dshHome: home })
  let seen
  await assert.rejects(store.read(), (err) => { seen = err; return err.code === 'bindings/corrupt' })
  assert.ok(seen.quarantined, 'the error names where the damaged bytes went')
  assert.match(basename(seen.quarantined), /^bindings\.json\.corrupt-/)
  assert.equal(await readFile(seen.quarantined, 'utf8'), damaged, 'the damaged bytes are kept, never cleared')
  await assert.rejects(readFile(bindingsPath(home), 'utf8'), /ENOENT/)
  await store.write({ version: 1, workspaces: {} })
  assert.equal((await store.read()).version, 1, 'the next write starts a fresh document')
  assert.equal(await readFile(seen.quarantined, 'utf8'), damaged, 'the quarantine is left alone')
})

test('an unreadable path is an io error, never a damage: nothing is moved aside', async () => {
  const home = await freshHome()
  await mkdir(bindingsPath(home), { recursive: true })
  const store = new BindingStore({ dshHome: home })
  await assert.rejects(store.read(), (err) => err.code === 'bindings/io' && !err.quarantined)
  assert.deepEqual(await readdir(join(home, 'state', 'remote-workspaces')), ['bindings.json'])
})

test('twice-damaged store keeps both quarantines: a rename never overwrites one', async () => {
  const home = await freshHome()
  await mkdir(join(home, 'state', 'remote-workspaces'), { recursive: true })
  const store = new BindingStore({ dshHome: home })
  const names = []
  for (const body of ['one', 'two']) {
    await writeFile(bindingsPath(home), body, 'utf8')
    await assert.rejects(store.read(), (err) => { names.push(basename(err.quarantined)); return true })
  }
  assert.equal(new Set(names).size, 2, 'two different names')
  const kept = await Promise.all(names.map((n) => readFile(join(home, 'state', 'remote-workspaces', n), 'utf8')))
  assert.deepEqual(kept.sort(), ['one', 'two'])
})

test('the startup index rebuilds from the document, reports missing placeholders, never writes it', async () => {
  const home = await freshHome()
  const store = new BindingStore({ dshHome: home })
  const a = await store.upsert({ host: 'box', root: '/data/a' })
  const b = await store.upsert({ host: 'box', root: '/data/b' })
  const before = await readFile(bindingsPath(home), 'utf8')
  const index = await store.rebuildIndex()
  assert.deepEqual(index.bindings.map((x) => x.id).sort(), [a.id, b.id].sort())
  assert.deepEqual(index.missingPlaceholders.slice().sort(), [a.placeholder, b.placeholder].sort(), 'a missing placeholder is reported, not created')
  assert.equal(index.corrupt, null)
  assert.equal(await readFile(bindingsPath(home), 'utf8'), before, 'a read never rewrites the store')
  await mkdir(a.placeholder, { recursive: true })
  assert.deepEqual((await store.rebuildIndex()).missingPlaceholders, [b.placeholder])
})

test('a corrupted document at startup is quarantined and reported, never overwritten with an empty one', async () => {
  const home = await freshHome()
  await mkdir(join(home, 'state', 'remote-workspaces'), { recursive: true })
  await writeFile(bindingsPath(home), 'not json at all', 'utf8')
  const store = new BindingStore({ dshHome: home })
  const index = await store.rebuildIndex()
  assert.deepEqual(index.bindings, [])
  assert.ok(index.corrupt, 'the report names the quarantined file')
  assert.equal(await readFile(index.corrupt, 'utf8'), 'not json at all')
  await assert.rejects(readFile(bindingsPath(home), 'utf8'), /ENOENT/, 'the damaged file was moved, not replaced by an empty one')
})

// @REQ-R2 @MP-2 -- the acceptance scenario for R2 asserts two facts this document owns:
// the same host+root is one workspace, and there is no "currently active host" state to
// disagree with. Both are checked against the bytes on disk, not against an in-memory map.
test('one workspace per host+root, and no global active-host state on disk', async () => {
  const home = await freshHome()
  const store = new BindingStore({ dshHome: home })
  const first = await store.upsert({ host: 'hostA', root: '/data/proj' })
  const again = await store.upsert({ host: 'hostA', root: '/data/proj/' })
  assert.equal(again.id, first.id, 'the same host+root is the same workspace')
  const text = await readFile(bindingsPath(home), 'utf8')
  const doc = JSON.parse(text)
  assert.deepEqual(Object.keys(doc.workspaces), [first.id])
  for (const forbidden of ['activeHost', 'active_host', 'active', 'selected']) {
    assert.equal(text.includes(JSON.stringify(forbidden)), false, `no ${forbidden} state is persisted`)
  }
  const other = await store.upsert({ host: 'hostA', root: '/data/other' })
  assert.notEqual(other.id, first.id, 'a different root is a different workspace')
})

