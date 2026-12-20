// farm-runner.test.mjs -- the matrix runner proves what a cell can, and names what it cannot.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRunner, tokenOf, refused, SESSION_WALL } from '../scripts/runners/farm.mjs'

/** A cell that behaves: token gate, listHosts, idempotent create. `calls` records every request. */
function fakeCell(options = {}) {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, init })
    if (url.includes('token=')) {
      if (options.loginStatus && options.loginStatus !== 303) {
        return { status: options.loginStatus, headers: { get: () => '' } }
      }
      return { status: 303, headers: { get: () => 'dsh_session=abc; Path=/; HttpOnly' } }
    }
    if (options.callStatus && options.callStatus !== 200) {
      return { status: options.callStatus, headers: { get: () => '' }, json: async () => ({}) }
    }
    const body = JSON.parse(init.body)
    if (body.op === 'listHosts') return { status: 200, headers: { get: () => '' }, json: async () => ({ ok: true, op: 'listHosts', value: { hosts: [] } }) }
    if (body.op === 'create') {
      const second = calls.filter((call) => call.init.body && JSON.parse(call.init.body).op === 'create').length > 1
      return { status: 200, headers: { get: () => '' }, json: async () => ({ ok: true, op: 'create', value: { id: 'ws-1', created: !second } }) }
    }
    return { status: 200, headers: { get: () => '' }, json: async () => ({ ok: false, op: body.op, code: 'bad-op' }) }
  }
  return { fetch, calls }
}

function farmDir(version = '0.3.0-rc.2', startLog = 'dsh web: http://127.0.0.1:3199/?token=tok-1', port = 3199) {
  const dir = mkdtempSync(join(tmpdir(), 'farm-'))
  mkdirSync(join(dir, 'cells', version), { recursive: true })
  writeFileSync(join(dir, 'cells', version, 'start.log'), startLog)
  writeFileSync(join(dir, 'cells', version, 'pid.json'), JSON.stringify({ pid: 1, port }))
  return dir
}

test('tokenOf reads the one token a boot prints, and nothing when it printed none', () => {
  assert.equal(tokenOf('dsh web: http://127.0.0.1:3103/?token=abc-123_X'), 'abc-123_X')
  assert.equal(tokenOf('started, no url yet'), '')
})

test('a cell that answers proves doctor and create, and names why the file steps stopped', async () => {
  const cell = fakeCell()
  const runner = createRunner({ fetch: cell.fetch, farm: farmDir(), host: 'wslremote' })
  const steps = await runner.run({ version: '0.3.0-rc.2' })
  const by = Object.fromEntries(steps.map((step) => [step.name, step]))
  assert.equal(by.doctor.ok, true)
  assert.equal(by.create.ok, true)
  assert.match(by.create.detail, /created:false/)
  // No bindings document in this fake cell: the bind step says exactly that, and the file steps
  // refuse to run behind it rather than inventing a workspace.
  assert.equal(by.bind.ok, false)
  assert.match(by.bind.detail, /names no workspace at wslremote:\/tmp\/rw-matrix-0.3.0-rc.2/)
  assert.equal(by.read.ok, false)
  assert.equal(by.read.detail, 'no binding to read through')
  assert.equal(by.write.ok, false)
  assert.match(by.write.detail, /never produced a version/)
  assert.deepEqual(steps.map((step) => step.name), ['doctor', 'create', 'bind', 'read', 'write'])
})

/** A cell whose bindings document names the workspace, plus the fakes the file steps need. */
function boundCell() {
  const root = mkdtempSync(join(tmpdir(), 'bind-'))
  mkdirSync(join(root, 'root'), { recursive: true })
  writeFileSync(join(root, 'root', '.dsh-remote-workspace.json'), '{}')
  return {
    store: () => ({ list: async () => [{ id: 'ws-1', host: 'wslremote', root: '/tmp/rw-matrix-0.3.0-rc.2', title: '', placeholder: join(root, 'root'), createdAt: 'now' }] }),
    root,
  }
}

