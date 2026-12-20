// explorer-model.test.mjs -- the remote page exists only for a bound session, and a save never guesses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Draft, explorerOf } from '../src/client/explorer-model.ts'

const rows = [
  { sessionId: 's1', id: 'w1', host: 'build', root: '/data/proj' },
  { sessionId: 's2', id: 'w2', host: 'edge', root: '/srv/www' },
]

test('only a bound session claims an explorer: a local session gets nothing at all', () => {
  assert.deepEqual(explorerOf('s1', rows), { id: 'w1', host: 'build', root: '/data/proj' })
  assert.equal(explorerOf('local-session', rows), null)
  assert.equal(explorerOf('', rows), null)
  assert.equal(explorerOf(undefined, rows), null)
  assert.equal(explorerOf(7, rows), null)
  assert.equal(explorerOf('s1', undefined), null)
  assert.equal(explorerOf('s1', [{ sessionId: 's1', id: 'w1', host: '', root: '/x' }]), null)
})

test('a clean draft is not written at all', () => {
  const draft = new Draft({ text: 'a\nb', version: 'v1' })
  assert.equal(draft.phase, 'clean')
  assert.equal(draft.dirty, false)
  assert.deepEqual(draft.decideSave(), { action: 'none' })
})

test('an edit saves under the version that was READ', () => {
  const draft = new Draft({ text: 'a\nb', version: 'v1' })
  draft.edit('a\nB')
  assert.equal(draft.phase, 'dirty')
  const decision = draft.decideSave()
  assert.equal(decision.action, 'write')
  assert.equal(decision.action === 'write' && decision.version, 'v1')
  assert.equal(decision.action === 'write' && decision.text, 'a\nB')
  assert.equal(draft.phase, 'saving')
  assert.deepEqual(draft.decideSave(), { action: 'blocked', why: 'saving' })
})

test('a save that lands moves the baseline and leaves the draft clean', () => {
  const draft = new Draft({ text: 'a', version: 'v1' })
  draft.edit('b')
  const save = draft.decideSave()
  assert.equal(draft.settle(save.action === 'write' ? save.token : -1, { ok: true, text: 'b', version: 'v2' }), true)
  assert.equal(draft.phase, 'clean')
  assert.equal(draft.dirty, false)
  assert.equal(draft.version, 'v2')
})

test('a conflict keeps the draft and refuses to save again without an explicit overwrite', () => {
  const draft = new Draft({ text: 'mine', version: 'v1' })
  draft.edit('my edit')
  const save = draft.decideSave()
  assert.equal(draft.settle(save.action === 'write' ? save.token : -1, { ok: false, code: 'conflict', text: 'theirs', version: 'v9', message: 'changed on the host' }), true)
  assert.equal(draft.phase, 'conflict')
  assert.equal(draft.text, 'my edit')
  assert.equal(draft.remoteText, 'theirs')
  assert.deepEqual(draft.decideSave(), { action: 'blocked', why: 'conflict' })
  const over = draft.overwrite()
  assert.equal(over.action, 'write')
  assert.equal(over.action === 'write' && over.version, 'v9')
  assert.equal(over.action === 'write' && over.text, 'my edit')
})

test('a conflict without a fresh version is never overwritten blind', () => {
  const draft = new Draft({ text: 'mine', version: 'v1' })
  draft.edit('my edit')
  const save = draft.decideSave()
  draft.settle(save.action === 'write' ? save.token : -1, { ok: false, code: 'conflict' })
  assert.equal(draft.phase, 'conflict')
  assert.deepEqual(draft.overwrite(), { action: 'blocked', why: 'no-version' })
  assert.equal(draft.phase, 'conflict')
})

test('a failed save keeps the draft, and the retry is not painted as the old failure', () => {
  const draft = new Draft({ text: 'a', version: 'v1' })
  draft.edit('b')
  const first = draft.decideSave()
  const firstToken = first.action === 'write' ? first.token : -1
  draft.settle(firstToken, { ok: false, code: 'unavailable', message: 'host is offline' })
  assert.equal(draft.phase, 'dirty')
  assert.equal(draft.text, 'b')
  assert.equal(draft.message, 'host is offline')
  const retry = draft.decideSave()
  assert.equal(retry.action, 'write')
  assert.equal(draft.message, null)
  assert.equal(draft.settle(firstToken, { ok: true, text: 'b', version: 'v2' }), false)
  assert.equal(draft.phase, 'saving')
  assert.equal(draft.settle(retry.action === 'write' ? retry.token : -1, { ok: true, text: 'b', version: 'v2' }), true)
  assert.equal(draft.phase, 'clean')
})

test('typing the original text back is clean again', () => {
  const draft = new Draft({ text: 'same', version: 'v1' })
  draft.edit('other')
  assert.equal(draft.dirty, true)
  draft.edit('same')
  assert.equal(draft.dirty, false)
  assert.equal(draft.phase, 'clean')
  assert.deepEqual(draft.decideSave(), { action: 'none' })
})

test('a reload adopts the host text and drops the draft, unless it is stale', () => {
  const draft = new Draft({ text: 'a', version: 'v1' })
  draft.edit('mine')
  const stale = draft.nextRead()
  draft.nextRead()
  assert.equal(draft.reload(stale, { ok: true, text: 'theirs', version: 'v9' }), false)
  assert.equal(draft.text, 'mine')
  const fresh = draft.nextRead()
  assert.equal(draft.reload(fresh, { ok: true, text: 'theirs', version: 'v9' }), true)
  assert.equal(draft.text, 'theirs')
  assert.equal(draft.dirty, false)
  assert.equal(draft.phase, 'clean')
})
