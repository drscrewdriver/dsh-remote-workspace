// path-policy.test.mjs -- resolving a remote path under its workspace root, exactly once.
//
// Phase 3 rules: the root is realpathed ONCE; containment is by component, never by
// prefix; '..' folds inside the root and climbing above it is outside-root; Windows
// folds separators and case; and a link is never followed (lstat is the default view).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_LINK_POLICY,
  createRootPolicy,
  descend,
  foldPath,
  isSafeRemoteName,
  isUnderRoot,
  kindOfLstat,
  resolveUnderRoot,
} from '../src/path-policy.ts'

const UNC = String.raw`\\srv\share\ws`
const WIN = String.raw`C:\data\proj\A\..\B`
const NUL = String.fromCharCode(0)

function policyWith(realpath, root = '/data/proj', win32 = false) {
  let calls = 0
  const policy = createRootPolicy(root, {
    realpath: (p) => {
      calls += 1
      return realpath(p)
    },
    win32,
  })
  return { policy, calls: () => calls }
}

const expected = (verdict, path) => {
  assert.equal(verdict.ok, true, verdict.message)
  assert.equal(verdict.path, path)
}

test('the root is resolved once, and every later question is a string compare', () => {
  const { policy, calls } = policyWith(() => '/real/proj')
  assert.equal(policy.root, '/data/proj')
  assert.equal(policy.realRoot, '/real/proj')
  for (const candidate of ['/data/proj/a', '/data/proj/b', '/data/proj/c', '/data/proj/d']) {
    assert.equal(foldPath(candidate).ok, true)
    assert.equal(isUnderRoot(policy, candidate), true)
  }
  assert.equal(calls(), 1)
})

test('a root that does not resolve yet keeps its own spelling', () => {
  const { policy } = policyWith(() => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  })
  assert.equal(policy.root, '/data/proj')
  assert.equal(policy.realRoot, '/data/proj')
  expected(resolveUnderRoot(policy, '/data/proj/not-created'), '/data/proj/not-created')
})

test('a malformed root is a programming error, not a silent empty policy', () => {
  assert.throws(() => createRootPolicy('relative/root'), TypeError)
  assert.throws(() => createRootPolicy(''), TypeError)
  assert.throws(() => createRootPolicy(42), TypeError)
})

test('containment is by component: /data/proj never contains /data/proj2', () => {
  const { policy } = policyWith((p) => p)
  assert.equal(resolveUnderRoot(policy, '/data/proj2').code, 'outside-root')
  assert.equal(resolveUnderRoot(policy, '/data/proj2/x').code, 'outside-root')
  assert.equal(resolveUnderRoot(policy, '/data/projx').code, 'outside-root')
  expected(resolveUnderRoot(policy, '/data/proj'), '/data/proj')
  expected(resolveUnderRoot(policy, '/data/proj/x'), '/data/proj/x')
})

test('the root itself is inside itself, with or without a trailing separator', () => {
  const { policy } = policyWith((p) => p, '/data/proj/')
  assert.equal(policy.root, '/data/proj')
  expected(resolveUnderRoot(policy, '/data/proj/'), '/data/proj')
  expected(resolveUnderRoot(policy, '/data/proj/a/'), '/data/proj/a')
})

test('.. folds inside the root, and climbing above it is refused', () => {
  const { policy } = policyWith((p) => p)
  expected(resolveUnderRoot(policy, '/data/proj/a/../b'), '/data/proj/b')
  expected(resolveUnderRoot(policy, '/data/proj/a/./b'), '/data/proj/a/b')
  assert.equal(resolveUnderRoot(policy, '/data/proj/../etc').code, 'outside-root')
  assert.equal(resolveUnderRoot(policy, '/data/proj/a/../../etc').code, 'outside-root')
  assert.equal(resolveUnderRoot(policy, '/../x').code, 'outside-root')
})

test('folding a path alone does not need a root and keeps the prefix', () => {
  expected(foldPath('/data/proj/a/../b'), '/data/proj/b')
  expected(foldPath('//srv/share/ws/a/../b'), '//srv/share/ws/b')
  assert.equal(foldPath('/..').code, 'outside-root')
})

test('a candidate that is not a path is refused, not repaired', () => {
  const { policy } = policyWith((p) => p)
  assert.equal(resolveUnderRoot(policy, 'data/x').code, 'refused')
  assert.equal(resolveUnderRoot(policy, '').code, 'refused')
  assert.equal(resolveUnderRoot(policy, '   ').code, 'refused')
  assert.equal(resolveUnderRoot(policy, 42).code, 'refused')
  assert.equal(resolveUnderRoot(policy, '/data/proj/a' + NUL + 'b').code, 'refused')
})

