// session-admission.test.mjs -- the two hooks that put a session under its workspace.
//
// Phase 4 rules (plan task_30/31): `session/created` and `agent/pre-step` each call
// ensureBound once; a cwd outside every binding runs LOCALLY and is never touched; a
// failed selection REJECTS the step with the cause and never falls back to local;
// concurrent steps for one session select ONCE; and a reply that arrives after the
// session moved on is dropped instead of applied to whoever comes next.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAdmission, preStepReply } from '../src/session-admission.ts'
import { attachSessionHooks, sessionIdOf, cwdOf } from '../src/session-hooks.ts'

const HOME = '/home/u/.dsh'
const ALPHA = `${HOME}/remote-workspaces/alpha/root`
const BETA = `${HOME}/remote-workspaces/beta/root`
const binding = (id, placeholder) => ({ id, host: `host-${id}`, root: `/srv/${id}`, title: id, placeholder, createdAt: '2026-01-01T00:00:00.000Z' })

/** A host that answers every question the admission asks, recording each call. */
function fakeHost(options = {}) {
  const calls = { select: [], selection: [] }
  let live = new Set(options.live ?? ['s1', 's2'])
  const handlers = new Map()
  const warns = []
  const ports = {
    match: (cwd) => options.match ? options.match(cwd) : null,
    selectionOf: (id) => {
      calls.selection.push(id)
      return options.selection ? options.selection(id) : null
    },
    select: async (id, target) => {
      calls.select.push([id, target.id])
      if (options.select) return options.select(id, target)
      return { ok: true }
    },
    isLive: (id) => live.has(id),
  }
  const host = {
    calls,
    warns,
    on(event, handler) {
      assert.ok(event === 'session/created' || event === 'agent/pre-step', `unexpected event ${event}`)
      const rows = handlers.get(event) ?? []
      rows.push(handler)
      handlers.set(event, rows)
      return () => {}
    },
    logger: { info() {}, warn(message) { warns.push(message) } },
    kill: (id) => live.delete(id),
    handler: (event) => handlers.get(event) ?? [],
  }
  return { host, ports }
}

test('a cwd outside every binding runs locally: nothing is selected', async () => {
  const { host, ports } = fakeHost()
  const admission = createAdmission(ports)
  const outcome = await admission.ensureBound('s1', '/tmp/elsewhere')
  assert.equal(outcome.action, 'none')
  assert.equal(outcome.ok, true)
  assert.equal(host.calls.select.length, 0)
  assert.equal(preStepReply(outcome), undefined)
})

test('a bound session selects its workspace once and passes when the host agrees', async () => {
  const { host, ports } = fakeHost({ match: () => binding('alpha', ALPHA) })
  const admission = createAdmission(ports)
  const outcome = await admission.ensureBound('s1', `${ALPHA}/src`)
  assert.equal(outcome.action, 'bind')
  assert.equal(outcome.bindingId, 'alpha')
  assert.equal(outcome.ok, true)
  assert.deepEqual(host.calls.select, [['s1', 'alpha']])
  assert.equal(preStepReply(outcome), undefined)
})

test('a session already holding the workspace is skipped, not re-selected', async () => {
  const { host, ports } = fakeHost({ match: () => binding('alpha', ALPHA), selection: () => 'alpha' })
  const admission = createAdmission(ports)
  const outcome = await admission.ensureBound('s1', ALPHA)
  assert.equal(outcome.action, 'skip')
  assert.equal(outcome.ok, true)
  assert.equal(host.calls.select.length, 0)
})

test('a failed selection rejects the step with its cause and never falls back to local', async () => {
  const { host, ports } = fakeHost({
    match: () => binding('alpha', ALPHA),
    select: async () => ({ ok: false, error: 'the host refused: no ssh key' }),
  })
  const admission = createAdmission(ports)
  const outcome = await admission.ensureBound('s1', ALPHA)
  assert.equal(outcome.action, 'bind')
  assert.equal(outcome.ok, false)
  assert.equal(outcome.dropped, undefined)
  assert.match(outcome.error ?? '', /no ssh key/)
  assert.deepEqual(preStepReply(outcome), { kind: 'reject' })
  assert.match(admission.lastFailure() ?? '', /alpha/)
  assert.match(admission.lastFailure() ?? '', /no ssh key/)
  // Falling back to local would be a second decision; there is exactly one call.
  assert.equal(host.calls.select.length, 1)
  assert.equal(admission.stats.rejected, 1)
})

