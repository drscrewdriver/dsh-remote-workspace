/**
 * runners/farm.mjs -- the real matrix runner: it drives ONE farm cell over its own HTTP bridge.
 *
 * What a headless cell can prove, it proves; what it cannot, it names. The bridge (POST
 * /api/remote-workspace) is the same route the browser half uses, so a green step here means the
 * plugin answered on a real Host, not that a fake agreed.
 *
 * Three walls are named instead of guessed:
 *   1. no cell to talk to (no farm dir / no start.log / no port),
 *   2. a cell that is up but refuses the call (status or envelope),
 *   3. bind/read/write: those ops locate a workspace by SESSION, and a headless farm cell exposes
 *      no session route over plain HTTP -- the e2e client is what creates one (task_52).
 *
 *   DRS_MATRIX_FARM=<host farm dir> DRS_MATRIX_HOST=<ssh alias> node scripts/verify-matrix.mjs \
 *     --versions 0.3.0-rc.2 --runner ./scripts/runners/farm.mjs
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { REQUIRED_STEPS } from '../../src/matrix.ts'

const ROUTE = '/api/remote-workspace'

/** Why bind/read/write stay false on a headless cell -- one sentence, printed verbatim. */
export const SESSION_WALL =
  'not run: read/write name the SESSION that acts, and a headless farm cell exposes no session route over HTTP'

/** The token the Host prints once per boot: `http://127.0.0.1:<port>/?token=<token>`. */
export function tokenOf(startLog) {
  const match = /[?&]token=([A-Za-z0-9_-]+)/.exec(String(startLog))
  return match ? match[1] : ''
}

/** Every step named and unrun, so a version cannot enter `verified` on a guess. */
export function refused(detail) {
  return REQUIRED_STEPS.map((name) => ({ name, ok: false, detail }))
}

/**
 * @param options - overrides for tests: {fetch, farm, host, cellsDir, root}.
 */
export function createRunner(options = {}) {
  const fetchFn = options.fetch ?? globalThis.fetch
  const farm = options.farm ?? process.env.DRS_MATRIX_FARM ?? ''
  const cellsDir = options.cellsDir ?? (farm ? resolve(farm, 'cells') : '')
  const host = options.host ?? process.env.DRS_MATRIX_HOST ?? 'wslremote'

  /** Read one cell: its port and the boot token. Throws the reason, never a guess. */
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
    return { base: `http://127.0.0.1:${port}`, token, version }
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
      for (const name of REQUIRED_STEPS.filter((step) => step !== 'doctor' && step !== 'create')) {
        steps.push({ name, ok: false, detail: SESSION_WALL })
      }
      // One cell answers once per version; sort so the caller sees the canonical order.
      const order = new Map(REQUIRED_STEPS.map((name, index) => [name, index]))
      return steps.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0))
    },
  }
}