/**
 * runners/farm.mjs -- the real matrix runner: it drives ONE farm cell over its own HTTP bridge,
 * then finishes the file steps against that cell's OWN binding document and a real ssh.
 *
 * What a headless cell can prove, it proves; what it cannot, it names. Two halves:
 *   1. doctor/create travel over POST /api/remote-workspace -- the same route the browser uses,
 *      so a green step means the plugin answered on a real Host, not that a fake agreed.
 *   2. bind/read/write cannot name a workspace by SESSION in a headless cell (no session route
 *      over plain HTTP), so they are driven where the authority actually lives: the cell's own
 *      bindings.json, parsed by this plugin's own parser, and one ssh round trip the plugin's
 *      own adapter performs. The far side is read back out of band, so a write is confirmed by
 *      the far side changing rather than by the write call saying it did.
 *
 * The session-scoped route itself stays unproven here and is named as such: the browser e2e
 * (task_52) is what creates a session.
 *
 *   DRS_MATRIX_FARM=<host farm dir> DRS_MATRIX_HOST=<ssh alias> node scripts/verify-matrix.mjs \
 *     --versions 0.3.0-rc.2 --runner ./scripts/runners/farm.mjs
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { REQUIRED_STEPS } from '../../src/matrix.ts'
import { BindingStore, sameRoot } from '../../src/bindings.ts'
import { readFile as readBound, writeFile as writeBound } from '../../src/files.ts'
import { createSshFilesAdapter } from '../../src/ssh-files.ts'
import { createSshRunner } from '../../src/transport.ts'

const ROUTE = '/api/remote-workspace'

/** What a headless cell still cannot prove, printed verbatim. */
export const SESSION_WALL =
  'the session-scoped route stays unproven here: a headless farm cell has no session route over plain HTTP'

/** The file the read/write steps use, relative to the binding root. */
export const PROBE = '.dsh-matrix-probe.txt'

/** The token the Host prints once per boot: `http://127.0.0.1:<port>/?token=<token>`. */
export function tokenOf(startLog) {
  const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(String(startLog))
  return match ? match[1] : ''
}

/** Every step named and unrun, so a version cannot enter `verified` on a guess. */
export function refused(detail) {
  return REQUIRED_STEPS.map((name) => ({ name, ok: false, detail }))
}

/** Quote one shell word for the far side, so a path with a space is still one argument. */
function shq(value) {
  return "'" + String(value).split("'").join("'\\''") + "'"
}

/**
 * @param options - overrides for tests: {fetch, farm, host, cellsDir, root, store, files, ssh}.
 */
