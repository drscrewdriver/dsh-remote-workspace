// hosts.test.mjs -- the host list the plugin is allowed to offer.
//
// Three rules from the plan: a host list is never a selection (`local` is not a
// host, nothing is pre-checked, and there is no global active host), the order the
// host gave is the order the picker shows, and an empty host set is an empty list,
// not an error.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execHostHandleOf, listHosts, normalizeHosts } from '../src/hosts.ts'

test('a host entry carries a name and nothing else: no pre-selection field exists', () => {
  const [entry] = normalizeHosts([{ name: 'build-box', local: false, active: true, ssh: { port: 22 } }])
  assert.deepEqual(Object.keys(entry), ['name'], 'anything else would be a selection or a leak')
  assert.equal(entry.name, 'build-box')
})

test('the local pseudo-host is dropped, not offered', () => {
  const hosts = normalizeHosts([{ name: 'local', local: true }, { name: 'box' }])
  assert.deepEqual(hosts.map((h) => h.name), ['box'])
})

test('source order is preserved and duplicates collapse to the first', () => {
  const hosts = normalizeHosts([{ name: 'b' }, { name: 'a' }, { name: 'b' }, { name: 'c' }])
  assert.deepEqual(hosts.map((h) => h.name), ['b', 'a', 'c'])
})

test('junk is skipped instead of throwing: no name, blank name, non-object', () => {
  const hosts = normalizeHosts([null, 3, { name: '' }, { name: '   ' }, { nope: 1 }, { name: 'ok' }])
  assert.deepEqual(hosts.map((h) => h.name), ['ok'])
})

test('a missing host service is an empty list, not an exception', () => {
  assert.deepEqual(listHosts(null, 'modern'), { hosts: [], source: 'none' })
  assert.deepEqual(listHosts({}, 'modern'), { hosts: [], source: 'none' })
})

test('alpha.1 execHosts.list() is read, and displayName/handle are name fallbacks', () => {
  const svc = {
    list: () => [
      { handle: 'ssh-build', displayName: 'Build Box' },
      { handle: 'plain' },
      { handle: 'named', displayName: 'Display', name: 'Name wins' },
    ],
  }
  const r = listHosts(svc, 'modern')
  assert.equal(r.source, 'exec-host')
  assert.deepEqual(r.hosts, [{ name: 'Build Box' }, { name: 'plain' }, { name: 'Name wins' }])
  assert.deepEqual(normalizeHosts([{ displayName: '  ' }, { displayName: ' D ' }, { name: '  ', handle: 'h' }]), [
    { name: 'D' },
    { name: 'h' },
  ])
})

test('a service that throws yields an empty list with a reason, never a crash', () => {
  const svc = { listHosts: () => { throw new Error('ssh config unreadable') } }
  const r = listHosts(svc, 'modern')
  assert.deepEqual(r.hosts, [])
  assert.equal(r.source, 'none')
  assert.equal(r.error, 'ssh config unreadable')
})

test('the source is named by family, and stays the same across repeated calls', () => {
  const svc = { listHosts: () => [{ name: 'b' }, { name: 'a' }] }
  const first = listHosts(svc, 'modern')
  const second = listHosts(svc, 'modern')
  assert.equal(first.source, 'exec-host')
  assert.equal(listHosts(svc, 'compat-0.2').source, 'ssh-config')
  assert.deepEqual(first.hosts.map((h) => h.name), ['b', 'a'], 'a picker that reorders is a race')
  assert.deepEqual(second.hosts.map((h) => h.name), ['b', 'a'])
})

test('no hosts means an empty list the caller can render, not a failure', () => {
  const r = listHosts({ listHosts: () => [] }, 'modern')
  assert.deepEqual(r, { hosts: [], source: 'exec-host' })
})
test('no host service falls back to the user own ssh config, and names that source', () => {
  // findings 14: a stock 0.3 web cell registers no host service, so this fallback is the
  // only way the picker can offer anything. The negative control is dropping the call:
  // with the fallback removed the answer goes back to an empty list.
  const r = listHosts(undefined, 'modern', { sshConfig: () => ({ hosts: ['b', 'a', 'b'] }) })
  assert.equal(r.source, 'ssh-config')
  assert.deepEqual(r.hosts.map((h) => h.name), ['b', 'a'], 'order is the file order, duplicates collapse')
})