test('Windows: separators are interchangeable and the drive letter is upper-cased', () => {
  const { policy } = policyWith((p) => p, String.raw`c:\Data\Proj`, true)
  assert.equal(policy.root, 'C:/Data/Proj')
  expected(resolveUnderRoot(policy, WIN), 'C:/data/proj/B')
  expected(resolveUnderRoot(policy, 'C:/data/proj/x'), 'C:/data/proj/x')
})

test('Windows: containment compares case-insensitively, and the path keeps its own case', () => {
  const { policy } = policyWith((p) => p, String.raw`c:\Data\Proj`, true)
  assert.equal(isUnderRoot(policy, 'C:/data/PROJ/X'), true)
  expected(resolveUnderRoot(policy, 'C:/data/PROJ/X'), 'C:/data/PROJ/X')
  assert.equal(resolveUnderRoot(policy, 'D:/data/proj/x').code, 'outside-root')
})

test('the same strings on a POSIX host are NOT the same path', () => {
  const { policy } = policyWith((p) => p, String.raw`c:\Data\Proj`, false)
  assert.equal(isUnderRoot(policy, 'C:/data/PROJ/X'), false)
  assert.equal(resolveUnderRoot(policy, 'C:/data/PROJ/X').code, 'outside-root')
})

test('UNC roots keep their server and share, and their boundary', () => {
  const { policy } = policyWith((p) => p, UNC, true)
  assert.equal(policy.root, '//srv/share/ws')
  expected(resolveUnderRoot(policy, '//srv/share/ws/a'), '//srv/share/ws/a')
  assert.equal(resolveUnderRoot(policy, '//srv/share/ws2/a').code, 'outside-root')
  assert.equal(resolveUnderRoot(policy, '//srv/share').code, 'outside-root')
})

test('an entry name is one component, never a path', () => {
  assert.equal(isSafeRemoteName('proj2'), true)
  assert.equal(isSafeRemoteName('中文 名'), true)
  assert.equal(isSafeRemoteName('a/b'), false)
  assert.equal(isSafeRemoteName(String.raw`a\b`), false)
  assert.equal(isSafeRemoteName('..'), false)
  assert.equal(isSafeRemoteName('.'), false)
  assert.equal(isSafeRemoteName(''), false)
  assert.equal(isSafeRemoteName('a' + NUL + 'b'), false)
})

test('descend joins one safe name and refuses anything else', () => {
  const { policy } = policyWith((p) => p)
  expected(descend(policy, '/data/proj', 'a'), '/data/proj/a')
  assert.equal(descend(policy, '/data/proj', 'a/b').code, 'refused')
  assert.equal(descend(policy, '/data/proj', '..').code, 'refused')
  assert.equal(descend(policy, '/data/proj2', 'a').code, 'outside-root')
})

test('a link under the root is never followed, and lstat is the default view', () => {
  assert.equal(DEFAULT_LINK_POLICY, 'lstat')
  const link = { isSymbolicLink: () => true, isDirectory: () => true }
  const dir = { isSymbolicLink: () => false, isDirectory: () => true }
  const file = { isSymbolicLink: () => false, isDirectory: () => false }
  assert.equal(kindOfLstat(link), 'link')
  assert.equal(kindOfLstat(dir), 'dir')
  assert.equal(kindOfLstat(file), 'file')
  assert.equal(kindOfLstat(null), 'other')
  const { policy } = policyWith((p) => p)
  expected(descend(policy, '/data/proj', 'a', dir), '/data/proj/a')
  const refused = descend(policy, '/data/proj', 'a', link)
  assert.equal(refused.ok, false)
  assert.equal(refused.code, 'refused')
  assert.match(refused.message ?? '', /link/)
})

test('a root that IS a link still works: both spellings resolve', () => {
  const { policy } = policyWith((p) => (p === '/link/root' ? '/real/root' : p), '/link/root')
  assert.equal(policy.root, '/link/root')
  assert.equal(policy.realRoot, '/real/root')
  expected(resolveUnderRoot(policy, '/link/root/a'), '/link/root/a')
  expected(resolveUnderRoot(policy, '/real/root/a'), '/real/root/a')
  assert.equal(resolveUnderRoot(policy, '/real/root2/a').code, 'outside-root')
  assert.equal(isUnderRoot(policy, '/real/root/deep/x'), true)
})
