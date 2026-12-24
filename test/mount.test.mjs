// mount.test.mjs -- what a host without the right services must not get: a provider.
//
// The plan's rule is that a provider is mounted only for a family that is actually
// present, and that the optional client-side dependencies are soft (`ctx.inject`) so
// a host missing them still boots this plugin instead of parking its fiber as pending.
// Both halves of that rule are asserted here against a fake host context.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  OPTIONAL_SERVICES,
  PROVIDER_SERVICES,
  mountProvider,
  providerFor,
} from '../src/compat/mount.ts'
import { ENVIRONMENT_SERVICES, EXEC_HOST_SERVICES, EXEC_POLICY_SERVICES } from '../src/compat/family.ts'

const probe = (...names) => ({ has: (name) => names.includes(name) })

function fakeHost({ services = [], withPlugin = true, pluginThrows = false } = {}) {
  const calls = { plugin: [], inject: [], effect: [] }
  const ctx = {
    // A version string is deliberately present and deliberately wrong: it is never
    // evidence, and a test that passes with it cannot be reading it.
    version: '0.2.3-alpha.4',
    has: (name) => services.includes(name),
    inject: (deps, cb) => { calls.inject.push({ deps, cb }); return () => {} },
    effect: (action, label) => { calls.effect.push({ action, label }); return () => {} },
  }
  if (withPlugin) {
    ctx.plugin = (plugin, config) => {
      if (pluginThrows) throw new Error('provider refused')
      calls.plugin.push({ plugin, config })
      return { dispose() {} }
    }
  }
  return { ctx, calls }
}

test('each family has exactly its own service pair, never a merged list', () => {
  assert.deepEqual(PROVIDER_SERVICES.modern, ['execHosts', 'toolExecHosts', 'execHostPolicy'])
  assert.deepEqual(PROVIDER_SERVICES['compat-0.2'], [...ENVIRONMENT_SERVICES])
})

test('an unsupported host mounts NOTHING: no plugin call, and the receipt says why', () => {
  const { ctx, calls } = fakeHost({ services: ['execHosts'] })
  const r = mountProvider(ctx)
  assert.equal(r.mounted, false)
  assert.equal(r.family, 'unsupported')
  assert.equal(r.reason, 'unsupported')
  assert.deepEqual(r.services, [])
  assert.equal(calls.plugin.length, 0, 'a half family never gets a provider')
})

test('a modern host mounts exactly one provider, tagged with its family', () => {
  const { ctx, calls } = fakeHost({ services: [...EXEC_HOST_SERVICES] })
  const r = mountProvider(ctx)
  assert.equal(r.mounted, true)
  assert.equal(r.family, 'modern')
  assert.equal(calls.plugin.length, 1)
  assert.equal(calls.plugin[0].plugin.family, 'modern')
  assert.deepEqual(calls.plugin[0].plugin.services, PROVIDER_SERVICES.modern)
  assert.equal('reason' in r, false, 'a mounted receipt carries no refusal')
})

test('an alpha.1 execHosts+execHostPolicy host mounts the modern provider with all three services', () => {
  const { ctx, calls } = fakeHost({ services: [...EXEC_POLICY_SERVICES] })
  const r = mountProvider(ctx)
  assert.equal(r.mounted, true)
  assert.equal(r.family, 'modern')
  assert.equal(calls.plugin.length, 1)
  assert.deepEqual(calls.plugin[0].plugin.services, ['execHosts', 'toolExecHosts', 'execHostPolicy'])
})

test('a compat-0.2 host mounts the environment provider, not the exec-host one', () => {
  const { ctx, calls } = fakeHost({ services: [...ENVIRONMENT_SERVICES] })
  const r = mountProvider(ctx)
  assert.equal(r.mounted, true)
  assert.equal(r.family, 'compat-0.2')
  assert.deepEqual(calls.plugin[0].plugin.services, [...ENVIRONMENT_SERVICES])
})

test('the provider advertises an EMPTY static inject list (soft only)', () => {
  const provider = providerFor('modern')
  assert.deepEqual(provider.inject, [], 'a static dependency would park the fiber as pending')
  assert.equal(provider.name, 'remote-workspace-provider')
})

test('apply is synchronous and soft-injects every optional service, one fibre each', () => {
  const { ctx, calls } = fakeHost({ services: [...EXEC_HOST_SERVICES] })
  const provider = providerFor('modern')
  const seen = { adapters: [] }
  const ret = provider.apply(ctx, seen)
  assert.equal(ret, undefined, 'an async apply would park the fiber until the services appear')
  assert.equal(calls.inject.length, OPTIONAL_SERVICES.length)
  assert.deepEqual(calls.inject.map((c) => c.deps), OPTIONAL_SERVICES.map((s) => [s]))
  // Absent optional services: the callbacks simply never fire, and nothing throws.
  assert.equal(seen.adapters.length, 0)
  // Present one: the callback runs against the scoped context and records it.
  calls.inject[0].cb({ workspaceRegistry: { create() {} } })
  assert.equal(seen.adapters.length, 1)
  assert.equal(seen.adapters[0].service, OPTIONAL_SERVICES[0])
})

test('a host that cannot host plugins fails closed instead of throwing', () => {
  const { ctx } = fakeHost({ services: [...EXEC_HOST_SERVICES], withPlugin: false })
  const r = mountProvider(ctx)
  assert.equal(r.mounted, false)
  assert.equal(r.reason, 'no-host-plugin')
  assert.equal(r.family, 'modern')
})

test('a provider that throws on mount is reported with its message, not propagated', () => {
  const { ctx } = fakeHost({ services: [...EXEC_HOST_SERVICES], pluginThrows: true })
  const r = mountProvider(ctx)
  assert.equal(r.mounted, false)
  assert.equal(r.reason, 'mount-failed')
  assert.equal(r.error, 'provider refused')
})

test('the mount decision reads services only, never the host version', () => {
  const { ctx } = fakeHost({ services: [...EXEC_HOST_SERVICES] })
  // fakeHost carries version '0.2.3-alpha.4' -- the compat line. The services are
  // the exec-host pair, so the answer must be modern.
  assert.equal(mountProvider(ctx).family, 'modern')
})
