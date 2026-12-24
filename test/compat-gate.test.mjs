// compat-gate.test.mjs — the version gate both resolvers have to agree on.
//
// `engines.dsh` is resolved twice: npm reads it with includePrerelease:false,
// the DSH loader with true. This suite pins the matrix the plan names, proves
// the two resolutions agree on every row (a row they disagree on is a version
// we could claim but never boot), and pins the two ranges literally so
// narrowing or widening either one turns this suite red.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MODERN_RANGE,
  COMPAT_RANGE,
  assess,
  assessEngines,
  parseRange,
  parseVersion,
  satisfies,
} from '../src/compat/gate.ts'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const MODERN = ['0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.3.0']
const COMPAT = ['0.2.3-alpha.4', '0.2.3-alpha.5', '0.2.3-rc.1', '0.2.3']

test('the two ranges the plan names are pinned literally', () => {
  assert.equal(MODERN_RANGE, '>=0.3.0-alpha.1 <0.5.0-0')
  assert.equal(COMPAT_RANGE, '>=0.2.3-alpha.4 <0.3.0-0')
  assert.equal(parseRange(MODERN_RANGE)?.length, 2)
  assert.equal(parseRange('>=1.0.0 || >=2.0.0'), null, 'a shape we cannot read is null, not a guess')
})

test('modern: every alpha/rc/release row is accepted by BOTH resolvers', () => {
  for (const version of MODERN) {
    const v = assess(version)
    assert.equal(v.modern.npm, true, `npm rejects ${version}`)
    assert.equal(v.modern.loader, true, `loader rejects ${version}`)
    assert.equal(v.family, 'modern', `${version} is not modern`)
    assert.equal(v.supported, true)
  }
})

test('compat: 0.2.3-alpha.4 and later 0.2 rows land on the compat line', () => {
  for (const version of COMPAT) {
    const v = assess(version)
    assert.equal(v.compat.npm, true, `npm rejects ${version}`)
    assert.equal(v.compat.loader, true, `loader rejects ${version}`)
    assert.equal(v.family, 'compat-0.2', `${version} is not compat`)
    assert.equal(v.modern.loader, false, `${version} must not leak into modern`)
  }
})

test('outside both ranges is unsupported, not "close enough"', () => {
  for (const version of ['0.2.3-alpha.3', '0.2.4-rc.1', '0.4.0-0', '0.4.0-alpha.1', '0.5.0', '1.0.0', 'not-a-version', '']) {
    const v = assess(version)
    assert.equal(v.family, 'unsupported', `${version} must be unsupported`)
    assert.equal(v.supported, false)
  }
})

test('the two resolvers agree on the whole matrix — one口径 would be unsafe', () => {
  for (const version of [...MODERN, ...COMPAT, '0.2.3-alpha.3', '0.5.0-0', '0.5.0']) {
    const v = assess(version)
    assert.equal(v.modern.agreed, true, `modern disagreement at ${version}`)
    assert.equal(v.compat.agreed, true, `compat disagreement at ${version}`)
  }
  // Rows where the resolvers genuinely disagree are pinned as disagreeing, so a
  // future "simplification" to one口径 has to delete an assertion, not a comment.
  for (const version of ['0.3.1-alpha.1', '0.2.4-rc.1', '0.4.0-0', '0.4.0-alpha.1']) {
    const v = assess(version)
    assert.equal(v.modern.agreed && v.compat.agreed, false, `expected disagreement at ${version}`)
    assert.equal(v.supported, false, `${version} must not be promoted by guesswork`)
  }
})

