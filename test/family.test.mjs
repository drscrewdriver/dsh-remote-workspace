// family.test.mjs -- which host family is present, and what the files adapter may expose.
//
// The plan's decision order is literal: exec-host's two services -> modern; the
// environment pair -> compat-0.2; neither -> unsupported. Version strings are never
// read here -- a 0.3 manifest on a 0.2 host is still unsupported, and a half pair
// (one service without its partner) is never upgraded into a family.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EXEC_HOST_SERVICES,
  EXEC_POLICY_SERVICES,
  ENVIRONMENT_SERVICES,
  detectFamily,
  filesAdapterOf,
} from '../src/compat/family.ts'

const probe = (...names) => ({ has: (name) => names.includes(name) })

test('the two service pairs are pinned literally', () => {
  assert.deepEqual(EXEC_HOST_SERVICES, ['execHosts', 'toolExecHosts'])
  assert.deepEqual(EXEC_POLICY_SERVICES, ['execHosts', 'execHostPolicy'])
  assert.deepEqual(ENVIRONMENT_SERVICES, ['environments', 'toolEnvironments'])
})

test('alpha.1 execHosts+execHostPolicy pair -> modern too', () => {
  const r = detectFamily(probe(...EXEC_POLICY_SERVICES))
  assert.equal(r.family, 'modern')
  assert.equal(r.supported, true)
  assert.deepEqual(r.missing, [])
  assert.equal(r.services.execHostPolicy, true)
})

test('exec-host pair present -> modern, nothing missing', () => {
  const r = detectFamily(probe(...EXEC_HOST_SERVICES))
  assert.equal(r.family, 'modern')
  assert.equal(r.supported, true)
  assert.deepEqual(r.missing, [])
})

test('environment pair present -> compat-0.2 (an older host, not a fallback)', () => {
  const r = detectFamily(probe(...ENVIRONMENT_SERVICES))
  assert.equal(r.family, 'compat-0.2')
  assert.equal(r.supported, true)
  assert.deepEqual(r.missing, [])
})

test('exec-host wins the decision order when both pairs are somehow present', () => {
  const r = detectFamily(probe(...EXEC_HOST_SERVICES, ...ENVIRONMENT_SERVICES))
  assert.equal(r.family, 'modern')
})

test('half a pair is not a family: it reports unsupported and names the absent service', () => {
  const r = detectFamily(probe('execHosts', 'toolEnvironments'))
  assert.equal(r.family, 'unsupported')
  assert.equal(r.supported, false)
  assert.deepEqual(r.missing, ['toolExecHosts', 'execHostPolicy', 'environments'],
    'a present service names the partner it is missing, in decision order')
})

test('nothing at all is unsupported, never a throw', () => {
  const r = detectFamily(probe())
  assert.equal(r.family, 'unsupported')
  assert.equal(r.supported, false)
  assert.ok(Array.isArray(r.missing))
})

test('a probe that throws is unsupported, not an exception', () => {
  const r = detectFamily({ has: () => { throw new Error('no services') } })
  assert.equal(r.family, 'unsupported')
  assert.equal(r.supported, false)
})

test('the files adapter exposes ONLY readRegular, never the rest of the service', () => {
  const svc = {
    readRegular: async () => ({ text: 'x' }),
    readSpecial: async () => 'secret',
    write: async () => 'nope',
    spawn: () => 'nope',
  }
  const adapter = filesAdapterOf({ has: () => true, files: svc }, 'modern')
  assert.ok(adapter)
  assert.deepEqual(Object.keys(adapter), ['readRegular'])
  assert.equal(typeof adapter.readRegular, 'function')
})

test('no files service yields null, not a stub that lies', () => {
  assert.equal(filesAdapterOf({ has: () => true }, 'modern'), null)
})

test('the adapter keeps the service as its owner (readRegular is bound)', () => {
  const svc = {
    tag: 'owner',
    readRegular(that) { return this.tag }
  }
  const adapter = filesAdapterOf({ has: () => true, files: svc }, 'modern')
  assert.equal(adapter.readRegular(), 'owner')
})
