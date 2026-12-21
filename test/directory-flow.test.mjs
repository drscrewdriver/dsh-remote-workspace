// directory-flow.test.mjs -- the host page decides as values, and the entry occupies the holes.
//
// Phase 3 rules: an opened hole shows a loading page, a reply yields rows (or the empty fact),
// a failure yields a message and no rows, no host is ever preselected, an unknown id selects
// nothing, and both directory-flow cells are registered at the plan's rank from one chain.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  CLOSED,
  FLOW_PRIORITY,
  FLOW_SLOTS,
  chooseHost,
  errorView,
  hostsView,
  isCommitAllowed,
  loadingView,
  normalizeHosts,
  openView,
  registrationPlan,
} from '../src/client/flow-model.ts'

const TWO_HOSTS = [{ id: 'build-1', name: 'build-1' }, { id: 'gpu-7', name: 'gpu-7' }]

test('opening a hole starts loading, closing it forgets everything', () => {
  const opened = openView(true, CLOSED)
  assert.equal(opened.phase, 'loading')
  assert.deepEqual(opened.hosts, [])
  assert.equal(opened.chosen, null)
  const ready = hostsView(TWO_HOSTS, opened)
  assert.equal(ready.phase, 'ready')
  const picked = chooseHost(ready, 'gpu-7')
  assert.equal(picked.chosen, 'gpu-7')
  assert.deepEqual(openView(false, picked), CLOSED)
})

test('a refresh keeps the rows but drops a selection the new reply cannot vouch for', () => {
  const ready = hostsView(TWO_HOSTS)
  const picked = chooseHost(ready, 'gpu-7')
  assert.equal(loadingView(picked).phase, 'loading')
  assert.deepEqual(loadingView(picked).hosts, ready.hosts)
  assert.equal(hostsView([{ id: 'build-1' }], picked).chosen, null)
  assert.equal(hostsView(TWO_HOSTS, picked).chosen, 'gpu-7')
})

test('no host is ever preselected, however the reply is shaped', () => {
  for (const raw of [TWO_HOSTS, { hosts: TWO_HOSTS }, ['a', 'b']]) {
    for (const row of normalizeHosts(raw)) {
      assert.equal(typeof row.id, 'string')
      assert.ok(row.id.length > 0)
    }
    assert.equal(hostsView(raw).chosen, null)
  }
  assert.deepEqual(normalizeHosts(['only']), [{ id: 'only', label: 'only' }])
  assert.deepEqual(normalizeHosts({ hosts: [{ host: 'h1', label: 'Box' }] }), [{ id: 'h1', label: 'Box' }])
})

test('a duplicate or shapeless host never doubles a row', () => {
  assert.deepEqual(normalizeHosts([{ id: 'a' }, { id: 'a', name: 'again' }, { name: '' }, 7, null]), [{ id: 'a', label: 'a' }])
  assert.deepEqual(normalizeHosts(undefined), [])
})

test('zero hosts is the empty fact, not an empty success', () => {
  const empty = hostsView([])
  assert.equal(empty.phase, 'empty')
  assert.equal(empty.message, null)
  assert.equal(isCommitAllowed(empty), false)
})

test('a failed listing is a message with no rows', () => {
  const failed = errorView('ssh: unreachable')
  assert.equal(failed.phase, 'error')
  assert.deepEqual(failed.hosts, [])
  assert.equal(failed.message, 'ssh: unreachable')
  assert.equal(errorView('').message.length > 0, true)
  assert.equal(isCommitAllowed(failed), false)
})

test('an unknown host id selects nothing, and readiness gates the commit', () => {
  const ready = hostsView(TWO_HOSTS)
  assert.equal(chooseHost(ready, 'nope').chosen, null)
  assert.equal(chooseHost(ready, 'build-1').chosen, 'build-1')
  assert.equal(isCommitAllowed(chooseHost(ready, 'build-1')), true)
  assert.equal(isCommitAllowed(ready), false)
  assert.equal(chooseHost(loadingView(CLOSED), 'build-1').chosen, null)
})

test('the plan names two directory-flow cells at the plan rank', () => {
  const plan = registrationPlan()
  assert.deepEqual(plan.map(cell => cell.name), ['sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow'])
  assert.ok(plan.every(cell => cell.priority === -100))
  assert.equal(FLOW_PRIORITY, -100)
  assert.deepEqual([...FLOW_SLOTS], plan.map(cell => cell.name))
})

test('the client entry registers both cells from one chain, with a soft host bridge', () => {
  const source = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(source, /export const inject = \['slots'\]/)
  assert.match(source, /slots\.inject\(plan\[0\]\.name, \(\) => slots\.inject\(plan\[1\]\.name/)
  assert.match(source, /yield slots\.register\(/)
  assert.match(source, /priority: cell\.priority/)
  assert.match(source, /ctx\.get\?\.\('remote'\)/)
  // The fallback transport is the package's own route, not a thrown 'not mounted'.
  assert.match(source, /import \{ createHttpFace, type BridgeFace \} from '\.\/bridge\.ts'/)
  assert.match(source, /if \(namespace\?\.listHosts !== undefined\) return namespace\.listHosts\(\)/)
  assert.match(source, /return bridgeFace\(\)\.listHosts\(\)/)
  const model = readFileSync(new URL('../src/client/flow-model.ts', import.meta.url), 'utf8')
  assert.match(model, /export const FLOW_PRIORITY = -100/)
  assert.match(model, /export const FLOW_SLOTS = \['sidebar\.workspaces\.directoryFlow', 'workspace\.picker\.directoryFlow'\]/)
})

test('the page renders nothing while closed and keeps its own generation token', () => {
  const source = readFileSync(new URL('../src/client/directory-flow.tsx', import.meta.url), 'utf8')
  assert.match(source, /if \(!props\.open\) return null/)
  assert.match(source, /generation\.current/)
  assert.match(source, /data-phase/)
  assert.match(source, /data-chosen-host/)
  assert.match(source, /aria-pressed/)
})

test('the dialog is a fixed overlay: the sidebar header clip must not swallow real clicks', () => {
  // findings 18: the host mounts this hole inside the sidebar's section header (overflow
  // hidden, ~36px). Without a fixed surface the buttons sit under the sidebar rows, so a
  // real mouse press lands elsewhere and only el.click() in tests could reach them.
  const source = readFileSync(new URL('../src/client/directory-flow.tsx', import.meta.url), 'utf8')
  assert.match(source, /style: FLOW_OVERLAY_STYLE,/)
  assert.match(source, /const FLOW_OVERLAY_STYLE = \{/)
  assert.match(source, /position: 'fixed' as const/)
  assert.match(source, /zIndex: 2147483000/)
})