test('bind/read/write run against the cell own binding document, and a save is confirmed by the far side', async () => {
  const cell = fakeCell()
  const bound = boundCell()
  const probe = 'only-the-far-side-has-this-0.3.0-rc.2'
  const written = 'written by the matrix on 0.3.0-rc.2'
  const scripts = []
  const runner = createRunner({
    fetch: cell.fetch,
    farm: farmDir(),
    store: bound.store,
    files: {
      read: async (adapter, request) => ({ ok: true, text: probe, version: 'v-123', path: request.path }),
      write: async (adapter, request) => ({ ok: true, version: 'v-124', path: request.path, bytes: request.text.length }),
    },
    ssh: async (request) => {
      scripts.push(request.script)
      return { code: 0, stdout: scripts.length === 1 ? '' : written, stderr: '', cancelled: false }
    },
  })
  const steps = await runner.run({ version: '0.3.0-rc.2' })
  const by = Object.fromEntries(steps.map((step) => [step.name, step]))
  assert.equal(by.bind.ok, true)
  assert.match(by.bind.detail, /workspace ws-1 at \/tmp\/rw-matrix-0\.3\.0-rc\.2, placeholder marker present/)
  assert.equal(by.read.ok, true)
  assert.match(by.read.detail, /through the plugin's own ssh adapter/)
  assert.equal(by.write.ok, true)
  assert.match(by.write.detail, /the far side now reads back the same text/)
  assert.equal(steps.every((step) => step.ok), true)
})

test('a save the far side never saw is not a pass, even when the adapter answered ok', async () => {
  const cell = fakeCell()
  const bound = boundCell()
  const runner = createRunner({
    fetch: cell.fetch,
    farm: farmDir(),
    store: bound.store,
    files: {
      read: async () => ({ ok: true, text: 'only-the-far-side-has-this-0.3.0-rc.2', version: 'v-1' }),
      write: async () => ({ ok: true }),
    },
    ssh: async () => ({ code: 0, stdout: 'something else entirely', stderr: '', cancelled: false }),
  })
  const steps = await runner.run({ version: '0.3.0-rc.2' })
  const write = steps.find((step) => step.name === 'write')
  assert.equal(write.ok, false)
  assert.match(write.detail, /an unconfirmed save is not a pass/)
})

test('a placeholder without its marker is not a bound workspace', async () => {
  const cell = fakeCell()
  const bound = boundCell()
  const runner = createRunner({
    fetch: cell.fetch,
    farm: farmDir(),
    store: () => ({ list: async () => [{ id: 'ws-2', host: 'wslremote', root: '/tmp/rw-matrix-0.3.0-rc.2', title: '', placeholder: join(bound.root, 'missing'), createdAt: 'now' }] }),
    files: { read: async () => ({ ok: true }), write: async () => ({ ok: true }) },
    ssh: async () => ({ code: 0, stdout: '', stderr: '', cancelled: false }),
  })
  const steps = await runner.run({ version: '0.3.0-rc.2' })
  const bind = steps.find((step) => step.name === 'bind')
  assert.equal(bind.ok, false)
  assert.match(bind.detail, /placeholder marker missing/)
})

test('no farm directory: every step is refused with the reason, never quietly green', async () => {
  const runner = createRunner({ fetch: fakeCell().fetch, cellsDir: '' })
  const steps = await runner.run({ version: '0.3.0-rc.4' })
  assert.equal(steps.length, 5)
  assert.equal(steps.every((step) => step.ok === false), true)
  assert.match(steps[0].detail, /DRS_MATRIX_FARM is unset/)
})

test('a cell that never printed a token is a named wall, not an unverified pass', async () => {
  const runner = createRunner({ fetch: fakeCell().fetch, farm: farmDir('0.3.0-rc.4', 'no url yet') })
  const steps = await runner.run({ version: '0.3.0-rc.4' })
  assert.equal(steps.every((step) => step.ok === false), true)
  assert.match(steps[0].detail, /never printed a boot token/)
})

test('a cell that refuses the token gate names the status', async () => {
  const runner = createRunner({ fetch: fakeCell({ loginStatus: 200 }).fetch, farm: farmDir() })
  const steps = await runner.run({ version: '0.3.0-rc.2' })
  assert.match(steps[0].detail, /refused the token gate: status 200/)
})

test('a bridge that answers non-200 keeps create false and says which op failed', async () => {
  const cell = fakeCell({ callStatus: 500 })
  const runner = createRunner({ fetch: cell.fetch, farm: farmDir() })
  const steps = await runner.run({ version: '0.3.0-rc.2' })
  const create = steps.find((step) => step.name === 'create')
  assert.equal(create.ok, false)
  assert.match(create.detail, /failed: .*answered 500/)
})

test('refused() names every required step with one shared reason', () => {
  const steps = refused('because')
  assert.equal(steps.length, 5)
  assert.equal(steps.every((step) => step.ok === false && step.detail === 'because'), true)
})