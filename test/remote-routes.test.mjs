// remote-routes.test.mjs -- the HTTP face of the bridge: POST only, a bounded body, and
// a caller that leaves being a real cancel instead of a late reply into a dead socket.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerRemoteRoutes, ROUTE_PATH, MAX_BODY_BYTES } from '../src/remote-routes.ts'

function server() {
  const routes = []
  const webServer = {
    register(route) {
      routes.push(route)
      return () => { routes.length = 0 }
    },
  }
  return { routes, webServer }
}

function deps(overrides = {}) {
  const calls = []
  return {
    calls,
    value: {
      hosts: () => ['build-1', 'build-2'],
      browse: async (request) => {
        calls.push(request)
        return { ok: true, host: request.host, path: request.path ?? '/home/u', entries: [] }
      },
      ...overrides,
    },
  }
}

class Req extends EventEmitter {
  constructor(method) {
    super()
    this.method = method
  }
}

function res() {
  const emitter = new EventEmitter()
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writableEnded: false,
    on(event, listener) { emitter.on(event, listener); return this },
    emit(event) { emitter.emit(event) },
    setHeader(name, value) { this.headers[name] = value },
    end(body) { this.body = body === undefined ? '' : body; this.writableEnded = true },
  }
}

async function answer(route, { method = 'POST', body } = {}) {
  const req = new Req(method)
  const out = res()
  const pending = route.handler(req, out)
  const text = body === undefined ? undefined : JSON.stringify(body)
  if (text !== undefined) queueMicrotask(() => req.emit('data', text))
  queueMicrotask(() => req.emit('end'))
  await pending
  return { req, out, json: out.body === '' ? undefined : JSON.parse(out.body) }
}

test('one prefix route at the bridge path, and dispose unregisters it', () => {
  const { routes, webServer } = server()
  const handle = registerRemoteRoutes(webServer, deps().value)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, ROUTE_PATH)
  assert.equal(routes[0].auth, undefined, 'auth is left to the Host default (required)')
  assert.equal(typeof handle.dispose, 'function')
  handle.dispose()
  assert.equal(routes.length, 0)
})

test('a host without a web server gets no route, not a broken one', () => {
  assert.equal(registerRemoteRoutes(undefined, deps().value), null)
  assert.equal(registerRemoteRoutes({}, deps().value), null)
})

test('listHosts answers the one envelope', async () => {
  const { routes, webServer } = server()
  const { value } = deps()
  registerRemoteRoutes(webServer, value)
  const { out, json } = await answer(routes[0], { body: { op: 'listHosts' } })
  assert.equal(out.statusCode, 200)
  assert.equal(out.headers['content-type'], 'application/json; charset=utf-8')
  assert.deepEqual(json, { ok: true, op: 'listHosts', value: ['build-1', 'build-2'] })
})

test('an unknown op is refused and touches no dependency', async () => {
  const { routes, webServer } = server()
  const recorded = deps({ hosts: () => { throw new Error('touched') } })
  registerRemoteRoutes(webServer, recorded.value)
  const { out, json } = await answer(routes[0], { body: { op: 'rm -rf' } })
  assert.equal(out.statusCode, 200, 'a caller mistake is still an answered call')
  assert.equal(json.ok, false)
  assert.equal(json.code, 'bad-op')
  assert.equal(recorded.calls.length, 0)
})

test('create without a capability names it, and a refusal keeps the workspace code', async () => {
  const { routes, webServer } = server()
  registerRemoteRoutes(webServer, deps().value)
  const missing = await answer(routes[0], { body: { op: 'create', host: 'h', root: '/srv/p' } })
  assert.equal(missing.json.code, 'capability')
  const refusing = {
    ...deps().value,
    create: async () => {
      const error = new Error('registry said no')
      error.code = 'workspace/registry'
      throw error
    },
  }
  const second = server()
  registerRemoteRoutes(second.webServer, refusing)
  const refused = await answer(second.routes[0], { body: { op: 'create', host: 'h', root: '/srv/p' } })
  assert.equal(refused.json.ok, false)
  assert.equal(refused.json.code, 'workspace/registry')
  assert.equal(refused.json.message, 'registry said no')
})

