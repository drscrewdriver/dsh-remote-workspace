// panel-model.test.mjs -- the Session panel section is a claim, or nothing at all.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sectionOf } from '../src/client/panel-model.ts'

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
