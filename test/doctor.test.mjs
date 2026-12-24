// doctor.test.mjs -- what a Remote doctor() may honestly claim about a host.
//
// Two independent facts decide support: the services actually registered (family)
// and whether the version is inside a range this package ships for. Either one
// alone is not enough -- a 0.4 host with exec-host services is still outside the
// range, and a 0.3.0-rc.4 host without the services cannot boot this plugin. The
// report keeps the plan's exact shape; an unknown version never gets guessed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { doctorOf } from '../src/compat/doctor.ts'

const probe = (...names) => ({ has: (name) => names.includes(name) })
const EXEC = ['execHosts', 'toolExecHosts']
const POLICY = ['execHosts', 'execHostPolicy']
const ENV = ['environments', 'toolEnvironments']

test('the report keeps exactly the five fields the plan names', () => {
  const r = doctorOf({ version: '0.3.0-rc.4', probe: probe(...EXEC) })
  assert.deepEqual(Object.keys(r).sort(), ['dshVersion', 'family', 'missing', 'services', 'supported'])
})

test('exec-host services on a 0.3 line -> modern and supported', () => {
  const r = doctorOf({ version: '0.3.0-rc.4', probe: probe(...EXEC) })
  assert.equal(r.dshVersion, '0.3.0-rc.4')
  assert.equal(r.family, 'modern')
  assert.equal(r.supported, true)
  assert.deepEqual(r.missing, [])
  assert.equal(r.services.execHosts, true)
})

test('alpha.1 execHosts+execHostPolicy services on the supported line -> modern and supported', () => {
  const r = doctorOf({ version: '0.3.0-rc.4', probe: probe(...POLICY) })
  assert.equal(r.family, 'modern')
  assert.equal(r.supported, true)
  assert.equal(r.services.execHostPolicy, true)
  assert.deepEqual(r.missing, [])
})

test('environment services on 0.2.3-alpha.4 -> compat-0.2 and supported', () => {
  const r = doctorOf({ version: '0.2.3-alpha.4', probe: probe(...ENV) })
  assert.equal(r.family, 'compat-0.2')
  assert.equal(r.supported, true)
})

test('services without a version in range is NOT supported, even when the family looks right', () => {
  const r = doctorOf({ version: '0.5.0', probe: probe(...EXEC) })
  assert.equal(r.family, 'modern', 'the services are still reported as they are')
  assert.equal(r.supported, false, 'a host outside both ranges is refused')
})

test('the right version without services is NOT supported, and names what is missing', () => {
  const r = doctorOf({ version: '0.3.0-rc.4', probe: probe() })
  assert.equal(r.family, 'unsupported')
  assert.equal(r.supported, false)
  assert.deepEqual(r.missing, ['execHosts', 'toolExecHosts', 'execHostPolicy', 'environments', 'toolEnvironments'])
})

test('an unparseable version is refused, never guessed into a family', () => {
  const r = doctorOf({ version: 'v-next', probe: probe(...EXEC) })
  assert.equal(r.dshVersion, 'v-next')
  assert.equal(r.supported, false)
})

test('a half pair stays unsupported and names the partner', () => {
  const r = doctorOf({ version: '0.3.0-rc.4', probe: probe('execHosts') })
  assert.equal(r.supported, false)
  assert.deepEqual(r.missing, ['toolExecHosts', 'execHostPolicy'])
})
