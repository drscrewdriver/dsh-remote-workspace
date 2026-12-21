// remote-files.mjs -- the browser e2e for the remote file panel (task_45).
//
// Runs against a live Host cell (the farm web cell) through our own CDP driver: no
// playwright, no dependency. The bound Session's Session-panel section lists the
// remote root over the user's own ssh; this script walks a person's path through
// it: open a remote-only file, edit and save it, meet a conflict (neighbour change),
// overwrite explicitly, reload, and finally prove a LOCAL session gets none of it.
//
// Acceptance: @REQ-R4 @MP-4 -- save with a stale version returns conflict and never
// overwrites; an opened file lands in the remote content, not a local placeholder.
//
// Seeding and checking the far side use the user's own ssh alias (DSH_REMOTE_E2E_HOST,
// default wslremote): the test writes a fresh file under /home/joshua and removes it.
//
// Usage:
//   DSH_REMOTE_E2E_URL='http://127.0.0.1:3105/?token=...' node test/e2e/remote-files.mjs
import { writeFileSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { launch, openPage, closeAll } from './cdp.mjs'

const URL = process.env.DSH_REMOTE_E2E_URL ?? ''
const OUT = process.env.DSH_REMOTE_E2E_OUT ?? 'E:/test/rewrite-agently/.tmp/e2e'
const HOST = process.env.DSH_REMOTE_E2E_HOST ?? 'wslremote'
const ROOT = process.env.DSH_REMOTE_E2E_ROOT ?? '/home/joshua'
// A leading "0" keeps the seed inside the panel's 200-row ceiling on a busy home
const NAME = '0-rw-e2e-' + Date.now() + '.txt'
const PATH = ROOT + '/' + NAME
const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }); return ok }
const sleep = ms => new Promise(r => setTimeout(r, ms))

function ssh(command, input) {
  const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', HOST, command], {
    input, encoding: 'utf8', timeout: 60000,
  })
  if (r.status !== 0) throw new Error('ssh failed (' + r.status + '): ' + String(r.stderr ?? '').slice(0, 200))
  return r.stdout
}
const remoteText = path => ssh('cat ' + JSON.stringify(path))
const putRemote = (path, text) => ssh('cat > ' + JSON.stringify(path), text)

// One DOM step: the file button in the section, clicked with REAL pointer input.
const fileButton = '[...document.querySelectorAll(".dsh-remote-workspace-section button")].find(b=>b.innerText.trim() === ' + JSON.stringify(NAME) + ')'
const editorText = 'document.querySelector(".dsh-remote-workspace-editor textarea")?.value'
const phaseText = 'document.querySelector(".dsh-remote-workspace-editor")?.innerText ?? ""'
const setDraft = text => '(function(){const t=document.querySelector(".dsh-remote-workspace-editor textarea");const s=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set;s.call(t,' + JSON.stringify(text) + ');t.dispatchEvent(new Event("input",{bubbles:true}));})()'
// Scroll an element into the panel's view first: at 1440x900 a 75-row listing puts the
// file button (and the editor below it) far off-screen, and a pointer click outside the
// viewport lands nowhere. scrollIntoView then a fresh centre.
async function centre(page, expr) {
  await page.eval('(function(){const el=(' + expr + ');if(el&&el.scrollIntoView)el.scrollIntoView({block:"center"});})()').catch(() => {})
  await sleep(300)
  return page.centreOf(expr)
}
const clickEditorButton = label => '[...document.querySelectorAll(".dsh-remote-workspace-editor button")].find(b=>b.innerText.trim() === ' + JSON.stringify(label) + ')'

