// session-resume.test.mjs -- a session that comes back to life still knows where it lives.
//
// Plan task_32: resume/fork. Three rules, and one of them is the reason this file
// exists:
//
//   1. A selection the session log restored is LEFT ALONE -- re-selecting would
//      move a resumed session's files for no reason.
//   2. A cwd under a binding whose selection the log did NOT carry is FILLED once,
//      because a resume that quietly stays local is the silent wrong directory.
//   3. A selection naming a workspace that no longer exists (its host was removed)
//      is a REJECTION: falling back to the cwd's binding would put the session on
//      another host, the exact wrong-place outcome rule 2 exists to prevent.
//
// Rule 3 is narrow: a selection naming a DIFFERENT, still-existing workspace is an
// ordinary rebind, because the cwd genuinely moved into that binding.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAdmission, preStepReply } from '../src/session-admission.ts'
import { decideBind, createSessionBindingIndex } from '../src/session-binding.ts'

const HOME = '/home/u/.dsh'
const ALPHA = HOME + '/remote-workspaces/alpha/root'
const BETA = HOME + '/remote-workspaces/beta/root'
const binding = (id, placeholder) => ({ id, host: 'host-' + id, root: '/srv/' + id, placeholder })

/** An admission over a host whose log restored (or lost) a selection. */
function fakeHost(options = {}) {
  const calls = { select: [], selection: [] }
  const ports = {
    match: (cwd) => (options.match ? options.match(cwd) : null),
    selectionOf: (id) => {
      calls.selection.push(id)
      return options.selection ? options.selection(id) : null
    },
    select: async (id, target) => {
      calls.select.push([id, target.id])
      return options.select ? await options.select(id, target) : { ok: true }
    },
    knownWorkspaceIds: options.knownIds ? () => new Set(options.knownIds) : undefined,
  }
  return { calls, ports }
}

test('a selection the log restored is left alone: no re-select on resume', async () => {
  const { calls, ports } = fakeHost({ match: () => binding('alpha', ALPHA), selection: () => ({ workspaceId: 'alpha' }), knownIds: ['alpha'] })
  const outcome = await createAdmission(ports).ensureBound('s1', ALPHA + '/src')
  assert.equal(outcome.action, 'skip')
  assert.equal(outcome.ok, true)
  assert.equal(outcome.bindingId, 'alpha')
  assert.equal(calls.select.length, 0, 'a resumed session is not re-selected')
})

test('a selection the log lost is filled once, never left running locally', async () => {
  const { calls, ports } = fakeHost({ match: () => binding('alpha', ALPHA), selection: () => '', knownIds: ['alpha'] })
  const outcome = await createAdmission(ports).ensureBound('s1', ALPHA + '/src')
  assert.equal(outcome.action, 'bind')
  assert.equal(outcome.ok, true)
  assert.deepEqual(calls.select, [['s1', 'alpha']])
})

test('a selection naming a removed workspace REJECTS: it never lands on another host', async () => {
  const { calls, ports } = fakeHost({ match: () => binding('beta', BETA), selection: () => ({ workspaceId: 'gone' }), knownIds: ['beta'] })
  const outcome = await createAdmission(ports).ensureBound('s1', BETA + '/src')
  assert.equal(outcome.action, 'reject')
  assert.equal(outcome.ok, false)
  assert.equal(outcome.code, 'workspace-gone')
  assert.match(outcome.reason, /gone/)
  assert.equal(calls.select.length, 0, 'rebinding would move the session to another host')
  assert.deepEqual(preStepReply(outcome), { kind: 'reject' })
})

test('a selection naming a different LIVE workspace is an ordinary rebind', async () => {
  const { calls, ports } = fakeHost({ match: () => binding('beta', BETA), selection: () => ({ workspaceId: 'alpha' }), knownIds: ['alpha', 'beta'] })
  const outcome = await createAdmission(ports).ensureBound('s1', BETA + '/src')
  assert.equal(outcome.action, 'bind')
  assert.equal(outcome.bindingId, 'beta')
  assert.deepEqual(calls.select, [['s1', 'beta']])
})

test('a forked session fills its own selection, and only its own', async () => {
  const { calls, ports } = fakeHost({ match: () => binding('alpha', ALPHA), selection: (id) => (id === 'parent' ? { workspaceId: 'alpha' } : null), knownIds: ['alpha'] })
  const admission = createAdmission(ports)
  const child = await admission.ensureBound('fork-1', ALPHA + '/src')
  const parent = await admission.ensureBound('parent', ALPHA + '/src')
  assert.equal(child.action, 'bind')
  assert.deepEqual(calls.select, [['fork-1', 'alpha']], 'the parent needed nothing')
  assert.equal(parent.action, 'skip')
})

test('decideBind names the gone workspace, and only when the id set says so', () => {
  const alpha = binding('alpha', ALPHA)
  const known = { knownIds: ['alpha'] }
  assert.equal(decideBind({ binding: alpha, selection: 'alpha', ...known }).action, 'skip')
  assert.equal(decideBind({ binding: alpha, selection: '', ...known }).action, 'bind')
  const gone = decideBind({ binding: alpha, selection: 'gone', ...known })
  assert.equal(gone.action, 'reject')
  assert.equal(gone.code, 'workspace-gone')
  assert.equal(decideBind({ binding: alpha, selection: 'gone' }).action, 'bind')
})

test('the index answers the same way the admission reads it', () => {
  const index = createSessionBindingIndex([binding('alpha', ALPHA), binding('beta', BETA)])
  assert.equal(index.match(ALPHA + '/src/deep')?.id, 'alpha')
  assert.equal(index.match(BETA + '/x')?.id, 'beta')
  assert.equal(index.match('/tmp/x'), null)
})
