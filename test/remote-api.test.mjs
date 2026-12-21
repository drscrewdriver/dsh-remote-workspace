// remote-api.test.mjs -- one envelope for every browser call, and the facts it preserves.
//
// Rules under test: a caller's mistake is a refusal (never a throw), an unknown op
// touches no dependency, and a browse failure keeps its own code instead of collapsing
// into one generic error the picker could not render.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handleRemoteApi, REMOTE_OPS } from '../src/remote-api.ts'

function deps({ hosts = ['build-1', 'build-2'], listing } = {}) {
  const calls = []
  return {
    calls,
    value: {
      hosts: () => hosts,
      browse: async request => {
        calls.push(request)
        if (listing !== undefined) return listing(request)
        return { ok: true, host: request.host, path: request.path ?? '/home/u', entries: [] }
      },
    },
  }
}

test('an op outside the closed set is refused without touching a dependency', async () => {
  const { calls, value } = deps()
  const reply = await handleRemoteApi({ op: 'deleteEverything' }, value)
  assert.equal(reply.ok, false)
  assert.equal(reply.code, 'bad-op')
  assert.equal(calls.length, 0)
  // The closed set is the contract: growing it is a deliberate edit, not a drift.
  assert.deepEqual([...REMOTE_OPS], ['listHosts', 'browse', 'create', 'bindings', 'read', 'write', 'search', 'gitStatus', 'gitDiff', 'terminalOpen', 'terminalPoll', 'terminalInput', 'terminalClose'])
})

test('search: the session names the tree, and an absent face is a capability wall', async () => {
  const seen = []
  const value = {
    hosts: () => [],
    browse: async () => ({ ok: true, entries: [] }),
    search: async (input) => {
      seen.push(input)
      return { ok: true, hits: [], truncated: false }
    },
  }
  const reply = await handleRemoteApi({ op: 'search', sessionId: 's1', path: '/data/proj', query: 'needle', limit: 5 }, value)
  assert.equal(reply.ok, true)
  assert.deepEqual(seen[0], { sessionId: 's1', path: '/data/proj', query: 'needle', limit: 5 })
  const missing = await handleRemoteApi(
    { op: 'search', sessionId: 's1', path: '/d', query: 'x' },
    { hosts: () => [], browse: async () => ({ ok: true, entries: [] }) },
  )
  assert.equal(missing.code, 'capability')
  const noQuery = await handleRemoteApi({ op: 'search', sessionId: 's1', path: '/d' }, value)
  assert.equal(noQuery.code, 'bad-request')
  const noSession = await handleRemoteApi({ op: 'search', path: '/d', query: 'x' }, value)
  assert.equal(noSession.code, 'bad-request')
  assert.equal(seen.length, 1)
})

test('a body that is not an object is refused, and so is a missing op', async () => {
  const { calls, value } = deps()
  for (const body of [null, [], 'listHosts', 42]) {
    const reply = await handleRemoteApi(body, value)
    assert.equal(reply.ok, false)
    assert.equal(reply.code, 'bad-request')
  }
  const noOp = await handleRemoteApi({}, value)
  assert.equal(noOp.code, 'bad-op')
  assert.equal(calls.length, 0)
})

test('listHosts answers the host list in the order the host service gave it', async () => {
  const { value } = deps({ hosts: ['b', 'a'] })
  const reply = await handleRemoteApi({ op: 'listHosts' }, value)
  assert.equal(reply.ok, true)
  assert.deepEqual(reply.value, ['b', 'a'])
})

test('browse carries the request through and returns the listing as the value', async () => {
  const { calls, value } = deps()
  const reply = await handleRemoteApi({ op: 'browse', host: 'build-1', path: '/srv/proj' }, value)
  assert.equal(reply.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].host, 'build-1')
  assert.equal(calls[0].path, '/srv/proj')
  assert.equal(reply.value.ok, true)
})

test('browse without a host is refused before the adapter is asked', async () => {
  const { calls, value } = deps()
  for (const body of [{ op: 'browse' }, { op: 'browse', host: '  ' }, { op: 'browse', host: 7 }]) {
    const reply = await handleRemoteApi(body, value)
    assert.equal(reply.ok, false)
    assert.equal(reply.code, 'bad-request')
  }
  assert.equal(calls.length, 0)
})

test('a browse failure keeps its own code instead of collapsing into one error', async () => {
  const { calls, value } = deps({
    listing: request => ({ ok: false, host: request.host, code: 'unknown-host', message: 'no such host' }),
  })
  const reply = await handleRemoteApi({ op: 'browse', host: 'gone' }, value)
  assert.equal(reply.ok, false)
  assert.equal(reply.code, 'unknown-host')
  assert.equal(reply.message, 'no such host')
  assert.equal(calls.length, 1)
})

test('a cancelled caller is answered once and never retried', async () => {
  const controller = new AbortController()
  const seen = []
  const value = {
    hosts: () => [],
    browse: async request => {
      seen.push(request.signal?.aborted)
      controller.abort()
      return { ok: false, host: request.host, code: 'cancelled', message: 'caller cancelled' }
    },
  }
  const reply = await handleRemoteApi({ op: 'browse', host: 'h', signal: controller.signal }, value)
  assert.equal(reply.ok, false)
  assert.equal(reply.code, 'cancelled')
  assert.equal(seen.length, 1, 'a cancelled call is not retried')
})
test('bindings: the panel asks for ONE session and the Host is told which', async () => {
  const asked = []
  const deps = {
    hosts: () => [],
    browse: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'no adapter' }),
    bindings: async (sessionId) => { asked.push(sessionId); return { sessions: [] } },
  }
  const reply = await handleRemoteApi({ op: 'bindings', sessionId: 's7' }, deps)
  assert.equal(reply.ok, true)
  assert.deepEqual(asked, ['s7'])
})

