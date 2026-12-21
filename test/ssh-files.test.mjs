// ssh-files.test.mjs -- the files adapter runs CONSTANT scripts, and never splices a path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { posixQuote, isUsableHost, sshArgv, sshAliasOf } from '../src/transport.ts'
import { createSshFilesAdapter, parseListing, LIST_SCRIPT, READ_SCRIPT, WRITE_SCRIPT } from '../src/ssh-files.ts'
import { Buffer } from 'node:buffer'
import { browse } from '../src/browse.ts'

const TAB = String.fromCharCode(9)
const NL = String.fromCharCode(10)

function runner(result) {
  const calls = []
  const run = async (spec) => {
    calls.push(spec)
    return typeof result === 'function' ? result(spec) : result
  }
  return { run, calls }
}

test('posixQuote: a quote inside a word is escaped, not dropped', () => {
  assert.equal(posixQuote('plain'), "'plain'")
  assert.equal(posixQuote("it's"), "'it'\\''s'")
  assert.equal(posixQuote('a b;c'), "'a b;c'")
})

test('isUsableHost: a name is a name, and a leading dash is not one', () => {
  assert.equal(isUsableHost('joshua@build-01'), true)
  assert.equal(isUsableHost('-oProxyCommand=calc'), false)
  assert.equal(isUsableHost('a b'), false)
  assert.equal(isUsableHost(''), false)
})

test('sshArgv: -- ends options, and the script travels quoted', () => {
  const argv = sshArgv({ host: 'h', script: 'echo hi', args: ['/data'] }, 'ssh')
  assert.equal(argv.indexOf('--'), 6)
  assert.equal(argv[7], 'h')
  assert.equal(argv[8], 'sh')
  assert.equal(argv[9], '-c')
  assert.equal(argv[10], "'echo hi'")
  assert.equal(argv[11], 'remote-workspace')
  assert.equal(argv[12], "'/data'")
})

test('a path that reads like a command stays one argument', () => {
  const argv = sshArgv({ host: 'h', script: 'true', args: ['/data/x; rm -rf ~'] })
  assert.equal(argv[12], "'/data/x; rm -rf ~'")
  assert.equal(LIST_SCRIPT.includes('rm -rf'), false)
  assert.equal(LIST_SCRIPT.includes('/data'), false)
})

test('a refused host never reaches spawn', () => {
  assert.throws(() => sshArgv({ host: '-oProxy=x', script: 'true' }), /refused/)
})

test('parseListing: type and name, and junk lines are skipped', () => {
  const text = ['d' + TAB + 'src', 'f' + TAB + 'README.md', 'l' + TAB + 'link', 'nonsense', ''].join(NL)
  assert.deepEqual(parseListing(text), [
    { name: 'src', isDir: true, isSymlink: false },
    { name: 'README.md', isDir: false, isSymlink: false },
    { name: 'link', isDir: false, isSymlink: true },
  ])
})

test('list: a real listing comes back as entries, with the caller signal forwarded', async () => {
  const fake = runner({ code: 0, stdout: 'd' + TAB + 'src' + NL, stderr: '', cancelled: false })
  const adapter = createSshFilesAdapter('h', { runner: fake.run })
  const controller = new AbortController()
  const listing = await adapter.list('/data', { signal: controller.signal })
  assert.deepEqual(listing, { isDir: true, isSymlink: false, entries: [{ name: 'src', isDir: true, isSymlink: false }] })
  assert.equal(fake.calls.length, 1)
  assert.equal(fake.calls[0].args[0], '/data')
  assert.equal(fake.calls[0].script, LIST_SCRIPT)
  assert.equal(fake.calls[0].signal, controller.signal)
})

test('list: a link is reported as a link, and a file as not-a-directory', async () => {
  const link = createSshFilesAdapter('h', { runner: runner({ code: 4, stdout: '', stderr: '', cancelled: false }).run })
  assert.deepEqual(await link.list('/data/link'), { isDir: false, isSymlink: true })
  const file = createSshFilesAdapter('h', { runner: runner({ code: 5, stdout: '', stderr: '', cancelled: false }).run })
  assert.deepEqual(await file.list('/data/README.md'), { isDir: false, isSymlink: false })
})

test('list: a wall keeps its own code -- vanished path, unknown failure, cancel', async () => {
  const gone = createSshFilesAdapter('h', { runner: runner({ code: 3, stdout: '', stderr: 'No such file', cancelled: false }).run })
  await assert.rejects(() => gone.list('/nope'), (error) => error.code === 'ENOENT')
  const broken = createSshFilesAdapter('h', { runner: runner({ code: 255, stdout: '', stderr: 'ssh: connect refused', cancelled: false }).run })
  await assert.rejects(() => broken.list('/data'), (error) => error.code === 'unavailable' && /connect refused/.test(error.message))
  const left = createSshFilesAdapter('h', { runner: runner({ code: 130, stdout: '', stderr: '', cancelled: true }).run })
  await assert.rejects(() => left.list('/data'), (error) => error.code === 'cancelled')
})

test('home: the far side decides, and a wall is not an empty string', async () => {
  const ok = createSshFilesAdapter('h', { runner: runner({ code: 0, stdout: '/home/joshua', stderr: '', cancelled: false }).run })
  assert.equal(await ok.home(), '/home/joshua')
  const bad = createSshFilesAdapter('h', { runner: runner({ code: 1, stdout: '', stderr: 'no shell', cancelled: false }).run })
  await assert.rejects(() => bad.home(), (error) => error.code === 'unavailable')
})

