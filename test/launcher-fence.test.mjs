// launcher-fence.test.mjs -- what may start a remote terminal, and what may not.
//
// Phase 6 rule: a launcher is fenced by the PLACEHOLDER PATH, not by a marker file
// the user could copy anywhere: the cwd must realpath under
// `$DSH_HOME/remote-workspaces/<id>/root`, that id must still be bound, the host must
// be the one the binding names, and the argv is `ssh -t -- <host>` with nothing that
// ssh could read as an option.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideLauncher } from '../src/launcher-fence.ts'

const HOME = 'C:/Users/u/.dsh'
const WS = 'remote-workspaces/w1'
const BINDINGS = [{ id: 'w1', host: 'build-box', root: '/data/proj', placeholder: `${HOME}/${WS}/root` }]

const decide = (request, bindings = BINDINGS) => decideLauncher(request, { dshHome: HOME, bindings })

test('a cwd inside a bound placeholder starts ssh -t -- <host>, with no option smuggling', () => {
  const verdict = decide({ cwd: `${HOME}/${WS}/root/src/deep`, host: 'build-box' })
  assert.equal(verdict.ok, true)
  assert.equal(verdict.host, 'build-box')
  assert.deepEqual(verdict.argv, ['-t', '--', 'build-box'])
  assert.equal(verdict.root, '/data/proj')
})

test('the placeholder root itself is inside, and its parent is not', () => {
  assert.equal(decide({ cwd: `${HOME}/${WS}/root`, host: 'build-box' }).ok, true)
  // The workspace directory itself is NOT the placeholder: only its `root/` is.
  const above = decide({ cwd: `${HOME}/${WS}`, host: 'build-box' })
  assert.equal(above.ok, false)
  assert.equal(above.code, 'not-bound')
})

test('a sibling workspace id is not under this binding, and a removed id is not bound', () => {
  const sibling = decide({ cwd: `${HOME}/remote-workspaces/w2/root/x`, host: 'build-box' })
  assert.equal(sibling.code, 'not-bound')
  const removed = decide({ cwd: `${HOME}/${WS}/root/x`, host: 'build-box' }, [])
  assert.equal(removed.code, 'not-bound')
})

test('a cwd anywhere else is a local session, marker file or not', () => {
  const outside = decide({ cwd: 'C:/work/proj', host: 'build-box', markerPresent: true })
  assert.equal(outside.ok, false)
  assert.equal(outside.code, 'local-session')
  const home = decide({ cwd: `${HOME}/state`, host: 'build-box' })
  assert.equal(home.code, 'local-session')
})

test('the host must be the one the binding names', () => {
  const wrong = decide({ cwd: `${HOME}/${WS}/root/x`, host: 'other-box' })
  assert.equal(wrong.ok, false)
  assert.equal(wrong.code, 'host-mismatch')
})

test('a host that ssh could read as an option, or that carries control characters, is refused', () => {
  for (const host of ['-oProxyCommand=calc', 'box with space', 'box' + String.fromCharCode(10) + 'name', '']) {
    const verdict = decide({ cwd: `${HOME}/${WS}/root/x`, host })
    assert.equal(verdict.ok, false, host)
    assert.equal(verdict.code, 'bad-host', host)
  }
})

test('a cwd that climbs out of the placeholder with .. is refused', () => {
  const verdict = decide({ cwd: `${HOME}/${WS}/root/../../../state`, host: 'build-box' })
  assert.equal(verdict.ok, false)
  assert.notEqual(verdict.code, undefined)
})