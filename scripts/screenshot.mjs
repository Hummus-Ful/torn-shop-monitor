// Screenshots of the dev preview for release notes. No packages: drives a headless Chrome or
// Edge over the DevTools protocol (Node 22's built-in WebSocket).
//
// Start the preview server first (node scripts/serve.mjs), then:
//   node scripts/screenshot.mjs [options] step step ...
//
// Steps run in order:
//   click:<css selector>          click an element (buttons, tabs, checkboxes, the sidebar row)
//   waitfor:<css selector>        wait (up to 10 s) until the element is visible
//   wait:<ms>                     wait a fixed time
//   eval:<js>                     run JavaScript in the page
//   shot:<file.png>               screenshot of the whole viewport
//   shot:<file.png>::<selector>   screenshot of one element (plus a small margin)
//
// Options: --url <page> (default http://127.0.0.1:5178/dev/preview.html), --width 1280,
// --height 900, --scale 2 (pixel density), --mobile (390 x 844 phone layout), --dark,
// --browser <path to chrome.exe or msedge.exe> (or env SCREENSHOT_BROWSER).
//
// Each run starts from a clean, temporary browser profile (under local/, removed afterwards),
// so the preview always starts from its defaults.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = normalize(join(dirname(fileURLToPath(import.meta.url)), '..'));

function parseArgs(argv) {
  const o = { url: 'http://127.0.0.1:5178/dev/preview.html', width: 1280, height: 900, scale: 2, mobile: false, dark: false, browser: process.env.SCREENSHOT_BROWSER || '', steps: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') o.url = argv[++i];
    else if (a === '--width') o.width = Number(argv[++i]);
    else if (a === '--height') o.height = Number(argv[++i]);
    else if (a === '--scale') o.scale = Number(argv[++i]);
    else if (a === '--mobile') { o.mobile = true; o.width = 390; o.height = 844; }
    else if (a === '--dark') o.dark = true;
    else if (a === '--browser') o.browser = argv[++i];
    else o.steps.push(a);
  }
  return o;
}

function findBrowser(given) {
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    given,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    local && join(local, 'Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  ];
  const found = candidates.find((p) => p && existsSync(p));
  if (!found) throw new Error('No Chrome or Edge found. Pass --browser <path> or set SCREENSHOT_BROWSER.');
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForPort(profile, browser) {
  const file = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 150; i++) {
    if (browser.exitCode !== null) throw new Error('The browser exited at start (code ' + browser.exitCode + ').');
    if (existsSync(file)) {
      const port = Number(readFileSync(file, 'utf8').split(/\r?\n/)[0]);
      if (port) return port;
    }
    await sleep(100);
  }
  throw new Error('The browser did not open its DevTools port within 15 s.');
}

function connect(wsUrl) {
  return new Promise((resolveConn, rejectConn) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const waiters = [];
    ws.onopen = () => resolveConn({
      send(method, params = {}) {
        const n = ++id;
        ws.send(JSON.stringify({ id: n, method, params }));
        return new Promise((ok, fail) => pending.set(n, { ok, fail, method }));
      },
      once(event) { return new Promise((ok) => waiters.push({ event, ok })); },
      close() { ws.close(); },
    });
    ws.onerror = () => rejectConn(new Error('Could not connect to the browser.'));
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id) {
        const p = pending.get(msg.id);
        if (!p) return;
        pending.delete(msg.id);
        if (msg.error) p.fail(new Error(p.method + ': ' + msg.error.message));
        else p.ok(msg.result);
        return;
      }
      for (let k = waiters.length - 1; k >= 0; k--) {
        if (waiters[k].event === msg.method) { waiters[k].ok(msg.params); waiters.splice(k, 1); }
      }
    };
  });
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    const ex = r.exceptionDetails.exception;
    throw new Error((ex && (ex.description || ex.value)) || r.exceptionDetails.text);
  }
  return r.result.value;
}

const visibleJs = (sel) => '(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el || el.closest("[hidden]")) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()';

async function runStep(cdp, step, o) {
  const i = step.indexOf(':');
  const kind = i < 0 ? step : step.slice(0, i);
  const arg = i < 0 ? '' : step.slice(i + 1);
  if (kind === 'click') {
    await evaluate(cdp, '(() => { const el = document.querySelector(' + JSON.stringify(arg) + '); if (!el) throw new Error("No element for click: " + ' + JSON.stringify(arg) + '); el.click(); return true; })()');
    await sleep(150);
  } else if (kind === 'waitfor') {
    for (let t = 0; ; t += 100) {
      if (await evaluate(cdp, visibleJs(arg))) break;
      if (t >= 10000) throw new Error('Not visible after 10 s: ' + arg);
      await sleep(100);
    }
  } else if (kind === 'wait') {
    await sleep(Number(arg) || 0);
  } else if (kind === 'eval') {
    await evaluate(cdp, arg);
  } else if (kind === 'shot') {
    const [file, sel] = arg.split('::');
    const params = { format: 'png', captureBeyondViewport: false };
    if (sel) {
      const rect = await evaluate(cdp, '(() => { const el = document.querySelector(' + JSON.stringify(sel) + '); if (!el) throw new Error("No element for shot: " + ' + JSON.stringify(sel) + '); el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()');
      const m = 8;
      const x = Math.max(0, rect.x - m);
      const y = Math.max(0, rect.y - m);
      params.clip = { x, y, width: Math.min(o.width - x, rect.w + 2 * m), height: Math.min(o.height - y, rect.h + 2 * m), scale: 1 };
    }
    const { data } = await cdp.send('Page.captureScreenshot', params);
    const out = resolve(root, file);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, Buffer.from(data, 'base64'));
    console.log('Saved ' + out);
  } else {
    throw new Error('Unknown step: ' + step);
  }
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o.steps.some((s) => s.startsWith('shot:'))) throw new Error('Add at least one shot:<file.png> step.');
  try {
    await fetch(o.url);
  } catch {
    throw new Error('The preview is not running at ' + o.url + '. Start it with: node scripts/serve.mjs');
  }
  const exe = findBrowser(o.browser);
  const profile = join(root, 'local', '.screenshot-profile-' + process.pid);
  mkdirSync(profile, { recursive: true });
  const browser = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    '--mute-audio', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore' });
  let cdp = null;
  try {
    const port = await waitForPort(profile, browser);
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const page = targets.find((t) => t.type === 'page');
    if (!page) throw new Error('The browser has no page to drive.');
    cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: o.width, height: o.height, deviceScaleFactor: o.scale, mobile: o.mobile });
    if (o.mobile) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    if (o.dark) await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    const loaded = cdp.once('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: o.url });
    await loaded;
    await sleep(1000); // let the script boot and draw
    for (const step of o.steps) await runStep(cdp, step, o);
  } finally {
    if (cdp) cdp.close();
    browser.kill();
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left for next time */ }
  }
}

main().catch((e) => {
  console.error('screenshot: ' + e.message);
  process.exit(1);
});
