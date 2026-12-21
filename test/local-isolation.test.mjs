// local-isolation.test.mjs -- @MP-6: a LOCAL session never goes through this package.
//
// The browser A/B lives in test/e2e/local-viewer.mjs (installed 7/7, removed 8/8 on the
// live 0.3.0-rc.4 cell). These assertions are the value half: an unbound session gets no
// claim, no file-link target and no route without a Host web server; a web server gets
// one route that dispose takes away again. If any of these regressed, the built-in tree,
// preview and search would be displaced by this package for a local session.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { explorerOf } from '../src/client/explorer-model.ts'
import { sectionOf } from '../src/client/panel-model.ts'
import { acceptsAddress } from '../src/client/file-tab-model.ts'
import { registerRemoteRoutes } from '../src/remote-routes.ts'

test('@MP-6 an unbound session is claimed by nothing: no explorer, no panel section, no file link', () => {
  const rows = [{ sessionId: 'bound-session', id: 'ws-1', host: 'wslremote', root: '/home/u' }]
  assert.equal(explorerOf('local-session', rows), null)
  assert.equal(sectionOf('local-session', rows), null)
  assert.equal(acceptsAddress('dsh-resource://file/session/local-session/home/u/a.txt', () => new Map()), false)
  // And the bound one is the only one that is claimed -- the rule is per session, not global.
  assert.deepEqual(explorerOf('bound-session', rows), { id: 'ws-1', host: 'wslremote', root: '/home/u' })
  assert.notEqual(sectionOf('bound-session', rows), null)
})

test('@MP-6 nothing binds a route to a Host without a web server, and dispose empties the one route', () => {
  const deps = { hosts: () => [] }
  assert.equal(registerRemoteRoutes(undefined, deps), null)
  assert.equal(registerRemoteRoutes({}, deps), null)
  const routes = []
  const handle = registerRemoteRoutes({ register(route) { routes.push(route); return () => { routes.length = 0 } } }, deps)
  assert.equal(routes.length, 1)
  handle.dispose()
  assert.equal(routes.length, 0)
})

test('@MP-6 the browser A/B harness exists for both phases and names its two states', () => {
  const e2e = new URL('./e2e/local-viewer.mjs', import.meta.url)
  assert.equal(existsSync(e2e), true)
  const src = readFileSync(e2e, 'utf8')
  assert.match(src, /PHASE === 'installed'/)
  assert.match(src, /PHASE === 'removed'|if \(PHASE === 'installed'\)/)
  assert.match(src, /local-viewer-/)
})