export function createRunner(options = {}) {
  const fetchFn = options.fetch ?? globalThis.fetch
  const farm = options.farm ?? process.env.DRS_MATRIX_FARM ?? ''
  const cellsDir = options.cellsDir ?? (farm ? resolve(farm, 'cells') : '')
  const host = options.host ?? process.env.DRS_MATRIX_HOST ?? 'wslremote'
  const ssh = options.ssh ?? createSshRunner()
  const files = options.files ?? { read: readBound, write: writeBound }
  const openStore = options.store ?? ((dshHome) => new BindingStore({ dshHome }))

  /** Read one cell: its port, its boot token, and the DSH_HOME the Host itself wrote into. */
  function openCell(version) {
    if (!cellsDir) throw new Error('DRS_MATRIX_FARM is unset: no host farm to start this version in')
    const dir = resolve(cellsDir, String(version))
    if (!existsSync(dir)) throw new Error(`no farm cell for ${version}: ${dir} is not there`)
    const startLog = existsSync(resolve(dir, 'start.log')) ? readFileSync(resolve(dir, 'start.log'), 'utf8') : ''
    const token = tokenOf(startLog)
    const pidFile = existsSync(resolve(dir, 'pid.json')) ? readFileSync(resolve(dir, 'pid.json'), 'utf8') : ''
    let port = 0
    try { port = Number(JSON.parse(pidFile).port) || 0 } catch { port = 0 }
    if (!token) throw new Error(`cell ${version} never printed a boot token: it did not come up`)
    if (!port) throw new Error(`cell ${version} has no port on record: it did not come up`)
    return { base: `http://127.0.0.1:${port}`, token, version, home: resolve(dir, 'sandbox/home') }
  }

  async function login(cell) {
    const res = await fetchFn(`${cell.base}/?token=${cell.token}`, { redirect: 'manual' })
    const raw = res.headers.get('set-cookie') ?? ''
    const cookie = raw.split(';')[0].trim()
    if (res.status !== 303 || !cookie) {
      throw new Error(`cell ${cell.version} refused the token gate: status ${res.status}`)
    }
    return cookie
  }

  async function post(cell, cookie, body) {
    const res = await fetchFn(`${cell.base}${ROUTE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(body),
    })
    if (res.status !== 200) throw new Error(`cell ${cell.version} answered ${res.status} for ${body.op}`)
    return await res.json()
  }

  /** The workspace the create step made, found the way the plugin itself finds it. */
  async function boundOf(cell, root) {
    const store = openStore(cell.home)
    const bindings = await store.list()
    return { store, binding: bindings.find((row) => row.host === host && sameRoot(row.root, root)) ?? null }
  }

  /** Place the probe on the far side, out of band, so a later read has something only it has. */
  async function placeProbe(cell, root, text) {
    const script = `mkdir -p ${shq(root)} && printf %s ${shq(text)} > ${shq(root + '/' + PROBE)}`
    const result = await ssh({ host, script })
    if (result.cancelled === true || result.code !== 0) {
      throw new Error(`could not place the probe on the far side: exit ${result.code}`)
    }
  }

  async function readFarSide(root) {
    const result = await ssh({ host, script: `cat ${shq(root + '/' + PROBE)} 2>/dev/null` })
    return result.code === 0 ? String(result.stdout ?? '') : ''
  }

  return {
    async run(row) {
      let cell
      let cookie
      try {
        cell = openCell(row.version)
        cookie = await login(cell)
      } catch (error) {
        return refused(error instanceof Error ? error.message : String(error))
      }
      const root = options.root ?? `/tmp/rw-matrix-${row.version}`
      const steps = []
      const hosts = await post(cell, cookie, { op: 'listHosts' }).catch((error) => ({ ok: false, message: String(error) }))
      steps.push({
        name: 'doctor',
        ok: hosts.ok === true && hosts.value !== undefined,
        detail: hosts.ok === true
          ? `the plugin answered listHosts on the Host's own bridge (cell ${cell.version})`
          : `listHosts was refused: ${hosts.message ?? hosts.code ?? 'no envelope'}`,
      })
      const first = await post(cell, cookie, { op: 'create', host, root }).catch((error) => ({ ok: false, message: String(error) }))
      const again = first.ok === true
        ? await post(cell, cookie, { op: 'create', host, root }).catch((error) => ({ ok: false, message: String(error) }))
        : { ok: false, message: 'first create failed, so idempotency was not asked' }
      const id = first.ok === true && first.value && typeof first.value.id === 'string' ? first.value.id : ''
      const idempotent = again.ok === true && again.value && again.value.id === id && again.value.created === false
      steps.push({
        name: 'create',
        ok: id !== '' && idempotent,
        detail: id === ''
          ? `create ${host}:${root} failed: ${first.message ?? first.code ?? 'no envelope'}`
          : `create ${host}:${root} -> ${id}; the second create returned the same id with created:false (${idempotent})`,
      })

      const wall = []
      let binding = null
      try {
        const bound = await boundOf(cell, root)
        binding = bound.binding
      } catch (error) {
        wall.push(`the cell bindings could not be read: ${error instanceof Error ? error.message : String(error)}`)
      }
      const marker = binding ? join(String(binding.placeholder ?? ''), '.dsh-remote-workspace.json') : ''
      const placed = binding ? existsSync(marker) : false
      steps.push({
        name: 'bind',
        ok: binding !== null && placed,
        detail: binding === null
          ? (wall[0] ?? `the cell's own bindings.json names no workspace at ${host}:${root}`)
          : `the cell's own bindings.json parsed; workspace ${binding.id} at ${binding.root}, placeholder marker ${placed ? 'present' : 'missing'}`,
      })

      const adapter = binding === null ? null : createSshFilesAdapter(host)
      let readVersion = ''
      const probe = 'only-the-far-side-has-this-' + row.version
      let readOk = false
      let readDetail = binding === null ? 'no binding to read through' : ''
      if (binding !== null) {
        try {
          await placeProbe(cell, binding.root, probe)
          const result = await files.read(adapter, { host, root: binding.root, path: String(binding.root) + '/' + PROBE })
          readOk = result.ok === true && typeof result.version === 'string' && result.version !== '' && String(result.text ?? '') === probe
          readVersion = readOk ? result.version : ''
          readDetail = result.ok === true
            ? `read ${binding.root}/${PROBE} through the plugin's own ssh adapter (${String(result.text ?? '').length} chars, version ${String(result.version ?? '').slice(0, 12)})`
            : `read refused: ${result.code ?? 'no code'} ${result.message ?? ''}`.trim()
        } catch (error) {
          readDetail = `the read could not be driven: ${error instanceof Error ? error.message : String(error)}`
        }
      }
      steps.push({ name: 'read', ok: readOk, detail: readDetail })

      const written = `written by the matrix on ${row.version}`
      let writeOk = false
      let writeDetail = binding === null || readVersion === '' ? 'not run: the read step never produced a version to save against' : ''
      if (binding !== null && readVersion !== '') {
        try {
          const result = await files.write(adapter, {
            host, root: binding.root, path: String(binding.root) + '/' + PROBE, text: written, version: readVersion,
          })
          const farSide = await readFarSide(binding.root)
          writeOk = result.ok === true && farSide === written
          writeDetail = result.ok === true && farSide === written
            ? `save through the adapter landed, and the far side now reads back the same text (${farSide.length} chars)`
            : result.ok === true
              ? `the save answered ok, but the far side reads back ${farSide.length} chars: an unconfirmed save is not a pass`
              : `save refused: ${result.code ?? 'no code'} ${result.message ?? ''}`.trim()
        } catch (error) {
          writeDetail = `the save could not be driven: ${error instanceof Error ? error.message : String(error)}`
        }
      }
      steps.push({ name: 'write', ok: writeOk, detail: writeDetail })

      // One cell answers once per version; sort so the caller sees the canonical order.
      const order = new Map(REQUIRED_STEPS.map((name, index) => [name, index]))
      return steps.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0))
    },
  }
}
