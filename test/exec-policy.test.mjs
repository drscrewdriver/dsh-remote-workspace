// exec-policy.test.mjs -- alpha.1 execHostPolicy detection, normalization, and the
// live admission / claim / host-list seams that use it. The old toolExecHosts path
// remains covered by claim-object.test.mjs and lifecycle.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isPolicyService, normalizeCurrentHost } from '../src/compat/exec-policy.ts'
import { bindingsPath } from '../src/bindings.ts'
import { attachAdmission, attachRemoteApi } from '../src/index.ts'
import { createSessionRegistry } from '../src/session-registry.ts'

test('isPolicyService requires the complete policy surface', () => {
  const full = { currentHost() {}, setAllowedHosts() {}, setCurrentHost() {} }
  assert.equal(isPolicyService(full), true)
  assert.equal(isPolicyService({ ...full, setCurrentHost: undefined }), false)
  assert.equal(isPolicyService({ currentHost() {}, setAllowedHosts() {} }), false)
  assert.equal(isPolicyService(null), false)
  assert.equal(isPolicyService('policy'), false)
})

test('normalizeCurrentHost maps exec-host to {host,cwd} and treats local/malformed as no remote claim', () => {
  assert.deepEqual(normalizeCurrentHost({ kind: 'exec-host', id: 'ssh-box', cwd: '/srv/proj' }), { host: 'ssh-box', cwd: '/srv/proj' })
  assert.equal(normalizeCurrentHost({ kind: 'local' }), undefined)
  assert.equal(normalizeCurrentHost({ kind: 'exec-host', id: '', cwd: '/srv' }), undefined)
  assert.equal(normalizeCurrentHost({ kind: 'exec-host', id: 'ssh-box', cwd: '' }), undefined)
  assert.equal(normalizeCurrentHost({ kind: 'other', id: 'ssh-box', cwd: '/srv' }), undefined)
  assert.equal(normalizeCurrentHost(undefined), undefined)
})

function res() {
  const emitter = new EventEmitter()
  return {
    statusCode: 0, headers: {}, body: '', writableEnded: false,
    on(event, listener) { emitter.on(event, listener); return this },
    setHeader(name, value) { this.headers[name] = value },
    end(body) { this.body = body === undefined ? '' : body; this.writableEnded = true },
  }
}
class Req extends EventEmitter {
  constructor(method = 'POST') { super(); this.method = method }
}
async function post(route, body) {
  const req = new Req('POST')
  const out = res()
  const pending = route.handler(req, out)
  queueMicrotask(() => req.emit('data', JSON.stringify(body)))
  queueMicrotask(() => req.emit('end'))
  await pending
  return JSON.parse(out.body)
}

test('alpha.1 policy fake: select calls setAllowedHosts + setCurrentHost(agent), claim reads currentHost, resume skips, hosts uses execHosts.list', async () => {
  const home = await mkdtemp(join(tmpdir(), 'rw-exec-policy-'))
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const placeholder = join(home, 'remote-workspaces', 'ws1', 'root')
    const binding = {
      id: 'ws1', host: 'box', root: '/srv/ws1', title: 'ws1', placeholder, createdAt: '2026-12-24T00:00:00.000Z',
    }
    const file = bindingsPath(home)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ version: 1, workspaces: { ws1: binding } }), 'utf8')

    const session = { id: 's1', header: { cwd: placeholder + '/src' } }
    const agent = { id: 's1', session }
    const listeners = new Map()
    const routes = []
    const webServer = { register(route) { routes.push(route); return () => {} } }
    const calls = { inject: [], setAllowed: [], setCurrent: [], currentHost: 0 }
    let current = { kind: 'local' }
    const policy = {
      currentHost(input) {
        calls.currentHost += 1
        assert.equal(input, session)
        return current
      },
      setAllowedHosts(input, hosts) {
        assert.equal(input, session)
        assert.deepEqual(hosts, [{ kind: 'exec-host', id: 'ssh-box', cwd: '/srv/ws1' }])
        calls.setAllowed.push(hosts)
      },
      async setCurrentHost(inputAgent, host) {
        assert.equal(inputAgent, agent)
        calls.setCurrent.push(host)
        current = host
      },
    }
    const execHosts = { list: () => [{ handle: 'ssh-box', displayName: 'Build Box' }] }
    const agents = { get(id) { return id === 's1' ? agent : undefined } }
    const host = {
      get(name) {
        if (name === 'execHostPolicy') return policy
        if (name === 'execHosts') return execHosts
        if (name === 'agents') return agents
        if (name === 'sessions') return {}
        if (name === 'webServer') return webServer
        return undefined
      },
      has(name) { return ['execHostPolicy', 'execHosts', 'agents', 'sessions', 'webServer'].includes(name) },
      inject(deps, callback) {
        calls.inject.push([...deps])
        if (deps.length === 1 && deps[0] === 'webServer') callback({ webServer })
        else if (deps.includes('execHostPolicy')) callback({ execHostPolicy: policy, execHosts, agents, sessions: {} })
        else callback({ toolExecHosts: undefined, execHosts, sessions: {} })
      },
      on(event, listener) {
        listeners.set(event, [...(listeners.get(event) ?? []), listener])
        return () => {}
      },
      effect(action) { const dispose = action(); return () => { if (typeof dispose === 'function') dispose() } },
      logger: { info() {}, warn() {} },
    }

    const registry = createSessionRegistry()
    attachAdmission(host, registry)
    assert.deepEqual(calls.inject[0], ['execHostPolicy', 'execHosts', 'agents', 'sessions'])
    attachRemoteApi(host, registry)
    assert.deepEqual(calls.inject[1], ['webServer'])
    assert.equal(routes.length, 1)

    // Publish the session and let the binding snapshot refresh before the real step.
    for (const created of listeners.get('session/created') ?? []) await created(session)
    await new Promise((resolve) => setTimeout(resolve, 25))

    const step = (listeners.get('agent/pre-step') ?? [])[0]
    assert.equal(typeof step, 'function')
    let nextCalls = 0
    const go = async () => { nextCalls += 1; return { kind: 'enter', messages: [] } }
    const first = await step({ agent }, go)
    assert.deepEqual(first, { kind: 'enter', messages: [] })
    assert.equal(nextCalls, 1)
    assert.equal(calls.setAllowed.length, 1)
    assert.deepEqual(calls.setCurrent, [{ kind: 'exec-host', id: 'ssh-box', cwd: '/srv/ws1' }])

    // The Host now reports the selected exec-host: selectionOf normalizes currentHost
    // back to {workspaceId}, so the same binding is skipped instead of re-selected.
    const second = await step({ agent }, go)
    assert.deepEqual(second, { kind: 'enter', messages: [] })
    assert.equal(nextCalls, 2)
    assert.equal(calls.setAllowed.length, 1, 'a held workspace is never re-selected')
    assert.ok(calls.currentHost > 0)

    const listed = await post(routes[0], { op: 'listHosts' })
    assert.deepEqual(listed, { ok: true, op: 'listHosts', value: ['Build Box'] })
    const claimed = await post(routes[0], { op: 'bindings', sessionId: 's1' })
    assert.deepEqual(claimed, {
      ok: true, op: 'bindings',
      value: { sessions: [{ sessionId: 's1', id: '', host: 'box', root: '/srv/ws1' }] },
    })
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    await rm(home, { recursive: true, force: true })
  }
})
