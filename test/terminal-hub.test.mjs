// terminal-hub.test.mjs -- the plugin's own fenced ssh terminal channel (v0.2 R5, B1).
//
// Covers: argv built only from an allow verdict (ssh -tt ... -- <host> + quoted root),
// the hub's cursor log / cap / input bounds / ownership / dispose, the real child
// adapter over a fake spawn, and the ANSI->plain folding of the terminal view.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { decideLauncher, shellWord, terminalSshArgv } from '../src/launcher-fence.ts'
import { createTerminalHub, TERMINAL_BUFFER_CHARS, TERMINAL_MAX_INPUT_CHARS } from '../src/terminal-hub.ts'
import { spawnTerminalChild } from '../src/terminal-spawn.ts'
import { plainTerminalText } from '../src/client/terminal-text.ts'

const HOME = 'C:/Users/u/.dsh'
const PLACEHOLDER = `${HOME}/remote-workspaces/w1/root`
const ALLOW = () => decideLauncher(
  { cwd: PLACEHOLDER, host: 'build-box' },
  { dshHome: HOME, bindings: [{ id: 'w1', host: 'build-box', root: "/data/it's proj", placeholder: PLACEHOLDER }] },
)

test('terminalSshArgv builds a PTY ssh argv only from an allow verdict, root quoted', () => {
  const verdict = ALLOW()
  assert.equal(verdict.ok, true)
  const argv = terminalSshArgv(verdict, 'ssh')
  assert.deepEqual(argv.slice(0, 10), ['ssh', '-tt', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'LogLevel=ERROR', '--', 'build-box'])
  assert.equal(argv.length, 11)
  assert.equal(argv[10], "cd -- '/data/it'\\''s proj' && exec \"${SHELL:-/bin/sh}\" -i")
})

test('a denied fence never builds argv', () => {
  const local = decideLauncher({ cwd: 'C:/Users/u/proj', host: 'build-box' }, { dshHome: HOME, bindings: [] })
  assert.equal(local.ok, false)
  assert.throws(() => terminalSshArgv(local))
  assert.throws(() => terminalSshArgv({ ok: false, code: 'not-bound', message: 'x' }))
  assert.throws(() => terminalSshArgv({ ok: true, host: 'h', root: '   ', argv: ['-t', '--', 'h'] }))
})

test('shellWord keeps one shell word with embedded quotes', () => {
  assert.equal(shellWord("/data/a b"), "'/data/a b'")
  assert.equal(shellWord("it's"), "'it'\\''s'")
})

function fakeChild() {
  const listeners = { data: [], exit: [] }
  return {
    spawned: 0, writes: [], killed: false,
    write(d) { this.writes.push(d) },
    kill() { this.killed = true },
    onData(l) { listeners.data.push(l) },
    onExit(l) { listeners.exit.push(l) },
    emitData(s) { for (const l of [...listeners.data]) l(s) },
    emitExit(c) { for (const l of [...listeners.exit]) l(c) },
  }
}

function hubWith(children) {
  let spawns = 0
  const hub = createTerminalHub({ spawn: (target) => { const c = fakeChild(); children.push(c); spawns += 1; return c } })
  return { hub, spawns: () => spawns }
}

test('open is one per session, polls stream by absolute cursor, exit is a value', async () => {
  const kids = []
  const { hub, spawns } = hubWith(kids)
  const first = hub.open({ sessionId: 's1', host: 'build-box', root: '/data/proj' })
  assert.equal(first.ok, true)
  assert.equal(first.value.id, 'term-1')
  assert.equal(first.value.alive, true)
  const again = hub.open({ sessionId: 's1', host: 'build-box', root: '/data/proj' })
  assert.equal(again.ok, true)
  assert.equal(again.value.id, 'term-1')
  assert.equal(spawns(), 1)
  const id = first.value.id
  let p = await hub.poll('s1', id, 0, 0)
  assert.deepEqual([p.value.data, p.value.cursor, p.value.alive], ['', 0, true])
  kids[0].emitData('$ ')
  p = await hub.poll('s1', id, 0, 0)
  assert.equal(p.value.data, '$ ')
  kids[0].emitData('pwd\r\n')
  p = await hub.poll('s1', id, 2, 0)
  assert.equal(p.value.data, 'pwd\r\n')
  assert.equal(p.value.cursor, 7)
  kids[0].emitExit(0)
  p = await hub.poll('s1', id, 2, 0)
  assert.equal(p.value.alive, false)
  assert.equal(p.value.exitCode, 0)
  const late = hub.input('s1', id, 'x')
  assert.equal(late.ok, false)
  assert.equal(late.code, 'exited')
})

