// workspaces.test.mjs -- create / remove / list, in the order the plan fixes.
//
// task_23: validate, then placeholder, then registry, then the binding; idempotent on
// host+root; a failure rolls back what it had written.
// task_24: remove deletes only the binding and the placeholder; an unknown id is a
// no-op; listBindings/bindingOf read the one store and nothing else.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BindingStore, placeholderOf } from '../src/bindings.ts'
import { MARKER_NAME, listPlaceholderEntries, readMarker } from '../src/placeholder.ts'
import { Workspaces, WorkspaceError } from '../src/workspaces.ts'
import { defaultTitleOf } from '../src/workspaces.ts'

async function home() {
  return mkdtemp(join(tmpdir(), 'dsh-workspaces-'))
}

function service(dshHome, options) {
  return new Workspaces({ dshHome, store: new BindingStore({ dshHome }), ...options })
}

function recorder(result) {
  const calls = []
  return {
    calls,
    registry: {
      // The real registry is `create(path: string, title?: string)`. The fake is strict the
      // same way, so a regression to the old options-bag shape dies here, not in a farm cell.
      create(path, title) {
        if (typeof path !== 'string') throw new TypeError('The "path" argument must be of type string')
        calls.push({ path, title })
        if (result instanceof Error) throw result
        return { root: path }
      },
    },
  }
}

test('create writes placeholder, registry entry and binding, in that order', async () => {
  const dshHome = await home()
  const rec = recorder()
  const ws = service(dshHome, { registry: rec.registry })
  const outcome = await ws.create({ host: 'build-box', root: '/data/proj' })

  assert.equal(outcome.created, true)
  assert.equal(outcome.registry, 'created')
  assert.equal(outcome.binding.host, 'build-box')
  assert.equal(outcome.binding.root, '/data/proj')
  assert.equal(outcome.binding.placeholder, placeholderOf(dshHome, outcome.binding.id))
  assert.deepEqual(await listPlaceholderEntries(outcome.binding.placeholder), [MARKER_NAME])
  const marker = await readMarker(outcome.binding.placeholder)
  assert.deepEqual({ ...marker, createdAt: 'stamped' }, {
    version: 1,
    id: outcome.binding.id,
    host: 'build-box',
    root: '/data/proj',
    createdAt: 'stamped',
  })
  assert.ok(!Number.isNaN(Date.parse(marker.createdAt)), 'the marker carries its own creation stamp')
  assert.equal(rec.calls.length, 1)
  assert.equal(rec.calls[0].path, outcome.binding.placeholder, 'the registry gets the placeholder, not the remote root')
  assert.equal((await ws.listBindings()).length, 1)
})

test('the same host+root is the same workspace: a second create mints nothing', async () => {
  const dshHome = await home()
  const rec = recorder()
  const ws = service(dshHome, { registry: rec.registry })
  const first = await ws.create({ host: 'build-box', root: '/data/proj' })
  const second = await ws.create({ host: 'build-box', root: '/data/proj/' })

  assert.equal(second.created, false)
  assert.equal(second.binding.id, first.binding.id)
  assert.equal(rec.calls.length, 1, 'the registry is asked once for one workspace')
  assert.equal((await ws.listBindings()).length, 1)

  const other = await ws.create({ host: 'build-box', root: '/data/other' })
  assert.equal(other.created, true)
  assert.notEqual(other.binding.id, first.binding.id)
})

test('concurrent creates of one host+root still mint one workspace', async () => {
  const dshHome = await home()
  const rec = recorder()
  const ws = service(dshHome, { registry: rec.registry })
  const outcomes = await Promise.all(
    Array.from({ length: 5 }, () => ws.create({ host: 'build-box', root: '/data/proj' })),
  )
  assert.equal(new Set(outcomes.map((o) => o.binding.id)).size, 1)
  assert.equal(outcomes.filter((o) => o.created).length, 1)
  assert.equal(rec.calls.length, 1)
  assert.equal((await ws.listBindings()).length, 1)
})

test('a missing host, an empty host and a relative root are refused before any write', async () => {
  const dshHome = await home()
  const ws = service(dshHome)
  for (const input of [
    [{ root: '/data/proj' }, 'workspace/host'],
    [{ host: '   ', root: '/data/proj' }, 'workspace/host'],
    [{ host: 'build-box' }, 'workspace/root'],
    [{ host: 'build-box', root: 'data/proj' }, 'workspace/root'],
    [{ host: 'build-box', root: 'C:data' }, 'workspace/root'],
  ]) {
    await assert.rejects(ws.create(input[0]), (error) => {
      assert.ok(error instanceof WorkspaceError)
      assert.equal(error.code, input[1])
      return true
    })
  }
  assert.equal((await ws.listBindings()).length, 0, 'a refused create writes nothing')
})

