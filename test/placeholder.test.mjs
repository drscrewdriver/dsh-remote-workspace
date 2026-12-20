// placeholder.test.mjs -- the local leg, which must never look like a copy.
//
// Six rules from the plan (task_22):
//
//   1. A placeholder root contains exactly one file: `.dsh-remote-workspace.json`.
//   2. The marker round-trips the identity (id/host/root), and nothing else.
//   3. A missing marker is 'not a placeholder' (null); a damaged one is a schema
//      error naming the field, never a silent empty placeholder.
//   4. remove deletes one workspace's directory and leaves its neighbours alone.
//   5. The marker is 0600 and its root 0700 (POSIX only; Windows has no mode bits).
//   6. Nothing already in the directory is mirrored, moved or deleted.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MARKER_NAME,
  buildMarker,
  listPlaceholderEntries,
  markerPath,
  placeholderDirOf,
  readMarker,
  removePlaceholder,
  writePlaceholder,
} from '../src/placeholder.ts'

const isWindows = process.platform === 'win32'

async function home() {
  return mkdtemp(join(tmpdir(), 'dsh-placeholder-'))
}

function markerFor(dshHome, id) {
  return buildMarker({ id, host: 'build-box', root: '/data/proj', createdAt: '2026-12-21T00:00:00.000Z' })
}

test('a placeholder root holds the marker and nothing else', async () => {
  const dshHome = await home()
  const root = join(placeholderDirOf(dshHome, 'ws-1'), 'root')
  await writePlaceholder(root, markerFor(dshHome, 'ws-1'))
  assert.deepEqual(await listPlaceholderEntries(root), [MARKER_NAME])
  assert.deepEqual(await readdir(root), [MARKER_NAME])
})

test('the marker round-trips the identity it was built from', async () => {
  const root = join(await home(), 'remote-workspaces', 'ws-2', 'root')
  const marker = markerFor('', 'ws-2')
  await writePlaceholder(root, marker)
  assert.deepEqual(await readMarker(root), marker)
})

test('a missing marker is not a placeholder; a damaged one names its field', async () => {
  const root = join(await home(), 'remote-workspaces', 'ws-3', 'root')
  await writePlaceholder(root, markerFor('', 'ws-3'))
  assert.equal(await readMarker(join(root, 'absent')), null)

  await writeFile(markerPath(root), JSON.stringify({ ...markerFor('', 'ws-3'), host: '' }), 'utf8')
  await assert.rejects(readMarker(root), (error) => {
    assert.equal(error.code, 'placeholder/schema')
    assert.match(error.message, /host/)
    return true
  })
})

test('an unknown marker field is a schema error, not carried forward', async () => {
  const root = join(await home(), 'remote-workspaces', 'ws-4', 'root')
  await writePlaceholder(root, markerFor('', 'ws-4'))
  await writeFile(markerPath(root), JSON.stringify({ ...markerFor('', 'ws-4'), token: 'secret' }), 'utf8')
  await assert.rejects(readMarker(root), (error) => {
    assert.equal(error.code, 'placeholder/schema')
    assert.match(error.message, /token/)
    return true
  })
})

test('remove takes one workspace placeholder and leaves the neighbour alone', async () => {
  const dshHome = await home()
  const keep = join(placeholderDirOf(dshHome, 'ws-keep'), 'root')
  const gone = join(placeholderDirOf(dshHome, 'ws-gone'), 'root')
  await writePlaceholder(keep, markerFor(dshHome, 'ws-keep'))
  await writePlaceholder(gone, markerFor(dshHome, 'ws-gone'))

  assert.equal(await removePlaceholder(dshHome, 'ws-gone'), true)
  await assert.rejects(stat(gone))
  assert.deepEqual(await listPlaceholderEntries(keep), [MARKER_NAME])
  assert.equal(await removePlaceholder(dshHome, 'ws-gone'), false, 'a second remove is a no-op')
})

test('the marker is 0600 and its root 0700', async (t) => {
  if (isWindows) return t.skip('mode bits are POSIX-only')
  const root = join(await home(), 'remote-workspaces', 'ws-5', 'root')
  await writePlaceholder(root, markerFor('', 'ws-5'))
  assert.equal((await stat(markerPath(root))).mode & 0o777, 0o600)
  assert.equal((await stat(root)).mode & 0o777, 0o700)
})

test('a file already in the directory survives: nothing is mirrored or moved', async () => {
  const root = join(await home(), 'remote-workspaces', 'ws-6', 'root')
  await writePlaceholder(root, markerFor('', 'ws-6'))
  const local = join(root, 'notes.txt')
  await writeFile(local, 'kept\n', 'utf8')
  await writePlaceholder(root, markerFor('', 'ws-6'))
  assert.equal(await readFile(local, 'utf8'), 'kept\n')
  assert.deepEqual(await listPlaceholderEntries(root), [MARKER_NAME, 'notes.txt'].sort())
})
