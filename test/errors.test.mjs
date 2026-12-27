// errors.test.mjs -- three host walls, three different sentences.
//
// Plan task_33 is a copy task with a correctness core: an unreachable box, a
// unknown known_hosts entry and a vanished directory are three different human
// actions, so they may not share one code and one sentence.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  HOST_SWITCH_AFTER_WORKTREE,
  WORKTREE_UNSUPPORTED_MESSAGE,
  classifyHostFailure,
  refuseWorktree,
  remoteFailure,
} from '../src/errors.ts'

test('WORKTREE_UNSUPPORTED_MESSAGE is the canonical refusal and the legacy alias still points at it', () => {
  assert.equal(typeof WORKTREE_UNSUPPORTED_MESSAGE, 'string')
  assert.equal(HOST_SWITCH_AFTER_WORKTREE, WORKTREE_UNSUPPORTED_MESSAGE)
  assert.equal(remoteFailure('worktree-unsupported').message, WORKTREE_UNSUPPORTED_MESSAGE)
})

const PREFIX = 'remoteWorkspace/'

test('the three host failures are three codes, not one', () => {
  const unreachable = classifyHostFailure({ stage: 'connect', message: 'ssh: connect to host box port 22: Connection timed out' })
  const knownHosts = classifyHostFailure({ stage: 'auth', message: 'Host key verification failed.' })
  const gone = classifyHostFailure({ stage: 'path', message: 'No such file or directory' })
  assert.equal(unreachable.code, PREFIX + 'unavailable')
  assert.equal(knownHosts.code, PREFIX + 'known-hosts-missing')
  assert.equal(gone.code, PREFIX + 'remote-gone')
  assert.equal(new Set([unreachable.code, knownHosts.code, gone.code]).size, 3, 'three causes, three codes')
})

test('each sentence names the action, not just the fact', () => {
  const unreachable = classifyHostFailure({ stage: 'connect', message: 'timed out' })
  const knownHosts = classifyHostFailure({ stage: 'auth', message: 'Host key verification failed.' })
  const gone = classifyHostFailure({ stage: 'path', message: 'No such file or directory' })
  assert.match(unreachable.message, /ssh <host>/, 'the human is told how to confirm the host')
  assert.match(knownHosts.message, /ssh-keyscan/, 'the human is told how to add the key')
  assert.match(gone.message, /recreate it on the host/, 'the human is told what restores the directory')
})

test('no classified failure is retryable: a wall is not a busy signal', () => {
  const inputs = [
    { stage: 'connect', message: 'Connection timed out' },
    { stage: 'auth', message: 'Permission denied (publickey).' },
    { stage: 'path', message: 'No such file or directory' },
    { stage: 'unknown', message: '' },
    { stage: 'path', message: 'Not a directory' },
  ]
  for (const input of inputs) assert.equal(classifyHostFailure(input).retry, false, JSON.stringify(input))
})

test('a rejected key is refused, and the copy says waiting will not help', () => {
  const denied = classifyHostFailure({ stage: 'auth', message: 'Permission denied (publickey,password).' })
  assert.equal(denied.code, PREFIX + 'refused')
  assert.match(denied.message, /ssh-add/)
  assert.match(denied.message, /does not become accepted by waiting/)
})

test('a file where a directory was expected keeps its own code', () => {
  const file = classifyHostFailure({ stage: 'path', message: 'Not a directory' })
  assert.equal(file.code, PREFIX + 'not-a-directory')
  assert.equal(file.code === PREFIX + 'remote-gone', false, 'a file is not a vanished directory')
})

test('an unresolved name is unavailable, never a silent fallback to local', () => {
  const dns = classifyHostFailure({ stage: 'connect', message: 'ssh: Could not resolve hostname box: Name or service not known' })
  assert.equal(dns.code, PREFIX + 'unavailable')
  assert.match(dns.message, /check that it is running/)
})

test('an unexplained failure still carries a sentence and the raw text', () => {
  const odd = classifyHostFailure({ stage: 'unknown', message: 'weird adapter noise' })
  assert.equal(odd.kind, 'refused')
  assert.match(odd.message, /weird adapter noise/)
  assert.match(odd.message, /ssh <host> true/)
  const mute = classifyHostFailure('')
  assert.match(mute.message, /without a reason/)
})

test('known codes carry spec copy without a detail appended', () => {
  const conflict = remoteFailure('conflict')
  const outside = remoteFailure('outside-root')
  assert.equal(conflict.code, PREFIX + 'conflict')
  assert.match(conflict.message, /reload it/)
  assert.match(outside.message, /climb out of it/)
  assert.equal(outside.message.includes(' -- '), false, 'the default copy is already one sentence')
  assert.match(remoteFailure('conflict', 'mtime differs').message, /^mtime differs -- /)
})

test('a worktree is refused before any ssh call, in words that name the alternative', () => {
  assert.equal(refuseWorktree(false), null, 'a plain session is never refused')
  const refusal = refuseWorktree(true)
  assert.notEqual(refusal, null)
  assert.equal(refusal.code, PREFIX + 'worktree-unsupported')
  assert.equal(refusal.retry, false)
  assert.equal(refusal.message, HOST_SWITCH_AFTER_WORKTREE)
  assert.match(refusal.message, /worktree/, 'the word the model needs is present')
  assert.match(refusal.message, /local workspace instead/, 'and so is what to do instead')
})
