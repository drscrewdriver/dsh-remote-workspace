// panel-model.test.mjs -- the Session panel section is a claim, or nothing at all.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { entriesOf, entryRowsOf, sectionOf } from '../src/client/panel-model.ts'

const row = (over = {}) => ({ sessionId: 's1', id: 'w1', host: 'box', root: '/data/proj', ...over })

test('a bound session gets one section naming its host and root', () => {
  const s = sectionOf('s1', [row()])
  assert.equal(s?.id, 'remote-workspace')
  assert.equal(s?.order, 60)
  assert.equal(s?.label.length > 0, true)
  assert.deepEqual(s?.rows, [{ title: '/data/proj', detail: 'box' }])
})

test('a local session gets nothing: the built-in panel is untouched', () => {
  assert.equal(sectionOf('s2', [row()]), null)
  assert.equal(sectionOf('', [row()]), null)
  assert.equal(sectionOf('s1', []), null)
  assert.equal(sectionOf('s1', undefined), null)
})

test('a half-written binding is never shown as a section', () => {
  assert.equal(sectionOf('s1', [row({ root: '  ' })]), null)
  assert.equal(sectionOf('s1', [row({ host: '' })]), null)
})

test('the label is the caller s, so the panel speaks the page language', () => {
  assert.equal(sectionOf('s1', [row()], '远端工作区')?.label, '远端工作区')
  assert.equal(sectionOf('s1', [row()], '')?.label, sectionOf('s1', [row()])?.label)
})
const entry = (over = {}) => ({ name: 'a.txt', path: '/data/proj/a.txt', isDir: false, isSymlink: false, ...over })

test('a listing names its entries, and a refusal names nothing', () => {
  const rows = entriesOf({ ok: true, entries: [entry({ name: 'b', isDir: true }), entry()] })
  assert.deepEqual(rows?.map((e) => e.name), ['b', 'a.txt'])
  assert.equal(entriesOf(null), null)
  assert.equal(entriesOf({ ok: false, code: 'unreachable' }), null)
  assert.equal(entriesOf({ ok: true, entries: 'nope' }), null)
})

test('a name that could escape the root is dropped, not rendered', () => {
  const rows = entriesOf({ ok: true, entries: [entry({ name: '..' }), entry({ name: 'a/b' }), entry({ name: 'a\\b' }), entry({ name: 'ok' })] })
  assert.deepEqual(rows?.map((e) => e.name), ['ok'])
})

test('the kind is a value: a link is never shown as its target', () => {
  const rows = entriesOf({ ok: true, entries: [entry({ name: 'd', isDir: true }), entry({ name: 'l', isSymlink: true }), entry({ name: 'f' })] })
  assert.deepEqual(rows?.map((e) => e.kind), ['directory', 'link', 'file'])
})

test('the list is bounded, so a huge directory cannot flood the panel', () => {
  const many = Array.from({ length: 210 }, (_, i) => entry({ name: `f${i}` }))
  assert.equal(entriesOf({ ok: true, entries: many })?.length, 200)
  assert.equal(entriesOf({ ok: true, entries: many }, 5)?.length, 5)
})

test('rows carry the name and the kind, never a raw host field', () => {
  const rows = entryRowsOf(entriesOf({ ok: true, entries: [entry({ name: 'x' })] }))
  assert.deepEqual(rows, [{ title: 'x', detail: 'file' }])
  assert.deepEqual(entryRowsOf(null), [])
})