test('a selection that throws is a rejection with the message, not a crash', async () => {
  const { ports } = fakeHost({
    match: () => binding('alpha', ALPHA),
    select: async () => { throw new Error('socket closed') },
  })
  const admission = createAdmission(ports)
  const outcome = await admission.ensureBound('s1', ALPHA)
  assert.equal(outcome.ok, false)
  assert.match(outcome.error ?? '', /socket closed/)
  assert.deepEqual(preStepReply(outcome), { kind: 'reject' })
})

test('twenty concurrent steps for one session select exactly once', async () => {
  const { host, ports } = fakeHost({ match: () => binding('alpha', ALPHA) })
  const admission = createAdmission(ports)
  const outcomes = await Promise.all(Array.from({ length: 20 }, () => admission.ensureBound('s1', ALPHA)))
  assert.equal(host.calls.select.length, 1)
  assert.equal(outcomes.length, 20)
  for (const outcome of outcomes) {
    assert.equal(outcome.bindingId, 'alpha')
    assert.equal(outcome.ok, true)
  }
  assert.equal(admission.stats.reused, 19)
})

test('a reply that arrives after the session moved on is dropped, not applied', async () => {
  let release
  const parked = new Promise((resolve) => { release = resolve })
  const { host, ports } = fakeHost({
    match: () => binding('alpha', ALPHA),
    select: async () => { await parked; return { ok: true } },
  })
  const admission = createAdmission(ports)
  const pending = admission.ensureBound('s1', ALPHA)
  // The session dies while the host is still answering.
  host.kill('s1')
  release()
  const outcome = await pending
  assert.equal(outcome.dropped, true)
  assert.equal(outcome.ok, false)
  assert.match(outcome.reason, /moved on/)
  assert.equal(admission.stats.dropped, 1)
})

test('two sessions never share a reply, even while both are in flight', async () => {
  const { host, ports } = fakeHost({
    match: (cwd) => cwd === ALPHA ? binding('alpha', ALPHA) : binding('beta', BETA),
  })
  const admission = createAdmission(ports)
  const [first, second] = await Promise.all([
    admission.ensureBound('s1', ALPHA),
    admission.ensureBound('s2', BETA),
  ])
  assert.equal(first.bindingId, 'alpha')
  assert.equal(second.bindingId, 'beta')
  assert.deepEqual(host.calls.select, [['s1', 'alpha'], ['s2', 'beta']])
})

test('the hooks are attached once each; session/created reports, pre-step decides', async () => {
  const { host, ports } = fakeHost({
    match: (cwd) => cwd === ALPHA ? binding('alpha', ALPHA) : null,
    select: async (id) => id === 's2' ? { ok: false, error: 'nope' } : { ok: true },
  })
  const admission = createAdmission(ports)
  attachSessionHooks(host, admission)
  assert.equal(host.handler('session/created').length, 1)
  assert.equal(host.handler('agent/pre-step').length, 1)

  const session = { id: 's1', header: { cwd: ALPHA } }
  assert.equal(sessionIdOf(session), 's1')
  assert.equal(cwdOf(session), ALPHA)

  // A created session that cannot bind is a warning; it is not a rejection (nothing asked yet).
  await host.handler('session/created')[0]({ id: 's2', header: { cwd: ALPHA } })
  assert.equal(host.warns.length, 1)
  assert.match(host.warns[0], /nope/)

  // A bound session that cannot bind rejects the step.
  const step = host.handler('agent/pre-step')[0]
  const payload = { agent: { session: { id: 's2', header: { cwd: ALPHA } } } }
  let nextCalls = 0
  const decision = await step(payload, async () => { nextCalls += 1; return { kind: 'enter', messages: [] } })
  assert.deepEqual(decision, { kind: 'reject' })
  assert.equal(nextCalls, 0)

  // A local session passes through untouched.
  const localPayload = { agent: { session: { id: 's1', header: { cwd: '/tmp/x' } } } }
  const local = await step(localPayload, async () => { nextCalls += 1; return { kind: 'enter', messages: [] } })
  assert.deepEqual(local, { kind: 'enter', messages: [] })
  assert.equal(nextCalls, 1)
})

test('a session whose header carries no cwd is left alone', async () => {
  const { host, ports } = fakeHost({ match: () => binding('alpha', ALPHA) })
  const admission = createAdmission(ports)
  const outcome = await admission.ensureBound('s1', undefined)
  assert.equal(outcome.action, 'none')
  assert.equal(outcome.ok, true)
  assert.equal(host.calls.select.length, 0)
})