test('a host service that answers is never overridden by the fallback', () => {
  const service = { listHosts: () => [{ name: 'from-host' }] }
  const fallback = { sshConfig: () => { throw new Error('the fallback must not be consulted') } }
  const r = listHosts(service, 'modern', fallback)
  assert.equal(r.source, 'exec-host')
  assert.deepEqual(r.hosts.map((h) => h.name), ['from-host'])
})

test('an unsupported family still lists the user own ssh config: that file is the user data', () => {
  // findings 16: a stock 0.3 cell registers no exec-host service at all, so the family is
  // 'unsupported'. The picker reads the USER's ~/.ssh/config -- not the Host's feature -- so
  // refusing here left every stock cell with a blank picker. The negative control is the
  // old `if (source === 'none') return ...` guard: it reds on the line below.
  const r = listHosts(undefined, 'unsupported', { sshConfig: () => ({ hosts: ['b'] }) })
  assert.deepEqual(r, { hosts: [{ name: 'b' }], source: 'ssh-config' })
})

test('an unsupported family with no fallback injected is still an empty list', () => {
  assert.deepEqual(listHosts(undefined, 'unsupported'), { hosts: [], source: 'none' })
})
test('a fallback that reports a read failure keeps the reason and an empty list', () => {
  const r = listHosts(undefined, 'modern', { sshConfig: () => ({ hosts: [], error: 'permission denied' }) })
  assert.deepEqual(r.hosts, [])
  assert.equal(r.source, 'ssh-config')
  assert.equal(r.error, 'permission denied')
})

test('a fallback that throws is an empty list with a reason, never a crash', () => {
  const r = listHosts(undefined, 'modern', { sshConfig: () => { throw new Error('no home') } })
  assert.deepEqual(r.hosts, [])
  assert.equal(r.source, 'none')
  assert.equal(r.error, 'no home')
})

test('an empty answer is not an answer: the user own ssh config still fills the picker', () => {
  // findings 15: a 0.3 cell now CAN mount exec-host, and its host store starts empty.
  // Treating that empty answer as final leaves the picker blank while the user visibly
  // has ssh aliases. The negative control is `if (asked) return ...`: that reds here.
  const r = listHosts({ listHosts: () => [] }, 'modern', { sshConfig: () => ({ hosts: ['wslremote'] }) })
  assert.equal(r.source, 'ssh-config')
  assert.deepEqual(r.hosts.map((h) => h.name), ['wslremote'])
})

test('an empty answer with no fallback keeps the family name, so the caller can tell', () => {
  assert.deepEqual(listHosts({ listHosts: () => [] }, 'modern'), { hosts: [], source: 'exec-host' })
  assert.deepEqual(listHosts({ listHosts: () => [] }, 'compat-0.2'), { hosts: [], source: 'ssh-config' })
})

test('execHostHandleOf: the ssh alias a binding names maps to the handle set() takes', () => {
  // findings 24: toolExecHosts.set() answered `unknown host wslremote` (handles are ssh-<alias>),
  // the admission returned ok:false and the pre-step rejected the turn. Negative control:
  // dropping the ssh- lookup makes the first assertion red.
  const offers = [{ handle: 'local', local: true }, { handle: 'ssh-wslremote', displayName: 'wslremote' }]
  assert.equal(execHostHandleOf(offers, 'wslremote'), 'ssh-wslremote')
  assert.equal(execHostHandleOf(offers, 'local'), 'local', 'a handle equal to the alias is taken as-is')
  assert.equal(execHostHandleOf([{ handle: 'ssh-a' }, { handle: 'ssh-b' }], 'b'), 'ssh-b')
})

test('execHostHandleOf: no offer means null, never a made-up handle', () => {
  assert.equal(execHostHandleOf([], 'wslremote'), null)
  assert.equal(execHostHandleOf(undefined, 'wslremote'), null)
  assert.equal(execHostHandleOf([{ handle: 'ssh-other' }], 'wslremote'), null)
  assert.equal(execHostHandleOf([{ handle: '' }, null, 7], 'wslremote'), null)
  assert.equal(execHostHandleOf([{ handle: 'ssh-x' }], ''), null)
})
