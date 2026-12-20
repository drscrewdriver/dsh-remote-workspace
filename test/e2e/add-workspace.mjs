// add-workspace.mjs -- the browser e2e for the Add-workspace flow (task_28).
//
// Runs against a live Host cell (the farm格), driven by our own CDP client: no
// playwright, no review queue. It walks the documented path (open the workspace
// switcher -> 'Add workspace' -> the directory flow) and asserts on DOM state,
// never on a screenshot alone. Every failure writes a screenshot and the page
// text next to it, so a red run is diagnosable from the artifact alone.
//
// Usage: DSH_REMOTE_E2E_URL='http://127.0.0.1:3105/?token=…' node test/e2e/add-workspace.mjs
import { writeFileSync, mkdirSync } from 'node:fs'
import { launch, openPage, closeAll } from './cdp.mjs'

const URL = process.env.DSH_REMOTE_E2E_URL ?? ''
const OUT = process.env.DSH_REMOTE_E2E_OUT ?? 'E:/test/rewrite-agently/.tmp/e2e'
const FLOW = '[data-flow="remote-workspace"]'

const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }); return ok }

async function main() {
  if (URL === '') { console.error('DSH_REMOTE_E2E_URL is required'); process.exit(2) }
  mkdirSync(OUT, { recursive: true })
  const handle = await launch()
  const page = await openPage(handle.port, 'about:blank')
  const shot = async (name) => { try { await page.shot(OUT + '/' + name + '.png') } catch {} }
  try {
    await page.goto(URL)
    await page.waitFor('document.body.innerText.length > 30', { timeoutMs: 25000 })
    await new Promise(r => setTimeout(r, 2000))

    const exceptions = page.events.filter(e => e.method === 'Runtime.exceptionThrown')
      .map(e => String((e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || e.params.exceptionDetails.text).split(String.fromCharCode(10))[0])
    check('the client entry installs without an exception', exceptions.length === 0, exceptions.join(' | '))
    const install = await page.eval('JSON.stringify(globalThis.__DSH_REMOTE_WORKSPACE__ || null)')
    check('the entry reports which holes it filled', install !== 'null', install)
    const filled = install === 'null' ? [] : (JSON.parse(install).slots || [])
    check('both flow cells are claimed', filled.includes('sidebar.workspaces.directoryFlow') && filled.includes('workspace.picker.directoryFlow'), install)

    // Dismiss the two first-run dialogs the Host shows (preview notice, then sign-in).
    await page.eval('(function(){const d=[...document.querySelectorAll("[role=dialog]")].find(n=>n.innerText.includes("预览版说明"));if(d){const b=[...d.querySelectorAll("button")].find(x=>x.innerText.trim()==="继续");if(b)b.click();}})()')
    await new Promise(r => setTimeout(r, 900))

    const blocked = await page.eval('JSON.stringify([...document.querySelectorAll("[role=dialog]")].map(n=>(n.innerText||"").replace(/\s+/g," ").slice(0,40)))')
    await shot('01-after-first-run')

    // Open the workspace switcher, then pick 'Add workspace'.''
    const opened = await page.eval('(function(){const b=[...document.querySelectorAll("[aria-label]")].filter(el=>el.getAttribute("aria-label")==="选择工作区"&&el.offsetParent!==null);if(!b.length)return "missing";b[0].click();return "clicked";})()')
    check('the workspace switcher opens', opened === 'clicked', opened)
    await new Promise(r => setTimeout(r, 900))
    const picked = await page.eval('(function(){const it=[...document.querySelectorAll("[role=menuitem]")].find(n=>(n.innerText||"").includes("添加工作区"));if(!it)return "missing";it.click();return "clicked";})()')
    check("the switcher offers 'Add workspace'", picked === 'clicked', picked)
    await new Promise(r => setTimeout(r, 2500))

    const flows = await page.eval("JSON.stringify([...document.querySelectorAll('[data-flow]')].map(n=>n.getAttribute('data-flow')+':'+n.getAttribute('data-phase')))")
    const phases = JSON.parse(flows)
    check('the directory flow is on screen', phases.length > 0, 'dialogs=' + blocked + ' phases=' + flows)
    await page.shot('02-flow')
    if (phases.length > 0) {
      check('it starts on the host step, never preselected', phases[0] === 'hosts', phases[0])
    }
    writeFileSync(OUT + '/report.json', JSON.stringify({ url: URL, at: new Date().toISOString(), results }, null, 2))
  } finally {
    await shot('99-final')
    const text = await page.eval('document.body.innerText').catch(() => '')
    writeFileSync(OUT + '/page.txt', String(text))
    await page.close()
    closeAll(handle)
  }
  const failed = results.filter(r => !r.ok)
  for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.ok ? '' : ' -- ' + r.detail))
  console.log(results.length - failed.length + '/' + results.length + ' passed')
  process.exit(failed.length === 0 ? 0 : 1)
}

await main()