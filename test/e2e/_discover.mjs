import { launch, openPage, closeAll } from './cdp.mjs';
const URL = process.argv[2];
const handle = await launch();
const page = await openPage(handle.port, 'about:blank');
const say = (e) => { const p = e.params || {}; const t = p.entry ? (p.entry.text || '') : (p.args || []).map(a => a.value || a.description || '').join(' '); return String(t).slice(0, 300); };
try {
  await page.goto(URL);
  await page.waitFor('document.body.innerText.length > 30', { timeoutMs: 20000 });
  await new Promise(r => setTimeout(r, 2000));
  await page.eval('(function(){const d=[...document.querySelectorAll("[role=dialog]")].find(n=>n.innerText.includes("预览版说明"));if(d){const b=[...d.querySelectorAll("button")].find(x=>x.innerText.trim()==="继续");if(b)b.click();}})()');
  await new Promise(r => setTimeout(r, 800));
  await page.eval('(function(){const b=[...document.querySelectorAll("[aria-label]")].filter(el=>el.getAttribute("aria-label")==="选择工作区"&&el.offsetParent!==null);if(b.length)b[0].click();})()');
  await new Promise(r => setTimeout(r, 800));
  await page.eval('(function(){const it=[...document.querySelectorAll("[role=menuitem]")].find(n=>(n.innerText||"").includes("添加工作区"));if(it)it.click();})()');
  await new Promise(r => setTimeout(r, 3000));
  const msgs = page.events.filter(e => ['Log.entryAdded','Runtime.consoleAPICalled','Runtime.exceptionThrown'].includes(e.method)).map(say).filter(Boolean);
  console.log('CONSOLE', msgs.length);
  for (const m of msgs.slice(-12)) console.log('MSG', m);
  console.log('FLOWS', await page.eval('JSON.stringify([...document.querySelectorAll("[data-flow]")].length)'));
} catch (e) { console.log('ERR', String(e)); } finally { await page.close(); closeAll(handle); }