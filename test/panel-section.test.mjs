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
  const sectionAt = src.indexOf('slots.inject(PANEL_SECTION')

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
  assert.match(src, /inject: \(\) => \(\{/)
  for (const key of ['bindings', 'browse', 'read', 'write', 'gitStatus', 'gitDiff']) {
    assert.match(src, new RegExp('\\b' + key + ': face\\.' + key), key + ' must come from the Host face')
  }
  // The editor rides the same binding: a section that could open a file without the
  // claim it was given would be a second way into the workspace.
})

test('the Changes view reads git by the SESSION, and shows the Host truncation', () => {
  const src = read(SECTION, '.tsx')
  assert.match(src, /status\(sessionId, root\)/)
  assert.match(src, /diffRead\(sessionId, repoPath\)/)
  assert.match(src, /changes\.truncated/)
  // A refusal sets no view: an empty row list would read as a clean worktree.
  assert.match(src, /setChanges\(null\)/)
})

test('opening a file names the SESSION, never a root the page picked', () => {
  const src = read(SECTION, '.tsx')
  assert.match(src, /read\(sessionId, path\)/)
  assert.equal(/\.read\(host,/.test(src), false, 'a root from the page is not how a read is addressed')
  // The path is the root that owns the claim, joined to the listed name.
  assert.match(src, /function pathOf\(root: string, name: string\): string/)
})

test('a save sends the text and the version the draft READ, and takes the answer by token', () => {
  const src = read(SECTION, '.tsx')
  assert.match(src, /opened\.draft\.decideSave\(\)/)
  assert.match(src, /write\(sessionId, current\.path, decision\.text, decision\.version\)/)
  assert.match(src, /current\.draft\.settle\(decision\.token, value\)/)
})

test('a conflict keeps both sides on screen and waits for an explicit choice', () => {
  const src = read(SECTION, '.tsx')
  assert.match(src, /opened\.draft\.phase === 'conflict'/)
  assert.match(src, /opened\.draft\.remoteText \?\? ''/)
  assert.match(src, /opened\.draft\.overwrite\(\)/)
  assert.match(src, /const token = current\.draft\.nextRead\(\)/)
  assert.match(src, /current\.draft\.reload\(token, \{ ok: true, \.\.\.as \}\)/)
})

test('a refused save carries the Host code and the conflict detail into the draft', () => {
  const src = read(SECTION, '.tsx')
  assert.match(src, /code: typeof failure\?\.code === 'string' \? failure\.code : 'unavailable'/)
  assert.match(src, /\.\.\.\(typeof detail\.text === 'string' \? \{ text: detail\.text \} : \{\}\)/)
  assert.match(src, /\.\.\(typeof detail\.version === 'string' \? \{ version: detail\.version \} : \{\}\)/)
})
test('a child hole is reached through its own inject, never registered bare', () => {
  // 0.3.0-rc.4 declares `conversation.session.panel.section` and `sidebar.right.pane.tab` as
  // children of the panel / sidebar entries. A bare register of a child name throws
  // `slot "..." is not declared` at install time and takes the WHOLE effect down with it,
  // so the flows never mount either. The inject wrapper is the declaration edge.
  const src = read(ENTRY, '')
  assert.match(src, /yield slots\.inject\(PANEL_SECTION, \(\) => slots\.register\(/)
  assert.match(src, /yield slots\.inject\(FILE_TAB_TAB, \(\) => slots\.register\(/)
})

test('the Host face wires bindings into the bridge: the section asks a real function', () => {
  // findings 22: hostFace() listed listHosts/browse/create/read/write/gitStatus/gitDiff but not
  // bindings, so `face.bindings` was undefined at runtime. The section therefore never called
  // the Host and drew a heading with no rows on a live bound session. The negative control is
  // dropping this one line from hostFace: the assertion below turns red.
  const src = read(ENTRY, '')
  const start = src.indexOf('function hostFace(')
  assert.ok(start >= 0, 'hostFace must exist in the client entry')
  const body = src.slice(start)
  assert.match(body, /bindings: async \(sessionId\) => bridgeFace\(\)\.bindings\(sessionId\)/)
})
