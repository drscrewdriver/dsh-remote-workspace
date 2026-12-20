// link-model.test.mjs -- a file link opens remotely only where a binding says so.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canOpenTarget, parseFileTarget, resolveRemoteTarget } from '../src/client/link-model.ts'

const BOUND = new Map([['s1', { id: 'w1', host: 'build', root: '/data/proj' }]])

test('parses both scopes of the host grammar, and keeps the path verbatim', () => {
  assert.deepEqual(parseFileTarget('dsh-resource://file/session/s1/docs/a%20b.md'), {
    scope: 'session', sessionId: 's1', path: 'docs/a b.md',
  })
  assert.deepEqual(parseFileTarget('dsh-resource://file/absolute/C:/x/y.txt'), {
    scope: 'absolute', path: 'C:/x/y.txt',
  })
  assert.equal(parseFileTarget('dsh-resource://file/session/s1'), undefined)
  assert.equal(parseFileTarget('dsh-resource://text/absolute/a.txt'), undefined)
  assert.equal(parseFileTarget('file:///data/proj/a.txt'), undefined)
})

test('a line rides on the suffix, and only a positive integer counts', () => {
  assert.equal(parseFileTarget('dsh-resource://file/session/s1/a.md#L12').line, 12)
  assert.equal(parseFileTarget('dsh-resource://file/session/s1/a.md#12').line, 12)
  assert.equal(parseFileTarget('dsh-resource://file/session/s1/a.md?line=7').line, 7)
  assert.equal(parseFileTarget('dsh-resource://file/session/s1/a.md#L0').line, undefined)
  assert.equal(parseFileTarget('dsh-resource://file/session/s1/a.md#Lx').line, undefined)
  assert.equal(parseFileTarget('dsh-resource://file/session/s1/a.md?line=-3').line, undefined)
})

test('an encoded name survives: nothing is decoded twice or lost', () => {
  const target = parseFileTarget('dsh-resource://file/session/s1/a%23b%3Fc.md')
  assert.equal(target.path, 'a#b?c.md')
  assert.equal(parseFileTarget('dsh-resource://file/session/s1/a%2.md'), undefined)
})

test('canOpen: only a Session in the binding table is claimed', () => {
  assert.equal(canOpenTarget(parseFileTarget('dsh-resource://file/session/s1/a.md'), BOUND), true)
  assert.equal(canOpenTarget(parseFileTarget('dsh-resource://file/session/s2/a.md'), BOUND), false)
  assert.equal(canOpenTarget(parseFileTarget('dsh-resource://file/absolute/data/proj/a.md'), BOUND), false)
  assert.equal(canOpenTarget(undefined, BOUND), false)
})

test('resolve: a relative path lands under the bound root', () => {
  const r = resolveRemoteTarget(parseFileTarget('dsh-resource://file/session/s1/docs/a.md#L3'), BOUND)
  assert.deepEqual(r, { id: 'w1', host: 'build', root: '/data/proj', path: '/data/proj/docs/a.md', line: 3 })
})

test('resolve: an absolute path must stay inside the root, by component', () => {
  assert.equal(resolveRemoteTarget(parseFileTarget('dsh-resource://file/session/s1//data/proj/a.md'), BOUND).path,
    '/data/proj/a.md')
  assert.equal(resolveRemoteTarget(parseFileTarget('dsh-resource://file/session/s1//etc/passwd'), BOUND), undefined)
  assert.equal(resolveRemoteTarget(parseFileTarget('dsh-resource://file/session/s1//data/proj2/a.md'), BOUND), undefined)
  assert.equal(resolveRemoteTarget(parseFileTarget('dsh-resource://file/session/s9/a.md'), BOUND), undefined)
})

test('resolve: a climbing path is folded before the containment question', () => {
  assert.equal(resolveRemoteTarget(parseFileTarget('dsh-resource://file/session/s1/docs/../a.md'), BOUND).path,
    '/data/proj/a.md')
  assert.equal(resolveRemoteTarget(parseFileTarget('dsh-resource://file/session/s1//../../etc/passwd'), BOUND), undefined)
})

test('a root given with a trailing slash is the same root', () => {
  const slash = new Map([['s1', { id: 'w1', host: 'build', root: '/data/proj/' }]])
  assert.equal(resolveRemoteTarget(parseFileTarget('dsh-resource://file/session/s1/a.md'), slash).path,
    '/data/proj/a.md')
})

test('the page never opens a link through a binding that is gone', () => {
  const link = parseFileTarget('dsh-resource://file/session/s1/a.md')
  assert.equal(resolveRemoteTarget(link, new Map()), undefined)
  assert.equal(canOpenTarget(link, new Map()), false)
})
