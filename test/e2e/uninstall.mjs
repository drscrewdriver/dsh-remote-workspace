// uninstall.mjs -- the uninstall half of task_52: after the package is removed
// from a Host cell, it must leave NOTHING behind -- no client entry, no bridge
// route, no global. Runs against a live cell driven by our own CDP client.
//
// Usage: DSH_REMOTE_E2E_URL='http://127.0.0.1:3105/?token=…' node test/e2e/uninstall.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { launch, openPage, closeAll } from './cdp.mjs'

const URL = process.env.DSH_REMOTE_E2E_URL ?? ''
const OUT = process.env.DSH_REMOTE_E2E_OUT ?? 'E:/test/rewrite-agently/.tmp/e2e'
const PKG = '@drscrewdriver/dsh-remote-workspace'
const PREFIX = '/api/remote-workspace/'
const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail: String(detail ?? '') }) ; return ok }
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  if (URL === '') { console.error('DSH_REMOTE_E2E_URL is required'); process.exit(2) }
  mkdirSync(OUT, { recursive: true })
  const handle = await launch()
  const page = await openPage(handle.port, 'about:blank')
  try {
    await page.viewport(1440, 900)
    await page.goto(URL)
    await page.waitFor('document.body.innerText.length > 30', { timeoutMs: 25000 })
    await sleep(1500)

    const boot = await page.eval('JSON.stringify((globalThis.__DSH_BOOT__ && __DSH_BOOT__.entries) || [])')
    check('the Host still boots without this package', boot !== 'null' && boot.length > 2, String(boot).slice(0, 160))
    check('no client entry of this package is shipped', String(boot).indexOf(PKG) === -1, String(boot).indexOf(PKG))
    const glob = await page.eval('typeof globalThis.__DSH_REMOTE_WORKSPACE__')
    check('the install report global is gone', glob === 'undefined', glob)
    const exc = page.events.filter(e => e.method === 'Runtime.exceptionThrown')
    check('booting a cell without this package raises nothing', exc.length === 0, exc.length)

    // The bridge must be absent too: an unauthenticated POST must not answer an envelope.
    const answer = await page.eval('(async () => { try { const r = await fetch(' + JSON.stringify(PREFIX + 'hosts') + ', { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); return r.status + " " + (await r.text()).slice(0, 80) } catch (e) { return "throw " + e.message } })()')
    check('the bridge route is not served any more', String(answer).indexOf('"ok"') === -1 && String(answer).indexOf('"op"') === -1, answer)
    await page.shot(OUT + '/uninstall-final.png')
  } catch (error) {
    results.push({ name: 'harness', ok: false, detail: String(error && error.message) })
    try { writeFileSync(OUT + '/uninstall-error.txt', String(error && error.stack)) } catch {}
  } finally {
    try { await closeAll() } catch {}
  }
  const failed = results.filter(r => !r.ok)
  for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.ok ? '' : ' -- ' + r.detail))
  console.log(failed.length === 0 ? results.length + '/' + results.length + ' passed' : failed.length + ' failed of ' + results.length)
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()
