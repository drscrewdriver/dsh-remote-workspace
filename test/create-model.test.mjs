// create-model.test.mjs -- the commit that creates a workspace decides as values.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  COMMIT_IDLE,
  WorkspaceCommits,
  placeholderPathOf,
  workspaceKey,
} from '../src/client/create-model.ts'

test('workspaceKey: one key per host+root, or null when the input cannot name one', () => {
  assert.equal(workspaceKey('srv', '/srv/proj'), 'srv|/srv/proj')
  assert.equal(workspaceKey('srv', '/srv/proj/'), 'srv|/srv/proj')
  assert.equal(workspaceKey('srv', 'C:\\data\\proj'), workspaceKey('srv', 'C:/data/proj'))
  assert.equal(workspaceKey('srv', 'C:/Data/Proj'), workspaceKey('srv', 'c:/data/proj'))
  assert.equal(workspaceKey('srv', '/srv/proj'), 'srv|/srv/proj')
  assert.notEqual(workspaceKey('srv', '/srv/proj'), workspaceKey('srv2', '/srv/proj'))
  assert.notEqual(workspaceKey('srv', '/srv/proj'), workspaceKey('srv', '/srv/proj2'))
  assert.equal(workspaceKey('', '/srv/proj'), null)
  assert.equal(workspaceKey('srv', ''), null)
  assert.equal(workspaceKey('srv', 'relative/path'), null)
})

test('a double click sends one create, not two', () => {
  const commits = new WorkspaceCommits()
  const first = commits.begin('srv', '/srv/proj')
  assert.equal(first?.view.phase, 'sending')
  assert.equal(commits.begin('srv', '/srv/proj'), null)
  assert.equal(commits.view().phase, 'sending')
})

test('one create at a time: a different pair waits for the one in flight', () => {
  const commits = new WorkspaceCommits()
  assert.notEqual(commits.begin('srv', '/srv/proj'), null)
  assert.equal(commits.begin('srv2', '/srv/other'), null)
})

test('a failure keeps host and root, and retrying needs no cooldown', () => {
  const commits = new WorkspaceCommits()
  const started = commits.begin('srv', '/srv/proj')
  assert.ok(started)
  const failed = commits.settle(started.key, { ok: false, message: 'root is not a directory' })
  assert.equal(failed.view.phase, 'failed')
  assert.equal(failed.view.host, 'srv')
  assert.equal(failed.view.root, '/srv/proj')
  assert.equal(failed.view.message, 'root is not a directory')
  assert.equal(failed.refresh, false)
  const retry = commits.begin('srv', '/srv/proj')
  assert.equal(retry?.view.phase, 'sending')
})

test('a success is reported once, and the same host+root never creates again', () => {
  const commits = new WorkspaceCommits()
  const started = commits.begin('srv', '/srv/proj')
  const done = commits.settle(started.key, { ok: true, id: 'w1' })
  assert.equal(done.view.phase, 'created')
  assert.equal(done.refresh, true)
  assert.equal(done.view.host, 'srv')
  assert.equal(commits.begin('srv', '/srv/proj'), null)
  assert.equal(commits.begin('srv', '/srv/proj/'), null)
  assert.notEqual(commits.begin('srv', '/srv/other'), null)
})

test('a late reply for a key that is no longer in flight changes nothing', () => {
  const commits = new WorkspaceCommits()
  const started = commits.begin('srv', '/srv/proj')
  commits.settle(started.key, { ok: false, message: 'nope' })
  const other = commits.begin('srv', '/srv/proj')
  const late = commits.settle(started.key, { ok: true, id: 'w0' })
  assert.equal(late.applied, false)
  assert.equal(commits.view().phase, 'sending')
  assert.ok(other)
})

test('closing the page forgets an in-flight create, so reopening is not stuck', () => {
  const commits = new WorkspaceCommits()
  commits.begin('srv', '/srv/proj')
  commits.reset()
  assert.deepEqual(commits.view(), COMMIT_IDLE)
  assert.notEqual(commits.begin('srv', '/srv/proj'), null)
})

test('the component wires the commit model: button, phase attribute, one onPicked', () => {
  const source = readFileSync(new URL('../src/client/directory-flow.tsx', import.meta.url), 'utf8')
  assert.match(source, /WorkspaceCommits/)
  assert.match(source, /data-commit-phase/)
  assert.match(source, /create\?:\s*\(input/)
  assert.match(source, /props\.onPicked\(/)
})

test('the owner adopts the local placeholder path, never the remote root', () => {
  // 0.2.3 on a Windows Host: the flow handed `workspace.create` the POSIX remote root,
  // which the Host refused with workspace/invalid-path: "not fully qualified".
  assert.equal(placeholderPathOf({ id: 'ws-1', placeholder: 'C:/dsh/remote-workspaces/ws-1/root' }), 'C:/dsh/remote-workspaces/ws-1/root')
  assert.equal(placeholderPathOf({ id: 'ws-1', root: '/data/proj' }), null)
  assert.equal(placeholderPathOf({ placeholder: '' }), null)
  assert.equal(placeholderPathOf(null), null)
  const source = readFileSync(new URL('../src/client/directory-flow.tsx', import.meta.url), 'utf8')
  assert.match(source, /placeholderPathOf\(raw\)/)
  assert.match(source, /props\.onPicked\(adopted\)/)
  assert.doesNotMatch(source, /onPicked\(settled\.view\.root\)/)
})