test('GET is 405 and the body is never read', async () => {
  const { routes, webServer } = server()
  const recorded = deps()
  registerRemoteRoutes(webServer, recorded.value)
  const { out, json } = await answer(routes[0], { method: 'GET' })
  assert.equal(out.statusCode, 405)
  assert.equal(json.code, 'method')
  assert.equal(recorded.calls.length, 0)
})

test('a body over the cap is refused before any dependency is read', async () => {
  const { routes, webServer } = server()
  const hosts = { calls: 0 }
  const recorded = deps({ hosts: () => { hosts.calls += 1; return [] } })
  registerRemoteRoutes(webServer, recorded.value)
  const { out, json } = await answer(routes[0], { body: { op: 'listHosts', pad: 'x'.repeat(MAX_BODY_BYTES + 1) } })
  assert.equal(out.statusCode, 413)
  assert.equal(json.code, 'too-large')
  assert.equal(hosts.calls, 0)
})

test('a body that is not JSON is a 400, not a crash', async () => {
  const { routes, webServer } = server()
  registerRemoteRoutes(webServer, deps().value)
  const req = new Req('POST')
  const out = res()
  const pending = routes[0].handler(req, out)
  queueMicrotask(() => req.emit('data', 'not json'))
  queueMicrotask(() => req.emit('end'))
  await pending
  assert.equal(out.statusCode, 400)
  assert.equal(JSON.parse(out.body).code, 'bad-json')
})

test('a caller that closes mid-listing aborts the browse signal', async () => {
  const { routes, webServer } = server()
  const seen = []
  let release
  const ready = new Promise((resolve) => { release = resolve })
  const value = {
    hosts: () => ['build-1'],
    browse: (request) => new Promise((resolve) => {
      seen.push({ aborted: request.signal.aborted })
      request.signal.addEventListener('abort', () => {
        seen.push({ aborted: request.signal.aborted })
        resolve({ ok: false, host: request.host, code: 'cancelled', message: 'the caller left' })
      })
      release()
    }),
  }
  registerRemoteRoutes(webServer, value)
  const req = new Req('POST')
  const out = res()
  const pending = routes[0].handler(req, out)
  queueMicrotask(() => req.emit('data', JSON.stringify({ op: 'browse', host: 'build-1' })))
  queueMicrotask(() => req.emit('end'))
  await ready
  // The REQUEST closing is not the caller leaving: it fires once the body is consumed.
  // The response closing before it ended is (findings 17).
  out.emit('close')
  await pending
  assert.equal(seen.length, 2)
  assert.equal(seen[0].aborted, false, 'the signal starts clear')
  assert.equal(seen[1].aborted, true, 'the close event reached the browse call')
  assert.equal(JSON.parse(out.body).code, 'cancelled')
})

test('a request whose body was consumed closes is NOT a cancel: the browse still ran', async () => {
  // findings 17: Node emits `close` on the request as soon as its body has been read.
  // Listening to it there cancelled every browse before the ssh child ever started --
  // the live cell answered `cancelled before it started` for every path. The negative
  // control is `req.on('close', onGone)`: it reds on the assertion below.
  const { routes, webServer } = server()
  const seen = []
  let release
  const ready = new Promise((resolve) => { release = resolve })
  const value = {
    hosts: () => ['build-1'],
    browse: (request) => new Promise((resolve) => {
      seen.push({ aborted: request.signal.aborted })
      request.signal.addEventListener('abort', () => seen.push({ aborted: true }))
      release()
      setTimeout(() => resolve({ ok: true, host: request.host, path: '/', entries: [] }), 20)
    }),
  }
  registerRemoteRoutes(webServer, value)
  const req = new Req('POST')
  const out = res()
  const pending = routes[0].handler(req, out)
  queueMicrotask(() => req.emit('data', JSON.stringify({ op: 'browse', host: 'build-1' })))
  queueMicrotask(() => req.emit('end'))
  await ready
  req.emit('close')
  await pending
  assert.deepEqual(seen, [{ aborted: false }], 'consuming the body is not the caller leaving')
  assert.equal(JSON.parse(out.body).ok, true)
})
