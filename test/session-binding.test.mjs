// session-binding.test.mjs -- which binding a session's cwd belongs to, and whether
// selecting it again would be a no-op.
//
// Phase 4 rules: a cwd belongs to a binding only when it sits UNDER that binding's
// placeholder, compared by path components (never by string prefix), with the Host's
// separators and case folded; a cwd with no binding is left alone (it runs locally);
// and a session already holding the same selection is skipped, not re-selected.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createSessionBindingIndex,
  decideBind,
  normalizeRemoteCwd,
  selectionWorkspaceId,
} from '../src/session-binding.ts'

const HOME = '/home/u/.dsh'
const PLACEHOLDER = `${HOME}/remote-workspaces/alpha/root`
const binding = (id, placeholder) => ({
  id,
  host: `host-${id}`,
  root: `/srv/${id}`,
  title: id,
  placeholder,
  createdAt: '2026-01-01T00:00:00.000Z',
})

test('normalizeRemoteCwd folds separators and trailing slashes, and refuses non-paths', () => {
  assert.equal(normalizeRemoteCwd('/a/b/'), '/a/b')
  assert.equal(normalizeRemoteCwd('/a//b///c'), '/a/b/c')
  assert.equal(normalizeRemoteCwd('C:\\data\\proj'), 'C:/data/proj')
  assert.equal(normalizeRemoteCwd('  /a/b  '), '/a/b')
  assert.equal(normalizeRemoteCwd(''), null)
  assert.equal(normalizeRemoteCwd(undefined), null)
  assert.equal(normalizeRemoteCwd(42), null)
  assert.equal(normalizeRemoteCwd(String.fromCharCode(0)), null)
})

test('a cwd matches exactly its binding, and a sibling with a shared prefix does not', () => {
  const index = createSessionBindingIndex([binding('alpha', PLACEHOLDER)])
  assert.equal(index.match(PLACEHOLDER)?.id, 'alpha')
  assert.equal(index.match(`${PLACEHOLDER}/src/deep`).id, 'alpha')
  assert.equal(index.match(`${PLACEHOLDER}/`).id, 'alpha')
  assert.equal(index.match('/home/u/.dsh/remote-workspaces/alpha/root2/deep'), null)
  assert.equal(index.match('/home/u/.dsh/remote-workspaces/alpha/rootx'), null)
  assert.equal(index.match('/home/u/.dsh/remote-workspaces/beta/root'), null)
  assert.equal(index.match('/tmp/elsewhere'), null)
})

test('component comparison survives mixed separators and trailing slashes', () => {
  const index = createSessionBindingIndex([binding('alpha', PLACEHOLDER)])
  assert.equal(index.match('/home/u/.dsh/remote-workspaces/alpha/root//src/').id, 'alpha')
  assert.equal(index.match('/home/u/.dsh/remote-workspaces/alpha/root/src').id, 'alpha')
  assert.equal(index.match('\\home\\u\\.dsh\\remote-workspaces\\alpha\\root\\src')?.id, 'alpha')
})

test('case folding follows the platform: Windows folds, POSIX does not', () => {
  const win = createSessionBindingIndex([binding('alpha', 'C:/Users/u/.dsh/remote-workspaces/alpha/root')], { win32: true })
  assert.equal(win.match('c:/USERS/u/.dsh/remote-workspaces/ALPHA/root/src')?.id, 'alpha')
  const posix = createSessionBindingIndex([binding('alpha', PLACEHOLDER)], { win32: false })
  assert.equal(posix.match('/Home/u/.dsh/remote-workspaces/alpha/root'), null)
})

test('the realpath hook is applied once per question, on the cwd only', () => {
  let calls = 0
  const index = createSessionBindingIndex([binding('alpha', PLACEHOLDER)], {
    realpath: (p) => { calls += 1; return p },
  })
  assert.equal(index.match(`${PLACEHOLDER}/a`).id, 'alpha')
  assert.equal(calls, 1)
  assert.equal(index.match(`${PLACEHOLDER}/b`).id, 'alpha')
  assert.equal(calls, 2)
})

test('the deepest binding wins when placeholders nest', () => {
  const outer = binding('outer', '/srv/ws')
  const inner = binding('inner', '/srv/ws/nested/root')
  const index = createSessionBindingIndex([outer, inner])
  assert.equal(index.match('/srv/ws/nested/root/a').id, 'inner')
  assert.equal(index.match('/srv/ws/other').id, 'outer')
  assert.equal(index.size, 2)
})

test('the index is a snapshot: later array mutations do not leak in', () => {
  const rows = [binding('alpha', PLACEHOLDER)]
  const index = createSessionBindingIndex(rows)
  rows.push(binding('beta', `${HOME}/remote-workspaces/beta/root`))
  assert.equal(index.match(`${HOME}/remote-workspaces/beta/root`), null)
  assert.equal(index.size, 1)
})

test('selectionWorkspaceId reads the id a selection carries, or null', () => {
  assert.equal(selectionWorkspaceId('alpha'), 'alpha')
  assert.equal(selectionWorkspaceId({ workspaceId: 'alpha' }), 'alpha')
  assert.equal(selectionWorkspaceId({ id: 'alpha' }), 'alpha')
  assert.equal(selectionWorkspaceId({ workspaceId: ' alpha ' }), 'alpha')
  assert.equal(selectionWorkspaceId({}), null)
  assert.equal(selectionWorkspaceId(null), null)
  assert.equal(selectionWorkspaceId(7), null)
})

test('decideBind: no binding is pass-through, same selection is a skip, else bind', () => {
  const alpha = binding('alpha', PLACEHOLDER)
  assert.deepEqual(
    pick(decideBind({ binding: alpha, selection: { workspaceId: 'alpha' } })),
    { action: 'skip', bindingId: 'alpha' },
  )
  assert.deepEqual(
    pick(decideBind({ binding: alpha, selection: { workspaceId: 'beta' } })),
    { action: 'bind', bindingId: 'alpha' },
  )
  assert.deepEqual(pick(decideBind({ binding: alpha, selection: undefined })), { action: 'bind', bindingId: 'alpha' })
  assert.deepEqual(pick(decideBind({ binding: null, selection: { workspaceId: 'alpha' } })), { action: 'none', bindingId: null })
  assert.deepEqual(pick(decideBind({})), { action: 'none', bindingId: null })
  assert.equal(decideBind({ binding: null }).reason.length > 0, true)
})

function pick(decision) {
  return { action: decision.action, bindingId: decision.bindingId }
}
