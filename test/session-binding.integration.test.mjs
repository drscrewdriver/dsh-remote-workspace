// session-binding.integration.test.mjs -- the whole chain, not its parts.
//
// Plan task_34 (@MP-3). Every rule below already has a unit test; this file is the one that
// runs them TOGETHER over real objects (BindingStore -> Workspaces.create -> the
// session binding index -> the admission), because the failures worth fearing are
// the ones that live between the parts:
//
//   1. Creating a workspace is what makes a cwd routable: create -> index -> bind.
//   2. Two hosts side by side never cross: each session selects its own host.
//   3. A selection the log restored is left alone; a lost one is filled once.
//   4. A refused selection is a rejection with a sentence -- never a local fallback.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BindingStore } from '../src/bindings.ts'
import { createWorkspaces } from '../src/workspaces.ts'
import { createSessionBindingIndex } from '../src/session-binding.ts'
import { createAdmission, preStepReply } from '../src/session-admission.ts'

async function withHome(run) {
  const home = await mkdtemp(join(tmpdir(), 'rw-int-'))
  try {
    // The Host's registry is `create(path: string, title?: string)`; the fake mirrors it so the
    // chain dies here if the call ever regresses to an options bag (the real Host rejects that).
    const registry = {
      created: [],
      create(path) {
        if (typeof path !== 'string') throw new TypeError('The "path" argument must be of type string')
        this.created.push(path)
      },
    }
    const store = new BindingStore({ dshHome: home })
    const workspaces = createWorkspaces({ dshHome: home, store, registry })
    return await run({ home, registry, store, workspaces })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

/** One admission over the store's current bindings, recording every select. */
async function admissionOver(store, options = {}) {
  const index = createSessionBindingIndex(await store.list())
  const selects = []
  const selections = new Map()
  const admission = createAdmission({
    match: (cwd) => index.match(cwd),
    selectionOf: (id) => selections.get(id) ?? null,
    knownWorkspaceIds: () => index.workspaceIds(),
    select: async (id, target) => {
      selects.push({ session: id, host: target.host, binding: target.id })
      if (options.refuse === true) return { ok: false, error: 'Host key verification failed.' }
      selections.set(id, { workspaceId: target.id })
      return { ok: true }
    },
  })
  return { admission, selects, selections }
}

test('create -> index -> bind: the new workspace is routable at once', async () => {
  await withHome(async ({ store, workspaces, registry }) => {
    const made = await workspaces.create({ host: 'box-a', root: '/srv/proj' })
    assert.equal(made.created, true)
    assert.deepEqual(registry.created, [made.binding.placeholder], 'the registry saw the placeholder, not the remote path')
    const { admission, selects } = await admissionOver(store)
    const outcome = await admission.ensureBound('s1', join(made.binding.placeholder, 'src'))
    assert.equal(outcome.action, 'bind')
    assert.equal(outcome.ok, true)
    assert.deepEqual(selects, [{ session: 's1', host: 'box-a', binding: made.binding.id }])
    assert.equal(preStepReply(outcome), undefined, 'a bound step is not stopped')
  })
})

test('two hosts side by side never cross', async () => {
  await withHome(async ({ store, workspaces }) => {
    const a = await workspaces.create({ host: 'box-a', root: '/srv/a' })
    const b = await workspaces.create({ host: 'box-b', root: '/srv/b' })
    const { admission, selects } = await admissionOver(store)
    const [first, second] = await Promise.all([
      admission.ensureBound('sa', join(a.binding.placeholder, 'x')),
      admission.ensureBound('sb', join(b.binding.placeholder, 'y')),
    ])
    assert.equal(first.ok && second.ok, true)
    const byHost = Object.fromEntries(selects.map((s) => [s.session, s.host]))
    assert.deepEqual(byHost, { sa: 'box-a', sb: 'box-b' }, 'a session never lands on the other host')
    assert.notEqual(a.binding.id, b.binding.id)
  })
})

test('same host, two workspaces: two placeholders, two answers', async () => {
  await withHome(async ({ store, workspaces }) => {
    const a = await workspaces.create({ host: 'box-a', root: '/srv/a' })
    const b = await workspaces.create({ host: 'box-a', root: '/srv/b' })
    const index = createSessionBindingIndex(await store.list())
    assert.equal(index.match(join(a.binding.placeholder, 'f'))?.root, '/srv/a')
    assert.equal(index.match(join(b.binding.placeholder, 'g'))?.root, '/srv/b')
    assert.equal(index.workspaceIds().length, 2)
    // Real placeholders are siblings, so they can never nest. The rule still has to
    // hold for the rows a caller hands the index; this is that case, and it is the
    // only reason the deepest-wins branch exists.
    const nested = createSessionBindingIndex([
      { id: 'outer', host: 'box-a', placeholder: join(a.binding.placeholder, 'deep') },
      { id: 'inner', host: 'box-a', placeholder: join(a.binding.placeholder, 'deep', 'deeper') },
    ])
    assert.equal(nested.match(join(a.binding.placeholder, 'deep', 'deeper', 'f'))?.id, 'inner', 'the deepest row wins')
    assert.equal(nested.match(join(a.binding.placeholder, 'deep', 'g'))?.id, 'outer')
  })
})

test('resume: a restored selection is left alone, a missing one is filled once', async () => {
  await withHome(async ({ store, workspaces }) => {
    const made = await workspaces.create({ host: 'box-a', root: '/srv/proj' })
    const { admission, selects, selections } = await admissionOver(store)
    const cwd = join(made.binding.placeholder, 'src')
    selections.set('resumed', { workspaceId: made.binding.id })
    const skip = await admission.ensureBound('resumed', cwd)
    assert.equal(skip.action, 'skip')
    assert.equal(selects.length, 0, 'a resumed session is not moved again')
    const fill = await admission.ensureBound('forked', cwd)
    assert.equal(fill.action, 'bind')
    assert.deepEqual(selects.map((s) => s.session), ['forked'], 'only the session that lost its selection is bound')
  })
})

test('a refused selection rejects the step and keeps the cause', async () => {
  await withHome(async ({ store, workspaces }) => {
    const made = await workspaces.create({ host: 'box-a', root: '/srv/proj' })
    const { admission } = await admissionOver(store, { refuse: true })
    const outcome = await admission.ensureBound('s1', join(made.binding.placeholder, 'src'))
    assert.equal(outcome.action, 'bind')
    assert.equal(outcome.ok, false)
    assert.deepEqual(preStepReply(outcome), { kind: 'reject' }, 'the step is stopped, never run locally')
    assert.match(admission.lastFailure(), /box-a/, 'the failure names the host')
    assert.match(admission.lastFailure(), /Host key verification failed/, 'and carries the host\'s own reason')
    assert.equal(admission.stats.rejected, 1)
  })
})

test('a removed workspace rejects instead of landing on the survivor', async () => {
  await withHome(async ({ store, workspaces }) => {
    const keep = await workspaces.create({ host: 'box-a', root: '/srv/a' })
    const drop = await workspaces.create({ host: 'box-b', root: '/srv/b' })
    await workspaces.remove(drop.binding.id)
    const { admission, selects, selections } = await admissionOver(store)
    // The session log still names the removed workspace; its cwd now sits under the survivor.
    const cwd = join(keep.binding.placeholder, 'x')
    selections.set('s1', { workspaceId: drop.binding.id })
    const outcome = await admission.ensureBound('s1', cwd)
    assert.equal(outcome.action, 'reject')
    assert.equal(outcome.ok, false)
    assert.equal(outcome.code, 'workspace-gone')
    assert.equal(selects.length, 0, 'the survivor is NOT guessed at: rebinding would move the session')
    assert.deepEqual(preStepReply(outcome), { kind: 'reject' })
  })
})

test('a local session is untouched end to end', async () => {
  await withHome(async ({ store, workspaces }) => {
    await workspaces.create({ host: 'box-a', root: '/srv/a' })
    const { admission, selects } = await admissionOver(store)
    const outcome = await admission.ensureBound('s1', join(tmpdir(), 'somewhere-local'))
    assert.equal(outcome.action, 'none')
    assert.equal(selects.length, 0)
    assert.equal(admission.stats.selects, 0)
  })
})
