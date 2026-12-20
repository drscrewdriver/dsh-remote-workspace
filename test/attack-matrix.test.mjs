// attack-matrix.test.mjs -- the path/file attack classes, each pinned to a code.
//
// Phase 6 rule: containment is by COMPONENT (not string prefix), `..` folds but never
// climbs above the root, a link under the root is never followed, a host-supplied name
// is one component or it is dropped, and a control character is refused. Every case
// below fails loudly if the rule is reverted to a looser one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRootPolicy, resolveUnderRoot, descend, isSafeRemoteName, DEFAULT_LINK_POLICY } from '../src/path-policy.ts'
import { browse, normalizeEntries, isListableName } from '../src/browse.ts'
import { readFile } from '../src/files.ts'

const BS = String.fromCharCode(92)
const NUL = String.fromCharCode(0)
const policy = createRootPolicy('/data/proj', { realpath: () => '/data/proj' })

/** A files adapter whose host hands back a fixed view, and records the calls it saw. */
function filesAdapter(view) {
  const calls = []
  return {
    calls,
    adapter: {
      read: async (path) => {
        calls.push(path)
        return view
      },
    },
  }
}

test('traversal: .. never climbs above the root, and the verdict names the folded path', () => {
  const climb = resolveUnderRoot(policy, '/data/proj/../../etc/passwd')
  assert.equal(climb.ok, false)
  assert.equal(climb.code, 'outside-root')
  const nested = resolveUnderRoot(policy, '/data/proj/sub/../../etc')
  assert.equal(nested.code, 'outside-root')
  // Folding that stays inside is legal: a dot segment is not an attack by itself.
  const inside = resolveUnderRoot(policy, '/data/proj/../proj/./sub')
  assert.equal(inside.ok, true)
  assert.equal(inside.path, '/data/proj/sub')
})

test('traversal: the files face refuses the same path before the adapter is called', async () => {
  const probe = filesAdapter({ text: 'secret', version: 'v1' })
  const result = await readFile(probe.adapter, { host: 'h', root: '/data/proj', path: '/data/proj/../../etc/passwd' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'outside-root')
  // A refused path never reaches the host: the adapter must not have been asked.
  assert.deepEqual(probe.calls, [])
})

test('prefix: containment is by component, so /data/proj2 is outside /data/proj', () => {
  const sibling = resolveUnderRoot(policy, '/data/proj2/x')
  assert.equal(sibling.code, 'outside-root')
  const samePrefix = resolveUnderRoot(policy, '/data/projx')
  assert.equal(samePrefix.code, 'outside-root')
  // The root itself stays addressable: containment includes its own path.
  assert.equal(resolveUnderRoot(policy, '/data/proj').ok, true)
})

test('UNC: mixed separators fold to one spelling, and a sibling share is outside', () => {
  const root = BS + BS + 'srv' + BS + 'share' + BS + 'repo'
  const unc = createRootPolicy(root, { realpath: () => root })
  const mixed = resolveUnderRoot(unc, BS + BS + 'srv/share' + BS + 'repo/x')
  assert.equal(mixed.ok, true)
  assert.equal(mixed.path, '//srv/share/repo/x')
  const sibling = resolveUnderRoot(unc, BS + BS + 'srv' + BS + 'other' + BS + 'x')
  assert.equal(sibling.code, 'outside-root')
  const above = resolveUnderRoot(unc, root + BS + '..' + BS + '..' + BS + 'x')
  assert.equal(above.ok, false)
})

test('unicode and spaces: a legal name round-trips through listing and reading', async () => {
  const rows = [{ name: '中文 名', isDir: false }]
  const entries = normalizeEntries('/data/proj', rows)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].name, '中文 名')
  assert.equal(entries[0].path, '/data/proj/中文 名')
  const probe = filesAdapter({ text: 'ok', version: 'v1' })
  const read = await readFile(probe.adapter, { host: 'h', root: '/data/proj', path: '/data/proj/中文 名' })
  assert.equal(read.ok, true)
  assert.deepEqual(probe.calls, ['/data/proj/中文 名'])
})

test('malicious host names are dropped, not escaped into the path', () => {
  const hostile = ['a/b', 'x' + BS + 'y', '..', '.', '', NUL + 'z', 'ctl' + String.fromCharCode(10)]
  const rows = hostile.map((name) => ({ name, isDir: true })).concat([{ name: 'safe', isDir: true }])
  const entries = normalizeEntries('/data/proj', rows)
  assert.deepEqual(entries.map((entry) => entry.name), ['safe'])
  for (const name of hostile) assert.equal(isListableName(name), false, name)
  // The path-policy copy of the rule agrees, so no caller can drift from the other.
  for (const name of hostile) assert.equal(isSafeRemoteName(name), false, name)
})

test('links: a link under the root is refused, and a listing never presents one as a directory', async () => {
  assert.equal(DEFAULT_LINK_POLICY, 'lstat')
  assert.equal(descend(policy, '/data/proj', 'lnk', { isSymbolicLink: () => true }).code, 'refused')
  const [link] = normalizeEntries('/data/proj', [{ name: 'lnk', isDir: true, isSymlink: true }])
  assert.equal(link.isDir, false)
  assert.equal(link.isSymlink, true)
  const probe = filesAdapter({ text: 'x', version: 'v1', isSymlink: true })
  const read = await readFile(probe.adapter, { host: 'h', root: '/data/proj', path: '/data/proj/lnk' })
  assert.equal(read.code, 'refused')
})

test('the browse face refuses a traversal path instead of listing it', async () => {
  const calls = []
  const lookup = () => ({
    home: () => '/data/proj',
    list: async (path) => {
      calls.push(path)
      return []
    },
  })
  const result = await browse(lookup, { host: 'h', path: '/data/proj/../../etc' })
  // browse folds and then reports: a path above the root is never handed to the host.
  assert.equal(result.ok, false)
  assert.deepEqual(calls, [])
})