test('poll waits for new output and wakes on data', async () => {
  const kids = []
  const { hub } = hubWith(kids)
  const { value } = hub.open({ sessionId: 's1', host: 'h', root: '/r' })
  const waiting = hub.poll('s1', value.id, 0, 5000)
  setTimeout(() => kids[0].emitData('later\n'), 20)
  const p = await waiting
  assert.equal(p.value.data, 'later\n')
  assert.equal(p.value.cursor, 6)
})

test('a reader behind the cap is told it dropped instead of being handed trimmed text', async () => {
  const kids = []
  const { hub } = hubWith(kids)
  const { value } = hub.open({ sessionId: 's1', host: 'h', root: '/r' })
  kids[0].emitData('a'.repeat(TERMINAL_BUFFER_CHARS + 10))
  let p = await hub.poll('s1', value.id, 0, 0)
  assert.equal(p.value.dropped, true)
  assert.equal(p.value.data.length, TERMINAL_BUFFER_CHARS)
  assert.equal(p.value.cursor, TERMINAL_BUFFER_CHARS + 10)
  p = await hub.poll('s1', value.id, 5, 0)
  assert.equal(p.value.dropped, true)
})

test('input is bounded data, ownership is checked, close kills the child', async () => {
  const kids = []
  const { hub } = hubWith(kids)
  const a = hub.open({ sessionId: 's1', host: 'h', root: '/r' }).value.id
  hub.open({ sessionId: 's2', host: 'h', root: '/r' })
  assert.equal(hub.input('s2', a, 'ls\n').code, 'not-yours')
  assert.equal(hub.input('s1', a, 42).code, 'bad-request')
  assert.equal(hub.input('s1', a, 'x'.repeat(TERMINAL_MAX_INPUT_CHARS + 1)).code, 'too-large')
  assert.equal(hub.input('s1', a, 'pwd\n').ok, true)
  assert.deepEqual(kids[0].writes, ['pwd\n'])
  assert.equal(hub.input('s1', 'term-999', 'x').code, 'unknown-terminal')
  assert.equal(hub.close('s2', a).code, 'not-yours')
  assert.equal(hub.close('s1', a).ok, true)
  assert.equal(kids[0].killed, true)
  const gone = await hub.poll('s1', a, 0, 0)
  assert.equal(gone.code, 'unknown-terminal')
})

test('dispose kills every live child and empties the hub', () => {
  const kids = []
  const { hub } = hubWith(kids)
  hub.open({ sessionId: 's1', host: 'h', root: '/r' })
  hub.open({ sessionId: 's2', host: 'h', root: '/r' })
  hub.dispose()
  assert.equal(kids.length, 2)
  assert.equal(kids.every((k) => k.killed), true)
  assert.equal(hub.live(), 0)
})

function fakeProcess() {
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const stdin = { writes: [], write(s) { this.writes.push(s) } }
  const proc = new EventEmitter()
  proc.stdout = stdout; proc.stderr = stderr; proc.stdin = stdin; proc.killed = false
  proc.kill = function () { this.killed = true }
  return proc
}

test('spawnTerminalChild runs the given argv and forwards both pipes and close', () => {
  const proc = fakeProcess()
  let seen = null
  const spawnImpl = (cmd, args, opts) => { seen = { cmd, args, opts }; return proc }
  const child = spawnTerminalChild(['ssh', '-tt', '--', 'build-box', 'remote'], { spawnImpl })
  assert.equal(seen.cmd, 'ssh')
  assert.deepEqual(seen.args, ['-tt', '--', 'build-box', 'remote'])
  assert.deepEqual(seen.opts.stdio, ['pipe', 'pipe', 'pipe'])
  const data = []
  const exits = []
  child.onData((c) => data.push(c))
  child.onExit((c) => exits.push(c))
  proc.stdout.emit('data', Buffer.from('out\n'))
  proc.stderr.emit('data', 'err\n')
  child.write('pwd\n')
  assert.deepEqual(proc.stdin.writes, ['pwd\n'])
  child.kill()
  assert.equal(proc.killed, true)
  proc.emit('close', 3)
  assert.equal(data.join(''), 'out\nerr\n')
  assert.deepEqual(exits, [3])
  child.onExit((c) => exits.push(c))
  assert.deepEqual(exits, [3, 3])
})

test('plainTerminalText folds ANSI, CR redraws, backspace and tabs', () => {
  const ESC = String.fromCharCode(27)
  const raw = ESC + ']0;title' + String.fromCharCode(7) + ESC + '[01;32mjoshua' + ESC + '[0m@box:~/rw-e2e$ pwd\r\n/home/joshua/rw-e2e\r\n'
  assert.equal(plainTerminalText(raw), 'joshua@box:~/rw-e2e$ pwd\n/home/joshua/rw-e2e\n')
  assert.equal(plainTerminalText('abc\rdef'), 'def')
  assert.equal(plainTerminalText('ab\bc'), 'ac')
  assert.equal(plainTerminalText('a\tb'), 'a       b')
})