test('browse over the ssh adapter: a link is refused, a directory lists', async () => {
  const okRun = createSshFilesAdapter('h', { runner: runner({ code: 0, stdout: 'f' + TAB + 'a.txt' + NL, stderr: '', cancelled: false }).run })
  const listed = await browse(() => okRun, { host: 'h', path: '/data' })
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.entries.map((entry) => entry.name), ['a.txt'])
  const linkRun = createSshFilesAdapter('h', { runner: runner({ code: 4, stdout: '', stderr: '', cancelled: false }).run })
  const refused = await browse(() => linkRun, { host: 'h', path: '/data/link' })
  assert.equal(refused.ok, false)
  assert.equal(refused.code, 'refused')
})

test('read: the path is one positional argument, and the answer carries its version', async () => {
  const payload = Buffer.from('hello', 'utf8').toString('base64')
  const { run, calls } = runner({ code: 0, stdout: '1720000000:5' + NL + payload + NL, stderr: '', cancelled: false })
  const adapter = createSshFilesAdapter('h', { runner: run })
  const answer = await adapter.read('/data/a.txt')
  assert.equal(answer.version, '1720000000:5')
  assert.equal(Buffer.from(answer.bytes).toString('utf8'), 'hello')
  assert.deepEqual(calls[0].args, ['/data/a.txt'])
  // The script is the constant one: a path that reads like a command stays data.
  assert.equal(calls[0].script, READ_SCRIPT)
  assert.equal(calls[0].stdin, undefined)
})

test('read: a link and a directory are facts, not errors', async () => {
  const link = createSshFilesAdapter('h', { runner: runner({ code: 4, stdout: '', stderr: '', cancelled: false }).run })
  assert.deepEqual(await link.read('/d/l'), { isDir: false, isSymlink: true })
  const dir = createSshFilesAdapter('h', { runner: runner({ code: 6, stdout: '', stderr: '', cancelled: false }).run })
  assert.deepEqual(await dir.read('/d/sub'), { isDir: true, isSymlink: false })
})

test('read: a host that names no version is a wall, not a silent empty read', async () => {
  const adapter = createSshFilesAdapter('h', { runner: runner({ code: 0, stdout: NL + 'aGk=' + NL, stderr: '', cancelled: false }).run })
  await assert.rejects(() => adapter.read('/d/a.txt'), (error) => error.code === 'unavailable')
})

test('write: the version travels as its own argument and the bytes as stdin', async () => {
  const { run, calls } = runner({ code: 0, stdout: '1720000009:6' + NL, stderr: '', cancelled: false })
  const adapter = createSshFilesAdapter('h', { runner: run })
  const answer = await adapter.write('/data/a.txt', Buffer.from('hellO', 'utf8'), { version: '1720000000:5' })
  assert.equal(answer.version, '1720000009:6')
  assert.deepEqual(calls[0].args, ['/data/a.txt', '1720000000:5'])
  assert.equal(calls[0].script, WRITE_SCRIPT)
  assert.equal(Buffer.from(calls[0].stdin, 'base64').toString('utf8'), 'hellO')
})

test('write: a version mismatch is a conflict code, so nothing is overwritten', async () => {
  const adapter = createSshFilesAdapter('h', { runner: runner({ code: 9, stdout: '', stderr: '', cancelled: false }).run })
  await assert.rejects(
    () => adapter.write('/data/a.txt', Buffer.from('x', 'utf8'), { version: 'v1' }),
    (error) => error.code === 'conflict',
  )
})

test('write: the swap is a rename, and the constant script never interpolates the path', () => {
  assert.match(WRITE_SCRIPT, /mv -f \"\$out\" \"\$p\"/)
  assert.match(WRITE_SCRIPT, /if \[ \"\$cur\" != \"\$want\" \]; then exit 9; fi/)
  // The only expansion is the host's own temporary name: no caller text is ever evaluated.
  assert.equal(WRITE_SCRIPT.includes('eval'), false)
  assert.match(WRITE_SCRIPT, /\$\{p\}\.rw-\$\$/)
})

test('sshAliasOf: the Host handle names the ssh alias, and a bare alias is left alone', () => {
  // findings 22: a selection carries the exec-host handle `ssh-wslremote`; ssh resolves only
  // the user's `Host wslremote`. The negative control is dropping the strip: both rows that
  // start from a handle turn red, and no other change is needed.
  assert.equal(sshAliasOf('ssh-wslremote'), 'wslremote')
  assert.equal(sshAliasOf('wslremote'), 'wslremote')
  assert.equal(sshAliasOf('ssh-box-1.example@net'), 'box-1.example@net')
  assert.equal(sshAliasOf('  ssh-lab  '), 'lab')
})

test('sshAliasOf: nothing usable survives an empty handle, a bare prefix, or an option', () => {
  assert.equal(sshAliasOf('ssh-'), null)
  assert.equal(sshAliasOf(''), null)
  assert.equal(sshAliasOf('ssh--oProxyCommand=x'), null, 'stripping must not invent an option')
  assert.equal(sshAliasOf('-oProxyCommand=x'), null)
  assert.equal(sshAliasOf('a b'), null)
})
