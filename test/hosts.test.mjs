// hosts.test.mjs -- the host list the plugin is allowed to offer.
//
// Three rules from the plan: a host list is never a selection (`local` is not a
// host, nothing is pre-checked, and there is no global active host), the order the
// host gave is the order the picker shows, and an empty host set is an empty list,
// not an error.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listHosts, normalizeHosts } from '../src/hosts.ts'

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
