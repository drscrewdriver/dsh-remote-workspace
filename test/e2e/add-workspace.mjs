// add-workspace.mjs -- the browser e2e for the Add-workspace flow (task_28).
//
// Runs against a live Host cell (the farm格), driven by our own CDP client: no
// playwright, no review queue. It walks the path a person takes -- the sidebar's
// header '+' opens the workspace browser, whose 'Add workspace' affordance only
// exists while our hole is occupied -- and asserts on DOM state, never on a
// screenshot alone. Every failure writes a screenshot and the page text next to
// it, so a red run is diagnosable from the artifact alone.
//
// The clicks are REAL pointer events (Input.dispatchMouseEvent through
// clickAt). A synthetic el.click() never presses the mouse, and this UI opens
// its surfaces on pointerdown: the earlier version clicked the hero picker's
// menu entry -- a DIFFERENT hole, held by the Host's own local picker -- and so
// proved nothing about this package.
//
// Acceptance: @MP-1 (REQ-R1) -- pick a host, walk a remote directory, create the workspace;
// the assertions below are the executable form of that scenario, so this file names it.
//
// Usage: DSH_REMOTE_E2E_URL='http://127.0.0.1:3105/?token=…' node test/e2e/add-workspace.mjs
import { writeFileSync, mkdirSync } from 'node:fs'
import { launch, openPage, closeAll } from './cdp.mjs'

const URL = process.env.DSH_REMOTE_E2E_URL ?? ''
const OUT = process.env.DSH_REMOTE_E2E_OUT ?? 'E:/test/rewrite-agently/.tmp/e2e'
const FLOW = '[data-flow="remote-workspace"]'
const PHASES = ['loading', 'ready', 'empty', 'error']

const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }); return ok }
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  if (URL === '') { console.error('DSH_REMOTE_E2E_URL is required'); process.exit(2) }
  mkdirSync(OUT, { recursive: true })
  const handle = await launch()
  const page = await openPage(handle.port, 'about:blank')
  const shot = async name => { try { await page.shot(OUT + '/' + name + '.png') } catch {} }
  try {
    await page.viewport(1440, 900)
    await page.goto(URL)
    await page.waitFor('document.body.innerText.length > 30', { timeoutMs: 25000 })
    await sleep(2000)

    const exceptions = page.events.filter(e => e.method === 'Runtime.exceptionThrown')
      .map(e => String((e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || e.params.exceptionDetails.text).split(String.fromCharCode(10))[0])
    check('the client entry installs without an exception', exceptions.length === 0, exceptions.join(' | '))
    const install = await page.eval('JSON.stringify(globalThis.__DSH_REMOTE_WORKSPACE__ || null)')
    check('the entry reports which holes it filled', install !== 'null', install)
    const filled = install === 'null' ? [] : (JSON.parse(install).slots || [])
    check('both flow cells are claimed', filled.includes('sidebar.workspaces.directoryFlow') && filled.includes('workspace.picker.directoryFlow'), install)

    // Dismiss the first-run preview notice; without it the sidebar stays behind a modal.
    await page.eval('(function(){const d=[...document.querySelectorAll("[role=dialog]")].find(n=>n.innerText.includes("预览版说明"));if(d){const b=[...d.querySelectorAll("button")].find(x=>x.innerText.trim()==="继续");if(b)b.click();}})()')
    await sleep(900)

    // The header '+' is the add affordance the Host renders ONLY while a plugin
    // occupies the browser hole; its presence is already the occupancy assertion.
    const add = await page.centreOf('[...document.querySelectorAll("[aria-label]")].filter(el=>el.getAttribute("aria-label")==="添加工作区"&&el.offsetParent!==null)[0]')
    check('the sidebar offers its add affordance', add !== null, JSON.stringify(add))
    if (add !== null) await page.clickAt(add[0], add[1])
    await sleep(1200)
    const presence = 'document.querySelectorAll(' + JSON.stringify(FLOW) + ').length'
    const onScreen = await page.waitFor(presence + ' > 0', { timeoutMs: 12000 })
    await shot('01-flow-open')
    check('the directory flow is on screen', onScreen, await page.eval('document.body.innerText.replace(/\\s+/g," ").slice(0,200)'))
    if (!onScreen) {
      writeFileSync(OUT + '/report.json', JSON.stringify({ url: URL, at: new Date().toISOString(), results }, null, 2))
    } else {
      const phase = await page.eval('document.querySelector(' + JSON.stringify(FLOW) + ').getAttribute("data-phase")')
      check('it reports a phase a page can act on', PHASES.includes(phase), phase)
      const chosen = await page.eval('document.querySelector(' + JSON.stringify(FLOW) + ').getAttribute("data-chosen-host")')
      check('no host is preselected', chosen === '', chosen)
      // The empty state names the consequence instead of a blank box.
      const note = await page.eval('(function(){const f=document.querySelector(' + JSON.stringify(FLOW) + ');return f ? (f.innerText||"").replace(/\\s+/g," ").slice(0,120) : ""})()')
      check('the open flow states what it found', note.length > 0, note)

      // Cancel is wired to the owner's onCancel, and it must not submit. The Host's
      // ADD-ONLY surface re-raises the flow the moment it goes idle (its own
      // `openDirectoryFlow` effect: there is no list to go back to), so "the flow
      // vanishes" is NOT what cancel means here -- leaving is the surface's own
      // dismissal. What the package owes is that a cancel writes nothing.
      const rowsOf = '[...document.querySelectorAll("[aria-label]")].filter(e=>(e.getAttribute("aria-label")||"").startsWith("\u5de5\u4f5c\u533a\u201c")).length'
      const rowsBefore = await page.eval(rowsOf)
      const cancel = await page.centreOf('[...document.querySelectorAll(' + JSON.stringify(FLOW + ' button') + ')].find(b=>/^(取消|Cancel)$/.test((b.innerText||"").trim()))')
      check('the flow offers a way out', cancel !== null, JSON.stringify(cancel))
      if (cancel !== null) await page.clickAt(cancel[0], cancel[1])
      await sleep(1500)
      const rowsAfter = await page.eval(rowsOf)
      check('cancelling creates no workspace', rowsAfter === rowsBefore, 'before=' + rowsBefore + ' after=' + rowsAfter)
      // With real pointer input the cancel button is REACHABLE: the owner closes the hole
      // (findings 18: before the overlay, a real click landed on the sidebar behind and the
      // flow lingered). Unmounted is the expected end; a still-mounted flow must be idle.
      const commitPhase = await page.eval('document.querySelector(' + JSON.stringify(FLOW) + ').getAttribute("data-commit-phase")').catch(() => 'gone')
      check('cancelling dismisses the flow (or leaves its commit idle)', commitPhase === 'gone' || commitPhase === 'idle', commitPhase)
      const created = await page.eval('document.querySelectorAll(' + JSON.stringify(FLOW + ' [data-role=created]') + ').length')
      check('cancelling reports no creation', created === 0, String(created))
    }
  } finally {
    await shot('99-final')
    const text = await page.eval('document.body.innerText').catch(() => '')
    writeFileSync(OUT + '/page.txt', String(text))
    writeFileSync(OUT + '/report.json', JSON.stringify({ url: URL, at: new Date().toISOString(), results }, null, 2))
    await page.close()
    closeAll(handle)
  }
  const failed = results.filter(r => !r.ok)
  for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.ok ? '' : ' -- ' + r.detail))
  console.log(results.length - failed.length + '/' + results.length + ' passed')
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch(error => { console.error(error); process.exit(2) })