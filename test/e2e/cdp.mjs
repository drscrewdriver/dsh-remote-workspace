// cdp.mjs -- a minimal CDP driver: launch a headless Chrome, talk to one page target.
// Rules: no dependency, no playwright; every wait is bounded, and a failure always
// leaves a screenshot behind.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.DSH_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

export async function launch({ port = 0, profileDir = null } = {}) {
  const dir = profileDir ?? mkdtempSync(join(tmpdir(), 'dsh-e2e-'));
  const child = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=' + String(port), '--user-data-dir=' + dir,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--no-sandbox',
    '--disable-extensions', '--disable-background-networking', 'about:blank'
  ], { stdio: 'ignore' });
  const activePort = join(dir, 'DevToolsActivePort');
  const deadline = Date.now() + 20000;
  while (!existsSync(activePort)) {
    if (Date.now() > deadline) { child.kill(); throw new Error('chrome did not open a debugging port'); }
    await new Promise(r => setTimeout(r, 100));
  }
  const [actual] = readFileSync(activePort, 'utf8').split(String.fromCharCode(10));
  return { child, dir, port: Number(actual) };
}

export async function openPage(port, url) {
  const answer = await fetch('http://127.0.0.1:' + port + '/json/new?url=' + encodeURIComponent(url), { method: 'PUT' });
  if (!answer.ok) throw new Error('target create failed: ' + answer.status);
  const target = await answer.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('ws failed')); });
  let seq = 0;
  const waiting = new Map();
  const events = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method) {
      events.push(msg);
      if (events.length > 500) events.shift();
    }
    const seat = waiting.get(msg.id);
    if (!seat) return;
    waiting.delete(msg.id);
    if (msg.error) seat.reject(new Error(msg.error.message)); else seat.resolve(msg.result);
  };
  const send = (method, params = {}) => {
    const id = ++seq;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable').catch(() => undefined);
  const page = {
    send,
    events,
    async goto(next) { await send('Page.navigate', { url: next }); },
    async eval(expression) {
      const out = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (out.exceptionDetails) throw new Error('eval: ' + (out.exceptionDetails.exception?.description ?? out.exceptionDetails.text));
      return out.result.value;
    },
    async waitFor(expression, { timeoutMs = 15000, stepMs = 150 } = {}) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const seen = await page.eval(expression).catch(() => false);
        if (seen) return true;
        await new Promise(r => setTimeout(r, stepMs));
      }
      return false;
    },
    async shot(path) {
      const png = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path, Buffer.from(png.data, 'base64'));
      return path;
    },
    /** Resize the viewport so a desktop layout is what the page renders. */
    async viewport(width, height) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    },
    /** The centre of the first node matching `expr` (a JS expression), or null. */
    async centreOf(expr) {
      const raw = await page.eval(
        '(function(){const el=(' + expr + ');if(!el)return "";const r=el.getBoundingClientRect();'
        + 'if(r.width===0&&r.height===0)return "";return JSON.stringify([r.x+r.width/2,r.y+r.height/2])})()'
      ).catch(() => '');
      return raw ? JSON.parse(raw) : null;
    },
    /**
     * Click with REAL pointer input at a screen point. A synthetic
     * `el.click()` skips pointerdown/pointerup, and menus gated on those
     * never open: the e2e must press the mouse the way a person does.
     */
    async clickAt(x, y) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
      return true;
    },
    async close() { try { ws.close(); } catch {} }
  };
  return page;
}

export function closeAll(handle) {
  try { handle.child.kill(); } catch {}
  try { rmSync(handle.dir, { recursive: true, force: true }); } catch {}
}
