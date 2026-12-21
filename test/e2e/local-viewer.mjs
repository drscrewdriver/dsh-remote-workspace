// local-viewer.mjs -- task_44 A/B: a LOCAL session keeps the built-in file tree, preview
// and search, and after the package is removed from the cell they still work with no
// residue. Runs against the live farm web cell with our own CDP client.
//
// Usage (installed):  DSH_REMOTE_E2E_PHASE=installed node test/e2e/local-viewer.mjs
// Usage (removed):    DSH_REMOTE_E2E_PHASE=removed   node test/e2e/local-viewer.mjs
// The URL comes from DSH_REMOTE_E2E_URL or the cell start.log (last token=...).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { launch, openPage, closeAll } from './cdp.mjs'
const PHASE = process.env.DSH_REMOTE_E2E_PHASE ?? 'installed'
const OUT = process.env.DSH_REMOTE_E2E_OUT ?? 'E:/test/rewrite-agently/.tmp/e2e'
const LOG = process.env.DSH_REMOTE_E2E_LOG ?? 'E:/test/rewrite-agently-external/_host-farm/cells/0.3.0-rc.4/start.log'
const ROOT = process.env.DSH_REMOTE_E2E_ROOT ?? 'E:/test/rewrite-agently-external/_host-farm/cells/0.3.0-rc.4/sandbox/home/remote-workspaces/ws-28924902-0a5f-46e0-ae3e-24913b7eaedf/root'
const PROBE = 'local-viewer-probe.txt'
const PROBE_TEXT = 'LOCAL VIEWER PROBE'
let URL = process.env.DSH_REMOTE_E2E_URL ?? ''
if (URL === '') {
  const log = readFileSync(LOG, 'utf8')
  const m = log.split('token=').slice(1).join('token=')
  const token = log.match(/token=([A-Za-z0-9_-]+)/g).pop().slice(6)
  URL = 'http://127.0.0.1:3105/?token=' + token
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail: String(detail ?? '') }); return ok }
async function main() {
  mkdirSync(OUT, { recursive: true })
  writeFileSync(ROOT + '/' + PROBE, PROBE_TEXT + String.fromCharCode(10))
  const h = await launch()
  const page = await openPage(h.port, 'about:blank')
  try {
    await page.viewport(1440, 900)
    await page.goto(URL)
    await sleep(8000)
    // 1. find and open a LOCAL session: a session row that shows no Remote workspace section
    const boxes = JSON.parse(await page.eval("JSON.stringify([...document.querySelectorAll('[role=treeitem]')].filter(e=>/未命名/.test(e.innerText||'')).map(e=>{const r=e.getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]}))"))
    let local = false
    for (const [x, y] of boxes) {
      await page.clickAt(x, y); await sleep(3500)
      const info = JSON.parse(await page.eval("JSON.stringify({sec:document.querySelectorAll('.dsh-remote-workspace-section').length, t:document.body.innerText.slice(0,1200)})"))
      if (info.sec === 0 && info.t.includes('本机')) { local = true; break }
    }
    check('a local session is openable (no Remote workspace section, shows 本机)', local)
    // 2. open the right sidebar -> 工作区文件
    const rb = await page.eval("(function(){const b=[...document.querySelectorAll('button')].find(e=>(e.getAttribute('aria-label')||'')==='打开右侧边栏');if(!b)return '';const r=b.getBoundingClientRect();return JSON.stringify([r.x+r.width/2,r.y+r.height/2])})()")
    if (rb !== '') { const p = JSON.parse(rb); await page.clickAt(p[0], p[1]); await sleep(1200) }
    const wf = await page.eval("(function(){const b=[...document.querySelectorAll('button')].find(e=>/工作区文件/.test(e.innerText||''));if(!b)return '';const r=b.getBoundingClientRect();return JSON.stringify([r.x+r.width/2,r.y+r.height/2])})()")
    check('the built-in workspace files entry is offered', wf !== '')
    if (wf !== '') { const p = JSON.parse(wf); await page.clickAt(p[0], p[1]); await sleep(2500) }
    const tree = await page.eval('document.body.innerText')
    check('the built-in file tree lists a local file', tree.includes(PROBE))
    // 3. built-in search finds it
    const sb = await page.eval("(function(){const b=[...document.querySelectorAll('button')].find(e=>((e.getAttribute('aria-label')||'')+(e.innerText||'')).includes('搜索文件'));if(!b)return '';const r=b.getBoundingClientRect();return JSON.stringify([r.x+r.width/2,r.y+r.height/2])})()")
    check('the built-in file search button is offered', sb !== '')
    if (sb !== '') { const p = JSON.parse(sb); await page.clickAt(p[0], p[1]); await sleep(800) }
    const si = await page.eval("(function(){const a=[...document.querySelectorAll('input')].filter(e=>e.type==='search'&&e.getBoundingClientRect().width>0);const e=a[a.length-1];if(!e)return '';const r=e.getBoundingClientRect();return JSON.stringify([r.x+r.width/2,r.y+r.height/2])})()")
    if (si !== '') { const p = JSON.parse(si); await page.clickAt(p[0], p[1]); await sleep(200); await page.send('Input.insertText', { text: 'local-viewer-probe' }); await sleep(2000) }
    const found = await page.eval('document.body.innerText')
    check('the built-in search answers with the local file', found.includes('1 个结果') && found.slice(found.indexOf('1 个结果')).includes(PROBE), si === '' ? 'no search field' : 'ok')
    // clear the query so the tree is back (Escape), then open the file: built-in preview
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await sleep(800)
    const fb = await page.eval("(function(){const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='local-viewer-probe.txt');if(!b)return '';const r=b.getBoundingClientRect();return JSON.stringify([r.x+r.width/2,r.y+r.height/2])})()")
    if (fb !== '') { const p = JSON.parse(fb); await page.clickAt(p[0], p[1]); await sleep(2000) }
    const pv = await page.eval('document.body.innerText')
    check('the built-in viewer previews the local file', pv.includes(PROBE_TEXT), pv.slice(-120))
    // 4. residue: the package's own faces must be present only in the installed phase
    const rep = await page.eval('typeof globalThis.__DSH_REMOTE_WORKSPACE__')
    const route = await page.eval('(async () => { try { const r = await fetch(' + JSON.stringify('/api/remote-workspace') + ', { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); return r.status + " " + (await r.text()).slice(0, 60) } catch (e) { return "throw " + e.message } })()')
    if (PHASE === 'installed') {
      check('installed: the client entry is on the page', rep === 'object', rep)
    } else {
      check('removed: no install report global is left', rep === 'undefined', rep)
      check('removed: the bridge route answers no envelope', String(route).indexOf('"ok"') === -1, route)
    }
    await page.shot(OUT + '/local-viewer-' + PHASE + '.png')
  } catch (error) {
    results.push({ name: 'harness', ok: false, detail: String(error && error.message) })
  } finally {
    try { writeFileSync(OUT + '/local-viewer-' + PHASE + '.json', JSON.stringify({ phase: PHASE, results }, null, 2)) } catch {}
    await page.close(); closeAll(h)
  }
  const failed = results.filter(r => !r.ok)
  for (const r of results) console.log((r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.ok ? '' : ' -- ' + r.detail))
  console.log((results.length - failed.length) + '/' + results.length + ' passed')
  process.exit(failed.length === 0 ? 0 : 1)
}
await main()
