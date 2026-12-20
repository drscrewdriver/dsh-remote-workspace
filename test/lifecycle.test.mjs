// lifecycle.test.mjs -- what "disable" must mean: nothing left running.
//
// The plan's rule (task_49) is that every slot, tab, listener and stream owns a
// disposer, so disabling the plugin leaves no listener, timer or child process behind.
// This file asserts the three places this package registers anything:
//
//   1. the host half's two session hooks -- registered through `ctx.effect`, so the
//      whole attach is dropped with the fibre (and never left attached to a dead row);
//   2. the client half's two slot occupants -- the injected chain is the disposer, so
//      disposing the effect empties BOTH holes;
//   3. a local deadline -- disposing the gate clears its timer, so a pending wait can
//      never fire after the call it belonged to has ended.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply as applyHost } from '../src/index.ts'
import { openGate } from '../src/remote-gate.ts'

const home = mkdtempSync(join(tmpdir(), 'dsh-rw-lifecycle-'))
process.env.DSH_HOME = home
process.on('exit', () => { rmSync(home, { recursive: true, force: true }) })

function fakeHost({ services = ['execHosts', 'environment', 'toolExecHosts', 'sessions', 'workspaceRegistry'] } = {}) {
  const listeners = new Map()
  const effects = []
  const calls = { inject: [], select: [] }
  const routes = []
  const ctx = {
    has: (name) => services.includes(name),
    logger: { info() {}, warn() {} },
    on(event, handler) {
      const row = { event, handler }
      listeners.set(event, [...(listeners.get(event) ?? []), row])
      const disposer = () => {
        const kept = (listeners.get(event) ?? []).filter((r) => r !== row)
        listeners.set(event, kept)
      }
      return disposer
    },
    inject(deps, cb) {
      calls.inject.push([...deps])
      const scoped = {
        webServer: {
          register(route) {
            routes.push(route)
            return () => {
              const at = routes.indexOf(route)
              if (at >= 0) routes.splice(at, 1)
            }
          },
        },
        toolExecHosts: {
          selectionOf: () => null,
          set: async (_session, target) => { calls.select.push(target); return undefined },
        },
        sessions: {},
        workspaceRegistry: {},
      }
      cb(scoped)
      return () => {}
    },
    plugin() { return { dispose() {} } },
    effect(action, label) {
      const dispose = action()
      effects.push({ label, dispose })
      return () => { if (typeof dispose === 'function') dispose() }
    },
  }
  return { ctx, listeners, effects, calls, routes }
}

test('the host half labels one effect that owns BOTH session hooks', () => {
  const { ctx, effects, listeners, calls, routes } = fakeHost()
  applyHost(ctx)
  assert.equal(calls.inject.length, 2, 'two soft fibres: the service pair and the browser bridge')
  assert.deepEqual(calls.inject[0], ['toolExecHosts', 'sessions'])
  assert.deepEqual(calls.inject[1], ['webServer'])
  // The route and its effect: disabling the row must unregister the HTTP seat too.
  assert.equal(routes.length, 1)
  const routeEffects = effects.filter((e) => e.label === 'remote-workspace.remote-routes')
  assert.equal(routeEffects.length, 1, 'the route is owned by a labelled effect')
  // Two listeners on one event: this half's snapshot tracker, and the binding hook.
  assert.equal(listeners.get('session/created')?.length, 2, 'tracker + binding hook')
  assert.equal(listeners.get('agent/pre-step')?.length, 1)
  const hookEffects = effects.filter((e) => e.label === 'remote-workspace.session-hooks')
  assert.equal(hookEffects.length, 1, 'the listeners are owned by a labelled effect')
})

test('disposing that effect leaves no listener at all', () => {
  const { ctx, effects, listeners } = fakeHost()
  applyHost(ctx)
  for (const effect of effects) if (typeof effect.dispose === 'function') effect.dispose()
  assert.equal(listeners.get('session/created')?.length ?? 0, 0)
  assert.equal(listeners.get('agent/pre-step')?.length ?? 0, 0)
})

test('a disposed hook cannot bind a session that arrives after the shutdown', async () => {
  const { ctx, effects, listeners, calls } = fakeHost()
  applyHost(ctx)
  const created = (listeners.get('session/created') ?? [])[0]
  assert.ok(created, 'the hook was attached')
  await created.handler({ id: 's-before', header: { cwd: '/data/proj' } })
  const before = calls.select.length
  for (const effect of effects) if (typeof effect.dispose === 'function') effect.dispose()
  assert.equal((listeners.get('session/created') ?? []).length, 0, 'no handler survives the dispose')
  assert.equal(calls.select.length, before, 'and nothing can select on the dead row')
})

test('the client half installs both holes through one effect (source contract)', () => {
  // .tsx cannot be imported by node:test, so the browser half is asserted as source:
  // the entry must register through ONE labelled effect and hand the injected chain
  // back as that effect's disposer. Dropping either half turns this red.
  const source = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(source, /ctx\.effect\(\(\) => \{/, 'registration is not wrapped in an effect')
  assert.match(source, /'remote-workspace\.directory-flow'/, 'the effect has no label to find it by')
  assert.match(source, /const dispose = install\(\)/, 'the effect never obtains the chain disposer')
  assert.match(source, /typeof dispose === 'function'/, 'the chain disposer is not called on dispose')
  // One install path only: every hole is entered through its own `inject`, and all four
  // sit inside `install`. Two of them are the flow cells; the other two are the child
  // seats (panel section, file tab), which 0.3.0-rc.4 refuses to register bare. An
  // injection outside `install` would leave an occupant the effect cannot dispose.
  const injects = source.split('slots.inject(').length - 1
  assert.equal(injects, 4, 'expected four injections (two cells, two child seats)')
  const chain = source.slice(source.indexOf('const install ='), source.indexOf('const installType ='))
  assert.equal(chain.split('slots.inject(').length - 1, 4, 'an injection sits outside install()')
})
test('a disposed gate leaves no timer that could fire after the call ended', async () => {
  const gate = openGate({ timeoutMs: 5 })
  assert.equal(gate.end(), 'open')
  gate.dispose()
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(gate.end(), 'open', 'a disposed gate never reports a timeout it did not wait for')
})

test('an undisposed gate still times out: the test above is not passing by inertness', async () => {
  const gate = openGate({ timeoutMs: 5 })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(gate.end(), 'timed-out')
  gate.dispose()
})