// claim-object.test.mjs -- the browser bridge reads a claim from the Host's own selection.
//
// find 18: toolExecHosts.selectionOf(session) and .set(session, target) take the
// SESSION OBJECT. The page only ever sends an id. Handing the string straight to the
// real service threw "Cannot use 'in' operator to search for 'readonlyView' in x" once
// the cell actually mounted exec-host. The admission tracker already receives the
// object on session/created; the bridge now reads that same registry.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { attachAdmission, attachRemoteApi } from '../src/index.ts'
import { createSessionRegistry } from '../src/session-registry.ts'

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

function hostWith({ service, session }) {
  const routes = []
  const listeners = new Map()
  const host = {
    webServer: { register(route) { routes.push(route); return () => {} } },
    toolExecHosts: service,
    sessions: {},
    get(name) { return this[name] },
    inject(deps, callback) { callback({ webServer: this.webServer, toolExecHosts: this.toolExecHosts, sessions: this.sessions }) },
    on(event, listener) { if (!listeners.has(event)) listeners.set(event, []); listeners.get(event).push(listener); return () => {} },
    effect() {},
    logger: { info() {}, warn() {} },
  }
  return { host, routes, emit: (event, payload) => { for (const fn of listeners.get(event) ?? []) fn(payload) } }
}

async function claimOf(route, sessionId) {
  const req = new Req('POST')
  const out = res()
  const pending = route.handler(req, out)
  queueMicrotask(() => req.emit('data', JSON.stringify({ op: 'bindings', sessionId })))
  queueMicrotask(() => req.emit('end'))
  await pending
  return JSON.parse(out.body)
}

test('a claim is read from the Service OBJECT, never from the bare id string', async () => {
  // The mock behaves like the real toolExecHosts: anything that is not an object
  // throws the same TypeError the live cell produced, so passing the string reds.
  const SESSION = { id: 's-remote', readonlyView: true }
  const seen = []
  const service = {
    selectionOf(session) {
      if (session === null || typeof session !== 'object') throw new TypeError("Cannot use 'in' operator to search for 'readonlyView' in " + String(session))
      seen.push(session)
      return session === SESSION ? { host: 'wslremote', cwd: '/home/joshua/proj' } : undefined
    },
    async set() {},
  }
  const { host, routes, emit } = hostWith({ service, session: SESSION })
  const registry = createSessionRegistry()
  attachAdmission(host, registry)
  attachRemoteApi(host, registry)
  assert.equal(routes.length, 1)
  emit('session/created', SESSION)
  const reply = await claimOf(routes[0], 's-remote')
  assert.equal(reply.ok, true)
  assert.deepEqual(reply.value.sessions, [{ sessionId: 's-remote', id: '', host: 'wslremote', root: '/home/joshua/proj' }])
  assert.deepEqual(seen, [SESSION], 'the service was handed the Session object the Host published')
})

test('an id this Host never published is no claim, not a thrown service call', async () => {
  // Negative control: skipping the registry lookup (or calling selectionOf('ghost'))
  // either throws or produces a row; both fail here.
  let called = 0
  const service = {
    selectionOf() { called += 1; throw new TypeError('should not be called for an unpublished id') },
    async set() {},
  }
  const { host, routes, emit } = hostWith({ service, session: null })
  const registry = createSessionRegistry()
  attachAdmission(host, registry)
  attachRemoteApi(host, registry)
  emit('session/created', { id: 's-1', readonlyView: true })
  const reply = await claimOf(routes[0], 'ghost')
  assert.equal(reply.ok, true)
  assert.deepEqual(reply.value.sessions, [])
  assert.equal(called, 0)
})

test('a selectionOf that throws on a published session is answered as no claim', async () => {
  const { host, routes, emit } = hostWith({ service: { selectionOf() { throw new Error('boom') }, async set() {} } })
  const registry = createSessionRegistry()
  attachAdmission(host, registry)
  attachRemoteApi(host, registry)
  emit('session/created', { id: 's-1', readonlyView: true })
  const reply = await claimOf(routes[0], 's-1')
  assert.equal(reply.ok, true)
  assert.deepEqual(reply.value.sessions, [])
})