test('bindings: an absent table is a rendered capability line, never an empty one', async () => {
  const reply = await handleRemoteApi({ op: 'bindings' }, { hosts: () => [], browse: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'no adapter' }) })
  assert.equal(reply.ok, false)
  assert.equal(reply.ok === false ? reply.code : '', 'capability')
})

test('bindings: a non-string sessionId is refused before any dependency is asked', async () => {
  let asked = 0
  const reply = await handleRemoteApi({ op: 'bindings', sessionId: 7 }, {
    hosts: () => [],
    browse: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'no adapter' }),
    bindings: async () => { asked += 1; return {} },
  })
  assert.equal(reply.ok, false)
  assert.equal(asked, 0)
})

test('read names the session, never a root, and answers the files facts', async () => {
  const seen = []
  const reply = await handleRemoteApi({ op: 'read', sessionId: 's1', path: '/r/a.txt', root: '/elsewhere' }, {
    hosts: () => [],
    browse: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'no adapter' }),
    read: async (input) => { seen.push(input); return { ok: true, text: 'hello', version: 'v1' } },
  })
  assert.equal(reply.ok, true)
  assert.equal(reply.value.text, 'hello')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].sessionId, 's1')
  assert.equal(seen[0].path, '/r/a.txt')
  // A root the page sends is not forwarded: the host resolves the claim itself.
  assert.equal(seen[0].root, undefined)
})

test('read and write need the session; a missing capability is a code, not a throw', async () => {
  const noSession = await handleRemoteApi({ op: 'read', path: '/r/a.txt' }, {
    hosts: () => [],
    browse: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'no adapter' }),
  })
  assert.equal(noSession.code, 'bad-request')
  const noCap = await handleRemoteApi({ op: 'read', sessionId: 's1', path: '/r/a.txt' }, {
    hosts: () => [],
    browse: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'no adapter' }),
  })
  assert.equal(noCap.code, 'capability')
  const noVersion = await handleRemoteApi({ op: 'write', sessionId: 's1', path: '/r/a.txt', text: 'x' }, {
    hosts: () => [],
    browse: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'no adapter' }),
    write: async () => ({ ok: true, version: 'v2' }),
  })
  assert.equal(noVersion.code, 'bad-request')
})

test('a conflict refusal carries the other side, so the page can show both texts', async () => {
  const writes = []
  const reply = await handleRemoteApi(
    { op: 'write', sessionId: 's1', path: '/r/a.txt', text: 'mine', version: 'v1' },
    {
      hosts: () => [],
      browse: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'no adapter' }),
      write: async (input) => { writes.push(input); return { ok: false, host: 'h', code: 'conflict', message: 'changed' } },
      read: async () => ({ ok: true, text: 'theirs', version: 'v2' }),
    },
  )
  assert.equal(reply.ok, false)
  assert.equal(reply.code, 'conflict')
  assert.deepEqual(reply.detail, { text: 'theirs', version: 'v2' })
  assert.equal(writes[0].version, 'v1')
  assert.equal(writes[0].text, 'mine')
})

test('a conflict whose re-read also fails keeps its refusal and never overwrites', async () => {
  const reply = await handleRemoteApi(
    { op: 'write', sessionId: 's1', path: '/r/a.txt', text: 'mine', version: 'v1' },
    {
      hosts: () => [],
      browse: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'no adapter' }),
      write: async () => ({ ok: false, host: 'h', code: 'conflict', message: 'changed' }),
      read: async () => ({ ok: false, host: 'h', code: 'unavailable', message: 'gone' }),
    },
  )
  assert.equal(reply.code, 'conflict')
  assert.equal(reply.detail, undefined)
})

test('git reads: the session names the repo, and an absent face is a capability wall', async () => {
  const seen = []
  const value = {
    hosts: () => [],
    browse: async () => ({ ok: true, entries: [] }),
    gitStatus: async (input) => { seen.push(input); return { ok: true, host: 'h', entries: [], truncated: false } },
    gitDiff: async (input) => { seen.push(input); return { ok: true, host: 'h', text: 'diff', truncated: true } },
  }
  const status = await handleRemoteApi({ op: 'gitStatus', sessionId: 's1', repoPath: '/data/proj' }, value)
  assert.equal(status.ok, true)
  assert.deepEqual(seen[0], { sessionId: 's1', repoPath: '/data/proj' })
  // The page never sends a root: the Host resolves the claim itself.
  assert.equal(seen[0].root, undefined)
  const diff = await handleRemoteApi({ op: 'gitDiff', sessionId: 's1', repoPath: '/data/proj' }, value)
  assert.equal(diff.ok, true)
  assert.equal(diff.value.truncated, true)
  const noRepo = await handleRemoteApi({ op: 'gitStatus', sessionId: 's1' }, value)
  assert.equal(noRepo.code, 'bad-request')
  const noSession = await handleRemoteApi({ op: 'gitDiff', repoPath: '/data/proj' }, value)
  assert.equal(noSession.code, 'bad-request')
  const missing = await handleRemoteApi(
    { op: 'gitStatus', sessionId: 's1', repoPath: '/x' },
    { hosts: () => [], browse: async () => ({ ok: true, entries: [] }) },
  )
  assert.equal(missing.code, 'capability')
  assert.equal(seen.length, 2)
})
