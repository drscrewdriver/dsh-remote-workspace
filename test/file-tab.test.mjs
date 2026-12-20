// file-tab.test.mjs -- the file-link tab: which addresses it claims, and how it is wired.
//
// The component is JSX, so the decisions are asserted against the model (no renderer) and
// the wiring against the two source files: the type registers on the host's own registry
// and the body registers on the host's own keyed seat, under this package's id.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BindingCache,
  FILE_TAB_ID,
  FILE_TAB_KIND,
  FILE_TAB_PATTERNS,
  FILE_TAB_PRIORITY,
  acceptsAddress,
  bindingIndex,
  claimOf,
  fileTabDefinition,
  tabTitle,
} from '../src/client/file-tab-model.ts'

const read = (spec, ext) => readFileSync(new URL(spec + ext, import.meta.url), 'utf8')

const ROWS = { sessions: [
  { sessionId: 's1', id: '', host: 'wsl', root: '/data/proj' },
  { sessionId: 's2', id: 'ws-2', host: 'box', root: '/srv/app' },
  { sessionId: '', id: 'ws-3', host: 'box', root: '/srv/third' },
  { sessionId: 's4', id: 'ws-4', host: '', root: '/srv/fourth' },
] }

test('bindingIndex reads both shapes the Host answers with, and drops half-written rows', () => {
  const fromEnvelope = bindingIndex(ROWS)
  assert.deepEqual([...fromEnvelope.keys()], ['s1', 's2'])
  assert.deepEqual(fromEnvelope.get('s1'), { id: '/data/proj', host: 'wsl', root: '/data/proj' })
  assert.deepEqual(fromEnvelope.get('s2'), { id: 'ws-2', host: 'box', root: '/srv/app' })
  assert.equal(bindingIndex([{ sessionId: 's5', host: 'box', root: '/x' }]).get('s5').id, '/x')
  assert.equal(bindingIndex(null).size, 0)
  assert.equal(bindingIndex([{}]).size, 0)
})

test('claimOf folds the path under the binding that owns the session', () => {
  const table = bindingIndex(ROWS)
  const claim = claimOf('dsh-resource://file/session/s1/notes/today.md', () => table)
  assert.deepEqual(claim, { id: '/data/proj', host: 'wsl', root: '/data/proj', path: '/data/proj/notes/today.md' })
  const withLine = claimOf('dsh-resource://file/session/s2/a.md?line=12', () => table)
  assert.equal(withLine.line, 12)
  assert.equal(claimOf('dsh-resource://file/session/s1/../../etc/passwd', () => table), undefined)
  assert.equal(claimOf('dsh-resource://file/session/s9/a.md', () => table), undefined)
})

test('the table claims NOTHING until the page has been told: the built-in viewer keeps it', () => {
  const cache = new BindingCache()
  assert.equal(acceptsAddress('dsh-resource://file/session/s1/a.md', () => cache.table()), false)
  cache.note(ROWS)
  assert.equal(acceptsAddress('dsh-resource://file/session/s1/a.md', () => cache.table()), true)
  // An absolute address names a host-side file: it is the built-in viewer's, always.
  assert.equal(acceptsAddress('dsh-resource://file/absolute/etc/hosts', () => cache.table()), false)
  assert.equal(acceptsAddress('sidebar://guide', () => cache.table()), false)
})

test('one narrower answer never drops a session the page already knew', () => {
  const cache = new BindingCache()
  cache.note(ROWS)
  cache.note({ sessions: [{ sessionId: 's7', id: 'ws-7', host: 'other', root: '/srv/seven' }] })
  const table = cache.table()
  assert.deepEqual([...table.keys()].sort(), ['s1', 's2', 's7'])
  assert.equal(acceptsAddress('dsh-resource://file/session/s1/a.md', () => table), true)
})

test('the chip names the file, and the line the link carried', () => {
  const table = bindingIndex(ROWS)
  assert.equal(tabTitle('dsh-resource://file/session/s2/notes/a.md', () => table), 'a.md')
  assert.equal(tabTitle('dsh-resource://file/session/s2/notes/a.md#L9', () => table), 'a.md:9')
  assert.equal(tabTitle('dsh-resource://file/absolute/etc/hosts', () => table), 'remote file')
})

test('the definition is this package own kind, extension band, session addresses only', () => {
  const table = bindingIndex(ROWS)
  const definition = fileTabDefinition(() => table)
  assert.equal(definition.id, FILE_TAB_ID)
  assert.equal(definition.kind, FILE_TAB_KIND)
  assert.notEqual(definition.kind, 'file', 'taking the built-in file kind over would hide the local viewer')
  assert.deepEqual(definition.patterns, [...FILE_TAB_PATTERNS])
  assert.equal(definition.patterns.every(p => p.startsWith('dsh-resource://file/session/')), true)
  assert.equal(definition.priority, FILE_TAB_PRIORITY)
  assert.equal(definition.canOpen('dsh-resource://file/session/s1/x.md'), true)
  assert.equal(definition.canOpen('dsh-resource://file/session/nope/x.md'), false)
  assert.equal(definition.title('dsh-resource://file/session/s1/x.md'), 'x.md')
})

test('apply() registers the type on the host registry and the body on the host seat', () => {
  const src = read('../src/client/index', '.ts')
  assert.match(src, /sidebarRightTabs/)
  assert.match(src, /fileTabDefinition\(bindingsOf\)/)
  assert.match(src, /'sidebar\.right\.pane\.tab'/)
  assert.match(src, /key: FILE_TAB_ID/)
  assert.match(src, /RemoteFileTab/)
  assert.match(src, /new BindingCache\(\)/)
  // The type registration is disposed with the rows: a disabled plugin leaves no tab type.
  assert.match(src, /const disposeType = installType\(\)/)
  assert.match(src, /disposeType\(\)/)
})

test('the body reads the seat address and claims through the model, never inline', () => {
  const src = read('../src/client/file-tab', '.tsx')
  assert.match(src, /claimOf\(address/)
  assert.match(src, /openRemote\(/)
  assert.equal(/binding\.root ===/.test(src), false, 'the component must not re-decide containment')
  assert.equal(/placeholder\/\^/.test(src), false, 'the placeholder rule lives in open-model')
})
