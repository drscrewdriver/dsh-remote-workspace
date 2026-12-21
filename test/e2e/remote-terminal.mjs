// remote-terminal.mjs -- the browser e2e for the plugin's own remote terminal (task_57, @MP-5).
//
// Runs against a live farm cell (DSH_REMOTE_E2E_URL, bound session already on the cell):
//   - a bound session shows the plugin's Terminal button; opening it starts the fenced
//     ssh PTY child and `pwd` prints the bound remote root (not the local placeholder);
//   - the terminal is OUR surface: no host terminal-controller/新建终端 is involved;
//   - a local/unbound session renders no section, no Terminal button and no terminal;
//   - injecting a foreign session id is refused (not-bound), no child is spawned.
import { writeFileSync, mkdirSync } from 'node:fs'
import { launch, openPage, closeAll } from './cdp.mjs'

const URL = process.env.DSH_REMOTE_E2E_URL ?? ''
const OUT = process.env.DSH_REMOTE_E2E_OUT ?? 'E:/test/rewrite-agently/.tmp/e2e'
const EXPECT = process.env.DSH_REMOTE_E2E_PWD ?? '/home/joshua/rw-e2e'
const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }); return ok }
const sleep = ms => new Promise(r => setTimeout(r, ms))

const section = '.dsh-remote-workspace-section'
const termButton = '[...document.querySelectorAll("' + section + ' button")].find(b => b.innerText.trim() === "Terminal")'
const outText = 'document.querySelector(".dsh-remote-terminal-output")?.innerText ?? ""'
const setInput = text => '(function(){const i=document.querySelector(".dsh-remote-terminal-input");const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;s.call(i,' + JSON.stringify(text) + ');i.dispatchEvent(new Event("input",{bubbles:true}));})()'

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
    await page.eval('(function(){const d=[...document.querySelectorAll("[role=dialog]")].find(n=>n.innerText.includes("预览版说明"));if(d){const b=[...d.querySelectorAll("button")].find(x=>x.innerText.trim()==="继续");if(b)b.click();}})()')
    await sleep(700)
    // 0. the session the page lands on is a LOCAL session: the plugin's section, its
    // Terminal button and its terminal view are all absent -- the built-in local
    // terminal surface is the only one on that session.
    const localState = await page.eval('JSON.stringify({section: !!document.querySelector("' + section + '"), terminal: !!document.querySelector(".dsh-remote-terminal"), button: [...document.querySelectorAll("button")].some(b => b.innerText.trim() === "Terminal")})')
    let localParsed = null; try { localParsed = JSON.parse(localState) } catch {}
    check('a local session shows no remote workspace section', localParsed?.section === false, localState)
    check('a local session renders no remote terminal (local terminal untouched)', localParsed?.terminal === false && localParsed?.button === false, localState)
    const sessionRows = '[...document.querySelectorAll("[role=treeitem]")].filter(e=>/未命名|分钟|小时|刚刚/.test(e.innerText||""))'
    await page.waitFor(sessionRows + '.length > 0', { timeoutMs: 25000 })

    // 1. inject: a session id that is not bound cannot open a terminal (no child spawned).
    const injected = await page.eval('fetch("/api/remote-workspace",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({op:"terminalOpen",sessionId:"session-not-bound-e2e"})}).then(r=>r.text()).catch(e=>String(e))')
    let injectedReply = null
    try { injectedReply = JSON.parse(injected) } catch {}
    check('terminalOpen for an unbound session is refused (not-bound)', injectedReply?.ok === false && injectedReply?.code === 'not-bound', injected)

    // 2. walk the sidebar until the bound session lights our section
    let bound = false, boundIndex = -1
    // A cold cell must load a session log once before the claim answers; two passes
    // over the rows with a real pointer click make that warm-up honest.
    for (let pass = 0; pass < 2 && !bound; pass += 1) {
      for (let i = 0; i < 8 && !bound; i += 1) {
        await page.eval('(function(){const el=(' + sessionRows + ')' + '[' + i + '];if(el&&el.scrollIntoView)el.scrollIntoView({block:"nearest"});})()').catch(() => {})
        await sleep(120)
        const at = await page.centreOf('(' + sessionRows + ')[' + i + ']')
        if (at === null) continue
        await page.clickAt(at[0], at[1])
        bound = await page.waitFor('!!document.querySelector("' + section + '")', { timeoutMs: 9000 })
        if (bound) boundIndex = i
      }
    }
    await shot('01-bound')
    if (!check('a bound session shows our section with a Terminal button', bound, 'row ' + boundIndex)) throw new Error('no bound session on this cell')
    const hasButton = await page.waitFor('(' + termButton + ') !== undefined', { timeoutMs: 15000 })
    if (!check('the section exposes the plugin Terminal button', hasButton, await page.eval('document.querySelector("' + section + '")?.innerText?.slice(0,160) ?? ""'))) throw new Error('no Terminal button')

    // 3. open: the plugin's own terminal appears and reports live
    const btn = await page.centreOf(termButton)
    await page.eval('(' + termButton + ').scrollIntoView({block:"center"})')
    await sleep(200)
    const btn2 = await page.centreOf(termButton)
    const at = btn2 ?? btn
    await page.clickAt(at[0], at[1])
    const live = await page.waitFor('!!document.querySelector(".dsh-remote-terminal-status") && document.querySelector(".dsh-remote-terminal-status").getAttribute("data-phase") === "live"', { timeoutMs: 25000 })
    await shot('02-live')
    if (!check('the plugin ssh terminal opens (data-phase=live)', live, await page.eval('document.querySelector(".dsh-remote-terminal-status")?.innerText ?? "no terminal"'))) {
      const status = await page.eval('document.querySelector(".dsh-remote-terminal-status")?.innerText ?? ""')
      throw new Error('terminal did not open: ' + status)
    }
    // the child is an ssh to the bound host, not the host's terminal-controller surface
    const surface = await page.eval('document.querySelector(".dsh-remote-terminal-status")?.innerText ?? ""')
    check('the terminal header names the bound host and root', surface.includes(EXPECT), surface)

    // 4. type pwd: the remote PTY answers from the bound root, not a local directory
    await sleep(800)
    const before = await page.eval(outText)
    await page.eval(setInput('pwd'))
    await sleep(200)
    const send = await page.centreOf('[...document.querySelectorAll(".dsh-remote-terminal-form button")].find(b => b.innerText.trim() === "发送")')
    if (send === null) throw new Error('no send button')
    await page.eval('(function(){const f=document.querySelector(".dsh-remote-terminal-form");if(f&&f.requestSubmit)f.requestSubmit();})()')
    const okPwd = await page.waitFor('(' + outText + ').includes(' + JSON.stringify(EXPECT) + ')', { timeoutMs: 15000 })
    await shot('03-pwd')
    const after = await page.eval(outText)
    check('pwd prints the bound remote root ' + EXPECT, okPwd && after.includes(EXPECT), after.slice(-300))
    check('the terminal output came from the remote PTY (grew after input)', after.length > before.length, 'before=' + before.length + ' after=' + after.length)

    // 5. close the terminal: child stops, view disappears, section stays
    const closeBtn = await page.centreOf('document.querySelector(".dsh-remote-terminal-close")')
    await page.clickAt(closeBtn[0], closeBtn[1])
    const closed = await page.waitFor('!document.querySelector(".dsh-remote-terminal")', { timeoutMs: 8000 })
    check('Close terminal removes the view', closed, '')

    // 7. a foreign terminal id cannot be polled/input even for the session id that owns none
    const foreign = await page.eval('fetch("/api/remote-workspace",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({op:"terminalPoll",sessionId:"session-not-bound-e2e",id:"term-1",cursor:0,waitMs:0})}).then(r=>r.text()).catch(e=>String(e))')
    let fr = null; try { fr = JSON.parse(foreign) } catch {}
    check('terminalPoll with a non-claiming session is refused (not-bound)', fr?.ok === false && fr?.code === 'not-bound', foreign)
  } finally {
    await page.close(); closeAll(handle)
  }
  const failed = results.filter(r => !r.ok)
  for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.detail ? ' — ' + String(r.detail).replace(/\s+/g, ' ').slice(0, 220) : ''))
  writeFileSync(OUT + '/remote-terminal-result.json', JSON.stringify({ at: new Date().toISOString(), results }, null, 1))
  console.log(results.length - failed.length + '/' + results.length + ' passed')
  process.exit(failed.length === 0 ? 0 : 1)
}
main().catch(e => { console.error('FAIL remote-terminal e2e:', e?.stack || e); process.exit(1) })
