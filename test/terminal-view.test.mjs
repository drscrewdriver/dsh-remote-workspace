// terminal-view.test.mjs -- the plugin's own terminal surface (v0.2 R5, B1).
//
// The component is TSX, so these are source contracts over the files that decide it:
// the section opens the plugin's channel (not the host terminal), the view drives all
// four session-scoped ops, and no dependency was added for rendering.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const VIEW = '../src/client/terminal-view'
const TEXT = '../src/client/terminal-text'
const SECTION = '../src/client/panel-section'
const read = (spec, ext) => readFileSync(new URL(spec + ext, import.meta.url), 'utf8')

test('the view drives the plugin-owned channel: open, poll, input, close', () => {
  const src = read(VIEW, '.tsx')
  assert.match(src, /terminalOpen\(sessionId\)/)
  assert.match(src, /terminalPoll\(sessionId, live\.id, cursor, 1000\)/)
  assert.match(src, /terminalInput\(sessionId, current\.id, text\)/)
  assert.match(src, /terminalClose\(sessionId, current\.id\)/)
  assert.equal(/terminal-controller|terminalController|xterm/.test(src), false, 'no host terminal seam or third-party renderer')
  assert.match(read(TEXT, '.ts'), /export function plainTerminalText/)
})

test('the section exposes the terminal only for its own claimed session', () => {
  const section = read(SECTION, '.tsx')
  assert.match(section, /import \{ RemoteTerminalView \} from '\.\/terminal-view\.tsx'/)
  assert.match(section, /'Terminal'/)
  assert.match(section, /createElement\(RemoteTerminalView, \{/)
  // The button lives in the section built after the claim returned non-null, so a local
  // session (no section) never renders a Terminal button at all.
  assert.match(section, /if \(section === null\) return null/)
})

test('the bridge carries the four terminal ops on the one POST channel', () => {
  const bridge = read('../src/client/bridge', '.ts')
  for (const op of ['terminalOpen', 'terminalPoll', 'terminalInput', 'terminalClose']) {
    assert.match(bridge, new RegExp(op + ': \\(sessionId'), 'bridge method ' + op)
  }
  assert.match(bridge, /call\('terminalPoll', \{ sessionId, id, cursor,/)
})
