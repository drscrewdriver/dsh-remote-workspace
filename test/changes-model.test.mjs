// changes-model.test.mjs -- the Changes view is decided over values, so the rule is
// asserted without a renderer: junk rows are dropped, a cut list says it was cut.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changesOf, diffOf, ROW_CAP } from '../src/client/changes-model.ts'

test('changesOf: keeps rows that name a path and a status pair, drops the rest', () => {
  const view = changesOf({
    ok: true,
    branch: 'main',
    ahead: 2,
    behind: 0,
    truncated: false,
    entries: [
      { status: ' M', path: 'src/a.ts' },
      { status: 'R', path: 'src/b.ts', original: 'src/old.ts' },
      { status: '', path: 'src/empty.ts' },
      { status: 'M', path: '' },
      { status: 'MMM', path: 'src/too-long.ts' },
      null,
      { status: ' M', path: 4 },
    ],
  })
  assert.equal(view.branch, 'main')
  assert.equal(view.ahead, 2)
  assert.deepEqual(view.rows, [
    { state: ' M', path: 'src/a.ts' },
    { state: 'R', path: 'src/b.ts', original: 'src/old.ts' },
  ])
  assert.equal(view.truncated, true, 'dropped rows mean the list the Host sent was cut')
})

test('changesOf: a refused read is null, never an empty worktree', () => {
  assert.equal(changesOf({ ok: false, code: 'outside-root', message: 'no' }), null)
  assert.equal(changesOf({ ok: true }), null)
  assert.equal(changesOf(null), null)
  assert.equal(changesOf('x'), null)
})

test('changesOf: the row cap is the page ceiling, and it is reported as cut', () => {
  const entries = []
  for (let i = 0; i < ROW_CAP + 5; i++) entries.push({ status: ' M', path: 'f' + i })
  const view = changesOf({ ok: true, entries, truncated: false })
  assert.equal(view.rows.length, ROW_CAP)
  assert.equal(view.truncated, true)
  const small = changesOf({ ok: true, entries: entries.slice(0, 3), truncated: true })
  assert.equal(small.rows.length, 3)
  assert.equal(small.truncated, true)
})

test('diffOf: keeps the text and the Host truncation flag; a refusal is null', () => {
  assert.deepEqual(diffOf({ ok: true, text: 'diff --git a/b c/d', truncated: true }), {
    text: 'diff --git a/b c/d',
    truncated: true,
  })
  assert.deepEqual(diffOf({ ok: true, text: '' }), { text: '', truncated: false })
  assert.equal(diffOf({ ok: false, code: 'not-repo', message: 'no git' }), null)
  assert.equal(diffOf(undefined), null)
})
