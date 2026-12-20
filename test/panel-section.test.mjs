// panel-section.test.mjs -- the section is a claim, and the panel slot is the seam.
//
// The component is JSX, so these are source contracts over the two files that decide:
// the section asks the model (never decides inline) and apply() registers it on the
// host's own list slot rather than inventing a route of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const SECTION = '../src/client/panel-section'
const ENTRY = '../src/client/index.ts'

const read = (spec, ext) => readFileSync(new URL(spec + ext, import.meta.url), 'utf8')

test('the section delegates the claim to the model and draws nothing without one', () => {
  const src = read(SECTION, '.tsx')
  assert.match(src, /sectionOf\(/)
  assert.match(src, /if \(section === null\) return null/)
  assert.equal(/row\.host ===/.test(src), false, 'the component must not re-decide the claim')
})

test('apply() registers the section on the host list slot, with its own id and order', () => {
  const src = read(ENTRY, '')
  assert.match(src, /'conversation\.session\.panel\.section'/)
  assert.match(src, /id: 'remote-workspace'/)
  assert.match(src, /order: 60/)
  assert.match(src, /RemoteWorkspaceSection/)
})

test('the section rides the same injected chain, so disposing empties it too', () => {
  const src = read(ENTRY, '')
  const sectionAt = src.indexOf("'conversation.session.panel.section'")
  const planAt = src.indexOf('for (const cell of plan)')
  assert.equal(planAt >= 0 && sectionAt > planAt, true, 'the section register must sit inside the plan chain')
})
test('the section lists the remote root through the model, and offers one refresh', () => {
  const src = read(SECTION, '.tsx')
  assert.match(src, /entriesOf\(/);
  assert.match(src, /entryRowsOf\(/);
  assert.match(src, /onClick: \(\) => setTick\(\(n: number\) => n \+ 1\)/);
  assert.match(src, /props\.browse|const list = props\.browse/);
})

test('a listing that lands after a newer refresh is dropped, not painted', () => {
  const src = read(SECTION, '.tsx')
  assert.match(src, /const token = gen\.next\(\)/)
  assert.match(src, /if \(gen\.current\(token\)\) setEntries\(entriesOf\(value\)\)/)
})

test('no listing is asked for before a claim names a host and a root', () => {
  const src = read(SECTION, '.tsx')
  assert.match(src, /host === '' \|\| root === ''/)
})

test('apply() binds the listing alongside the claim, both from the Host face', () => {
  const src = read(ENTRY, '')
  assert.match(src, /inject: \(\) => \(\{ bindings: face\.bindings, browse: face\.browse \}\)/)
})