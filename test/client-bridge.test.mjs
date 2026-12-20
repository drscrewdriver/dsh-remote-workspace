// client-bridge.test.mjs -- the browser half's only transport: one same-origin POST that
// keeps the Host's code, so the page can print what actually went wrong.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHttpFace, BRIDGE_PATH } from '../src/client/bridge.ts'

function fetchWith(reply, { status = 200 } = {}) {
  const calls = []
  const impl = async (input, init) => {
    calls.push({ input, init })
    return { ok: status >= 200 && status < 300, status, json: async () => reply }
  }
  return { calls, impl }
}

test('posts one JSON op to the bridge path, same origin', async () => {
  const { calls, impl } = fetchWith({ ok: true, op: 'listHosts', value: ['build-1'] })
  const face = createHttpFace({ fetch: impl })
  const hosts = await face.listHosts()
  assert.deepEqual(hosts, ['build-1'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].input, BRIDGE_PATH)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].init.body), { op: 'listHosts' })
})

test('browse and create carry exactly the fields the Host validates', async () => {
  const { calls, impl } = fetchWith({ ok: true, op: 'browse', value: { ok: true, host: 'h', path: '/srv', entries: [] } })
  const face = createHttpFace({ fetch: impl })
  await face.browse('build-1')
  await face.browse('build-1', '/srv')
  await face.create({ host: 'build-1', root: '/srv/proj' })
  assert.deepEqual(JSON.parse(calls[0].init.body), { op: 'browse', host: 'build-1' })
  assert.deepEqual(JSON.parse(calls[1].init.body), { op: 'browse', host: 'build-1', path: '/srv' })
  assert.deepEqual(JSON.parse(calls[2].init.body), { op: 'create', host: 'build-1', root: '/srv/proj' })
})

test('a refusal becomes an Error that keeps the Host code and sentence', async () => {
  const { impl } = fetchWith({ ok: false, op: 'browse', code: 'unreachable', message: 'ssh: connect to host timed out' })
  const face = createHttpFace({ fetch: impl })
  await assert.rejects(face.browse('build-1'), (error) => {
    assert.equal(error.code, 'unreachable')
    assert.equal(error.message, 'ssh: connect to host timed out')
    return true
  })
})

test('an HTTP failure without an envelope still names itself', async () => {
  const { impl } = fetchWith(undefined, { status: 500 })
  const face = createHttpFace({ fetch: impl })
  await assert.rejects(face.listHosts(), (error) => {
    assert.equal(error.code, 'http-500')
    return true
  })
})

test('a transport failure is not reported as an empty Host list', async () => {
  const face = createHttpFace({ fetch: async () => { throw new Error('ECONNREFUSED') } })
  await assert.rejects(face.listHosts(), (error) => {
    assert.equal(error.code, 'bridge/network')
    assert.match(error.message, /ECONNREFUSED/)
    return true
  })
})


test('the bridge forwards a git read with the repo path as data', async () => {
  const { calls, impl } = fetchWith({ ok: true, op: 'gitStatus', value: { ok: true, entries: [], truncated: false } })
  const face = createHttpFace({ fetch: impl })
  const value = await face.gitStatus('s1', '/data/proj')
  assert.deepEqual(JSON.parse(calls[0].init.body), { op: 'gitStatus', sessionId: 's1', repoPath: '/data/proj' })
  assert.equal(value.ok, true)
  const second = fetchWith({ ok: true, op: 'gitDiff', value: { ok: true, text: 'd', truncated: true } })
  await createHttpFace({ fetch: second.impl }).gitDiff('s1', '/data/proj')
  assert.deepEqual(JSON.parse(second.calls[0].init.body), { op: 'gitDiff', sessionId: 's1', repoPath: '/data/proj' })
})
