// open-model.test.mjs -- opening a remote file is a decision, and the placeholder is never one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OpenSession, isPlaceholderPath, lineFocus, linesOf, openKey, openRemote } from '../src/client/open-model.ts'

const target = { id: 'w1', host: 'build', root: '/data/proj', path: '/data/proj/docs/a.md', line: 3 }

test('openKey names one file per workspace, and the placeholder is refused by shape', () => {
  assert.equal(openKey(target), 'w1|/data/proj/docs/a.md')
  assert.equal(openKey({ ...target, line: 99 }), openKey(target))
  assert.equal(isPlaceholderPath('/home/u/.dsh/remote-workspaces/w1/root/docs/a.md'), true)
  assert.equal(isPlaceholderPath('C:\\Users\\u\\.dsh\\remote-workspaces\\w1\\root'), true)
  assert.equal(isPlaceholderPath('/data/remote-workspaces/docs'), false)
  assert.equal(isPlaceholderPath('/data/remote-workspaces/x/rooted/a.md'), false)
})

test('lines split on any EOL, and one trailing EOL never invents a line', () => {
  assert.deepEqual(linesOf('a\nb\n'), ['a', 'b'])
  assert.deepEqual(linesOf('a\r\nb\r\n'), ['a', 'b'])
  assert.deepEqual(linesOf('a\rb'), ['a', 'b'])
  assert.deepEqual(linesOf(''), [])
  assert.deepEqual(linesOf('\n'), [])
})

test('a line is clamped into the file that answered', () => {
  assert.equal(lineFocus(3, 10), 3)
  assert.equal(lineFocus(999, 10), 10)
  assert.equal(lineFocus(undefined, 10), 1)
  assert.equal(lineFocus(0, 10), 1)
  assert.equal(lineFocus(7, 0), 1)
})

test('a ready open carries the remote text, its version and the focused line', async () => {
  const seen = []
  const state = await openRemote(target, async (request) => {
    seen.push(request)
    return { ok: true, text: 'a\nb\nc\nd\n', version: 'v1', eol: 'lf' }
  })
  assert.equal(state.phase, 'ready')
  assert.deepEqual(seen.map((r) => r.path), ['/data/proj/docs/a.md'])
  assert.equal(seen[0].host, 'build')
  assert.equal(state.focus, 3)
  assert.equal(state.version, 'v1')
  assert.equal(state.code, null)
})

test('a placeholder path never reaches the reader at all', async () => {
  let calls = 0
  const state = await openRemote(
    { ...target, path: '/home/u/.dsh/remote-workspaces/w1/root/docs/a.md' },
    async () => { calls += 1; return { ok: true, text: '', version: 'v' } },
  )
  assert.equal(calls, 0)
  assert.equal(state.phase, 'failed')
  assert.equal(state.code, 'placeholder')
})

test('a host wall keeps its own code, and a cancel is not a failure of the remote', async () => {
  const denied = await openRemote(target, async () => ({ ok: false, code: 'outside-root', message: 'nope' }))
  assert.equal(denied.phase, 'failed')
  assert.equal(denied.code, 'outside-root')
  const aborted = new AbortController()
  aborted.abort()
  const cancelled = await openRemote(target, async () => { throw new Error('should not run') }, { signal: aborted.signal })
  assert.equal(cancelled.phase, 'cancelled')
  assert.equal(cancelled.code, 'cancelled')
  const thrown = await openRemote(target, async () => { const e = new Error('abort'); e.name = 'AbortError'; throw e })
  assert.equal(thrown.phase, 'cancelled')
})

test('a reply that arrives after a newer open is dropped, not painted', () => {
  const session = new OpenSession()
  const first = session.begin(target)
  const second = session.begin({ ...target, path: '/data/proj/docs/b.md' })
  const late = session.settle(first.token, { phase: 'ready', key: first.key, path: '/data/proj/docs/a.md', line: 3, focus: 3, text: 'a', eol: 'lf', version: 'v1', code: null, message: null })
  assert.equal(late.applied, false)
  const fresh = session.settle(second.token, { phase: 'ready', key: second.key, path: '/data/proj/docs/b.md', line: 3, focus: 1, text: 'b', eol: 'lf', version: 'v2', code: null, message: null })
  assert.equal(fresh.applied, true)
})