test('a prerelease the loaders disagree about is refused, not rounded up', () => {
  // 0.3.1-alpha.1 sits inside the modern window numerically; npm's default
  // resolution still rejects it because no comparator names 0.3.1. Only the
  // agreement of both resolvers may promote a version, so it stays unsupported.
  const v = assess('0.3.1-alpha.1')
  // The same hazard on the compat line: 0.2.4-rc.1 is inside the window, but
  // no compat comparator names 0.2.4, so npm refuses it while the loader takes it.
  const w = assess('0.2.4-rc.1')
  assert.equal(w.compat.npm, false)
  assert.equal(w.compat.loader, true)
  assert.equal(w.compat.agreed, false)
  assert.equal(w.family, 'unsupported')
  assert.equal(v.modern.npm, false)
  assert.equal(v.modern.loader, true)
  assert.equal(v.modern.agreed, false)
  assert.equal(v.family, 'unsupported')
  assert.equal(satisfies(MODERN_RANGE, '0.3.1-alpha.1', { includePrerelease: true }), true)
  assert.equal(satisfies(MODERN_RANGE, '0.3.1-alpha.1', { includePrerelease: false }), false)
})

test('prerelease ordering follows semver, including the -0 floor', () => {
  const cmp = (a, b) => {
    const x = parseVersion(a)
    const y = parseVersion(b)
    assert.ok(x && y, `unparsable ${a} / ${b}`)
    return Math.sign(compareSign(x, y))
  }
  const compareSign = (x, y) => {
    if (x.major !== y.major) return x.major - y.major
    if (x.minor !== y.minor) return x.minor - y.minor
    if (x.patch !== y.patch) return x.patch - y.patch
    const A = x.prerelease
    const B = y.prerelease
    if (!A.length && !B.length) return 0
    if (!A.length) return 1
    if (!B.length) return -1
    for (let i = 0; i < Math.max(A.length, B.length); i += 1) {
      const ai = A[i]
      const bi = B[i]
      if (ai === undefined) return -1
      if (bi === undefined) return 1
      if (ai === bi) continue
      if (typeof ai === 'number' && typeof bi === 'number') return ai - bi
      if (typeof ai === 'number') return -1
      if (typeof bi === 'number') return 1
      return ai < bi ? -1 : 1
    }
    return 0
  }
  assert.equal(cmp('0.3.0-alpha.1', '0.3.0-rc.1'), -1)
  assert.equal(cmp('0.3.0-rc.4', '0.3.0-rc.5'), -1)
  assert.equal(cmp('0.3.0-rc.5', '0.3.0'), -1)
  assert.equal(cmp('0.3.0', '0.3.0'), 0)
  // `<0.5.0-0` is the floor: 0.5.0-0 itself is excluded, anything past it too.
  assert.equal(satisfies(MODERN_RANGE, '0.5.0-0', { includePrerelease: true }), false)
  assert.equal(satisfies(MODERN_RANGE, '0.5.0-0', { includePrerelease: false }), false)
  assert.equal(satisfies(MODERN_RANGE, '0.4.0-0', { includePrerelease: true }), true)
  assert.equal(satisfies(MODERN_RANGE, '0.4.0-0', { includePrerelease: false }), false)
})

test('a manifest shape we do not recognise is unsupported, never guessed', () => {
  assert.deepEqual(assessEngines({ dsh: MODERN_RANGE, node: '>=22' }), {
    family: 'modern',
    supported: true,
    reason: 'declared',
  })
  assert.deepEqual(assessEngines({ dsh: COMPAT_RANGE }), {
    family: 'compat-0.2',
    supported: true,
    reason: 'declared',
  })
  for (const fake of [undefined, null, {}, { dsh: 42 }, { dsh: ['>=1'] }, { engines: { dsh: MODERN_RANGE } }, '>=0.3.0']) {
    assert.deepEqual(assessEngines(fake), {
      family: 'unsupported',
      supported: false,
      reason: 'unknown-shape',
    })
  }
  assert.deepEqual(assessEngines({ dsh: '>=0.3.0' }), {
    family: 'unsupported',
    supported: false,
    reason: 'unknown-range',
  })
})

test('the declared manifest of this package lands on modern', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const plugin = JSON.parse(readFileSync(join(ROOT, 'dsh.plugin.json'), 'utf8'))
  assert.deepEqual(assessEngines(pkg.engines), { family: 'modern', supported: true, reason: 'declared' })
  assert.deepEqual(assessEngines(plugin.engines), { family: 'modern', supported: true, reason: 'declared' })
  assert.equal(assess('0.3.0-alpha.1').family, assessEngines(pkg.engines).family)
})