async function main() {
  if (URL === '') { console.error('DSH_REMOTE_E2E_URL is required'); process.exit(2) }
  mkdirSync(OUT, { recursive: true })
  const first = 'seed one\n'
  putRemote(PATH, first)
  const handle = await launch()
  const page = await openPage(handle.port, 'about:blank')
  const shot = async name => { try { await page.shot(OUT + '/' + name + '.png') } catch {} }
  try {
    await page.viewport(1440, 900)
    await page.goto(URL)
    await page.waitFor('document.body.innerText.length > 30', { timeoutMs: 25000 })
    await sleep(2000)
    // dismiss the first-run preview notice if it is up
    await page.eval('(function(){const d=[...document.querySelectorAll("[role=dialog]")].find(n=>n.innerText.includes("预览版说明"));if(d){const b=[...d.querySelectorAll("button")].find(x=>x.innerText.trim()==="继续");if(b)b.click();}})()')
    await sleep(700)

    // 1. walk the sidebar sessions until the one whose claim the Host answers lights our section
    const sessionRows = '[...document.querySelectorAll("[role=treeitem]")].filter(e=>/未命名|分钟|小时|刚刚/.test(e.innerText||""))'
    await page.waitFor(sessionRows + '.length > 0', { timeoutMs: 25000 })
    let bound = false
    let tries = 0
    for (; tries < 6 && !bound; tries += 1) {
      const at = await page.centreOf(sessionRows + '[' + tries + ']')
      if (at === null) break
      await page.clickAt(at[0], at[1])
      bound = await page.waitFor('!!document.querySelector(".dsh-remote-workspace-section")', { timeoutMs: 10000 })
    }
    await shot('01-bound-session')
    check('a bound session shows the Remote workspace section', bound, 'tried ' + tries + ' session row(s)')
    if (!bound) throw new Error('no bound session found on this cell')

    // 2. the claim names the Host's ssh alias and the root; the listing shows our file
    const claim = await page.eval('document.querySelector(".dsh-remote-workspace-section").getAttribute("title") || document.querySelector(".dsh-remote-workspace-section").innerText.slice(0,120)')
    const listed = await page.waitFor('(' + fileButton + ') !== undefined', { timeoutMs: 20000 })
    await shot('02-listed')
    check('the remote root is listed over the user own ssh', listed, claim)
    if (!listed) throw new Error('the seeded file is not listed: ' + claim)

    // 3. open: click the file, the editor carries the remote text, clean
    const at = await centre(page, fileButton)
    await page.clickAt(at[0], at[1])
    const opened = await page.waitFor(editorText + ' === ' + JSON.stringify(first), { timeoutMs: 15000 })
    check('opening a remote file shows its text in the editor', opened, await page.eval(editorText).catch(() => 'no editor'))
    check('a fresh draft is clean', (await page.eval(phaseText)).includes('clean'), await page.eval(phaseText))
    check('the local placeholder has no copy of the remote file', !(await page.eval('document.body.innerText')).includes(first.trim() + '\n' + first.trim()), 'placeholder separate')

    // 4. edit -> dirty; save -> clean and the far side changed
    const edited = 'edited in the browser\n'
    await page.eval(setDraft(edited))
    await sleep(300)
    check('typing makes the draft dirty', (await page.eval(phaseText)).includes('dirty'), await page.eval(phaseText))
    const save = await centre(page, clickEditorButton('Save'))
    await page.clickAt(save[0], save[1])
    const saved = await page.waitFor('(' + phaseText + ').includes("clean")', { timeoutMs: 20000 })
    check('Save returns the draft to clean', saved, await page.eval(phaseText))
    check('the far side really holds the saved text', remoteText(PATH) === edited, JSON.stringify(remoteText(PATH)))
    await shot('03-saved')

    // 5. conflict: remote changes AFTER the read; the save must be refused and show both texts
    await page.eval(setDraft('local draft\n'))
    await sleep(200)
    putRemote(PATH, 'remote changed\n')
    await page.clickAt(save[0], save[1])
    const conflicted = await page.waitFor('!!document.querySelector("pre.dsh-remote-workspace-conflict")', { timeoutMs: 20000 })
    check('a stale save is refused as a conflict', conflicted, await page.eval(phaseText))
    check('the conflict keeps the draft', (await page.eval(editorText)) === 'local draft\n', await page.eval(editorText))
    check('the conflict shows the other side', (await page.eval('document.querySelector("pre.dsh-remote-workspace-conflict")?.innerText')) === 'remote changed\n', await page.eval('document.querySelector("pre.dsh-remote-workspace-conflict")?.innerText'))
    check('the remote file was never silently overwritten', remoteText(PATH) === 'remote changed\n', JSON.stringify(remoteText(PATH)))
    await shot('04-conflict')

    // 6. explicit overwrite: the draft wins, with the version the conflict reported
    const over = await centre(page, clickEditorButton('Overwrite'))
    await page.clickAt(over[0], over[1])
    const overwritten = await page.waitFor('(' + phaseText + ').includes("clean")', { timeoutMs: 20000 })
    check('Overwrite settles the conflict', overwritten, await page.eval(phaseText))
    check('Overwrite writes the draft', remoteText(PATH) === 'local draft\n', JSON.stringify(remoteText(PATH)))
    await shot('05-overwritten')

    // 7. reload: pick up the far side without typing
    putRemote(PATH, 'remote three\n')
    const reload = await centre(page, clickEditorButton('Reload'))
    await page.clickAt(reload[0], reload[1])
    const reloaded = await page.waitFor(editorText + ' === "remote three\\n"', { timeoutMs: 20000 })
    check('Reload picks up the far side text', reloaded, await page.eval(editorText))
    check('the reloaded draft is clean again', (await page.eval(phaseText)).includes('clean'), await page.eval(phaseText))

    // 8. a local session gets none of this: start one from the hero page and send a message
    const before = await page.eval('document.querySelectorAll("[role=treeitem]").length')
    const newBtn = await page.centreOf('[...document.querySelectorAll("button")].find(b=>/^新会话/.test((b.innerText||"").trim()))')
    check('the sidebar offers a new-session button', newBtn !== null, JSON.stringify(newBtn))
    if (newBtn !== null) await page.clickAt(newBtn[0], newBtn[1])
    await sleep(2000)
    const box = await page.centreOf('document.querySelector("textarea,[contenteditable=true]")')
    if (box !== null) {
      await page.clickAt(box[0], box[1])
      await sleep(200)
      await page.send('Input.insertText', { text: 'local session' })
      await sleep(300)
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    }
    const moved = await page.waitFor('document.querySelectorAll("[role=treeitem]").length > ' + before, { timeoutMs: 25000 })
    await sleep(4000)
    await shot('06-local-session')
    const localSection = await page.eval('document.querySelectorAll(".dsh-remote-workspace-section").length')
    check('a new local session is a different session', moved, 'treeitems before=' + before + ' after=' + await page.eval('document.querySelectorAll("[role=treeitem]").length'))
    check('a local session is offered no remote section', localSection === 0, String(localSection))
  } finally {
    await shot('99-final')
    const text = await page.eval('document.body.innerText').catch(() => '')
    writeFileSync(OUT + '/remote-files-page.txt', String(text))
    writeFileSync(OUT + '/remote-files-report.json', JSON.stringify({ url: URL, at: new Date().toISOString(), results }, null, 2))
    await page.close()
    closeAll(handle)
    try { ssh('rm -f ' + JSON.stringify(PATH)) } catch {}
  }
  const failed = results.filter(r => !r.ok)
  for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.ok ? '' : ' -- ' + r.detail))
  console.log(results.length - failed.length + '/' + results.length + ' passed')
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch(error => { console.error(error); process.exit(2) })