test('a registry refusal rolls the placeholder back and records no binding', async () => {
  const dshHome = await home()
  const rec = recorder(new Error('workspaceRegistry only takes local directories'))
  const ws = service(dshHome, { registry: rec.registry, mintId: () => 'ws-fixed' })
  await assert.rejects(ws.create({ host: 'build-box', root: '/data/proj' }), (error) => {
    assert.ok(error instanceof WorkspaceError)
    assert.equal(error.code, 'workspace/registry')
    assert.match(error.message, /local directories/)
    return true
  })
  assert.equal((await ws.listBindings()).length, 0)
  await assert.rejects(stat(placeholderOf(dshHome, 'ws-fixed')), 'the placeholder is gone again')
})

test('a host without a registry still creates the workspace, and says so', async () => {
  const dshHome = await home()
  const ws = service(dshHome, { registry: null })
  const outcome = await ws.create({ host: 'build-box', root: '/data/proj' })
  assert.equal(outcome.created, true)
  assert.equal(outcome.registry, 'missing')
  assert.equal((await ws.listBindings()).length, 1)
})

test('remove deletes the binding and the placeholder, and nothing remote', async () => {
  const dshHome = await home()
  const rec = recorder()
  const ws = service(dshHome, { registry: rec.registry })
  const { binding } = await ws.create({ host: 'build-box', root: '/data/proj' })
  const other = await ws.create({ host: 'build-box', root: '/data/other' })
  const registryCallsBefore = rec.calls.length

  const gone = await ws.remove(binding.id)
  assert.deepEqual(gone, { id: binding.id, removed: true, placeholderRemoved: true })
  assert.equal(await ws.bindingOf(binding.id), null)
  await assert.rejects(stat(binding.placeholder))
  assert.deepEqual(await listPlaceholderEntries(other.binding.placeholder), [MARKER_NAME], 'the neighbour survives')
  assert.equal((await ws.listBindings()).length, 1)
  assert.equal(rec.calls.length, registryCallsBefore, 'remove never calls the adapter: remote files are not ours to touch')
})

test('an unknown id is a no-op, and bindingOf/listBindings answer without throwing', async () => {
  const dshHome = await home()
  const ws = service(dshHome)
  assert.deepEqual(await ws.remove('ws-nope'), { id: 'ws-nope', removed: false, placeholderRemoved: false })
  assert.equal(await ws.bindingOf('ws-nope'), null)
  assert.deepEqual(await ws.listBindings(), [])
  await assert.rejects(ws.bindingOf(undefined), (error) => error.code === 'workspace/invalid')
})

test('the registry call is positional, as the Host declares it', async () => {
  const dshHome = await home()
  const rec = recorder()
  const ws = service(dshHome, { registry: rec.registry })
  const outcome = await ws.create({ host: 'build-box', root: '/data/proj', title: '' })
  assert.equal(outcome.registry, 'created')
  assert.equal(typeof rec.calls[0].path, 'string', 'the Host receives a path string, never an options bag')
  assert.equal(rec.calls[0].path, outcome.binding.placeholder)
  // A blank title used to be dropped, and the Host then defaulted to the basename
  // of the local placeholder -- always "root". The remote folder name is used now.
  assert.equal(rec.calls[0].title, 'proj', 'a blank title falls back to the remote folder name')
  assert.equal(outcome.binding.title, 'proj')
  // The options-bag shape is exactly what the real Host rejects in realpathNormalize; the strict
  // fake throws the same TypeError, so this assertion pins the reason, not just the symptom.
  assert.throws(() => rec.registry.create({ root: '/data/proj' }), /path/, 'the fake refuses the object shape the Host refuses')
})

test('an explicit workspace name is what the Host registers and the binding keeps', async () => {
  const dshHome = await home()
  const rec = recorder()
  const ws = service(dshHome, { registry: rec.registry })
  const outcome = await ws.create({ host: 'build-box', root: '/data/remote-workspace/coding', title: 'remote-coding' })
  assert.equal(rec.calls[0].title, 'remote-coding')
  assert.equal(outcome.binding.title, 'remote-coding')
})

test('defaultTitleOf names the remote folder, never the placeholder', () => {
  assert.equal(defaultTitleOf('/data/remote-workspace/coding'), 'coding')
  assert.equal(defaultTitleOf('/data/proj/'), 'proj')
  assert.equal(defaultTitleOf('D:\\data\\proj'), 'proj')
  assert.equal(defaultTitleOf('/'), '')
})
