// Dev preview: runs the real script (boot) on a fake Torn page with a fake API.
// Nothing here talks to Torn: every "request" is answered from the local fixture.
import { boot } from '../src/main.js';
import { createPlatform } from '../src/platform.js';
import { createApiClient } from '../src/api.js';
import { STATE_KEY } from '../src/leader.js';
import { PURCHASES_KEY } from '../src/purchases.js';

const PREVIEW_KEY = 'PreviewKey000001'; // made up
const GM_PREFIX = 'preview.gm.';
const fixture = await (await fetch('/test/fixtures/cityshops.json')).json();

// ---- Fake userscript manager storage (kept in this page's localStorage) -------------
const gmGet = (k, d) => {
  const raw = localStorage.getItem(GM_PREFIX + k);
  return raw === null ? d : JSON.parse(raw);
};
const gmSet = (k, v) => localStorage.setItem(GM_PREFIX + k, JSON.stringify(v === undefined ? null : v));
if (gmGet('apiKey', null) === null) {
  gmSet('apiKey', PREVIEW_KEY);
  gmSet('watchList', [
    { itemId: 1318, shopId: 113, enabled: true, minStock: 1 },
    { itemId: 2, shopId: 100, enabled: true, minStock: 600 },
  ]);
}

// ---- Fake Torn API ---------------------------------------------------------------------
let glue = Number(sessionStorage.getItem('preview.glue') || 0);
let nextReply = null;
let nextLogReply = null;
// Fake purchase log, newest first, kept for this browser tab only.
const buys = JSON.parse(sessionStorage.getItem('preview.buys') || '[]');
let calls = 0;
const log = (s) => {
  const el = document.getElementById('log');
  el.textContent = new Date().toLocaleTimeString() + ' ' + s + '\n' + el.textContent;
};

async function fakeRequest(url, headers) {
  calls++;
  document.getElementById('calls').textContent = calls + ' fake API calls';
  const auth = headers && headers.Authorization ? headers.Authorization.slice(0, 11) + '…' : 'none';
  log('GET ' + url.replace('https://api.torn.com', '') + ' (auth: ' + auth + ')');
  await new Promise((r) => setTimeout(r, 300));
  if (url.includes('/v2/user/log')) {
    const logReply = nextLogReply;
    nextLogReply = null;
    if (typeof logReply === 'number') return { status: 200, text: JSON.stringify({ error: { code: logReply, error: 'Simulated error ' + logReply } }) };
    return { status: 200, text: JSON.stringify({ log: buys, _metadata: { links: { prev: null, next: null } } }) };
  }
  const reply = nextReply;
  nextReply = null;
  if (reply === 'network') throw Object.assign(new Error('Network error'), { kind: 'network' });
  if (typeof reply === 'number') return { status: 200, text: JSON.stringify({ error: { code: reply, error: 'Simulated error ' + reply } }) };
  const data = structuredClone(fixture);
  data.cityshops.find((s) => s.id === 113).items.find((i) => i.id === 1318).stock.current = glue;
  return { status: 200, text: JSON.stringify(data) };
}

const platform = createPlatform({
  window: {},
  localStorage,
  sessionStorage,
  GM_getValue: gmGet,
  GM_setValue: gmSet,
  GM_xmlhttpRequest: () => {
    throw new Error('not used in the preview');
  },
  GM_notification: (o) => log('System notification: ' + o.title + ' / ' + o.text.replace(/\n/g, '; ')),
  GM_registerMenuCommand: (name) => log('Menu command registered: ' + name),
});
const api = createApiClient({ request: fakeRequest, getKey: () => platform.key.get() });

window.tssmApp = boot(window, {}, { platform, api });

// ---- Controls -----------------------------------------------------------------------------
function checkNow() {
  const st = JSON.parse(localStorage.getItem(STATE_KEY) || '{}');
  if (st.stopped) return log('Checking is stopped: save a key or press Resume first');
  st.nextCheckAt = null;
  localStorage.setItem(STATE_KEY, JSON.stringify(st));
  log('Next check within 5 s');
}
for (const b of document.querySelectorAll('[data-glue]')) {
  b.addEventListener('click', () => {
    glue = Number(b.getAttribute('data-glue'));
    sessionStorage.setItem('preview.glue', String(glue));
    log('Fake stock: Glue = ' + glue);
    checkNow();
  });
}
document.getElementById('check-now').addEventListener('click', checkNow);
document.getElementById('err2').addEventListener('click', () => ((nextReply = 2), log('Next reply: code 2'), checkNow()));
document.getElementById('err5').addEventListener('click', () => ((nextReply = 5), log('Next reply: code 5'), checkNow()));
document.getElementById('errnet').addEventListener('click', () => ((nextReply = 'network'), log('Next reply: network error'), checkNow()));
function readLogNow() {
  const p = JSON.parse(localStorage.getItem(PURCHASES_KEY) || '{}');
  p.nextAt = null;
  localStorage.setItem(PURCHASES_KEY, JSON.stringify(p));
}
document.getElementById('buy10').addEventListener('click', () => {
  buys.unshift({
    id: 'preview' + buys.length,
    timestamp: Math.floor(Date.now() / 1000),
    details: { id: 4200, title: 'Item shop buy', category: 'Shops' },
    data: { item: 1318, quantity: 10, cost_each: 15, cost_total: 150, area: 113 },
    params: { color: 'green' },
  });
  sessionStorage.setItem('preview.buys', JSON.stringify(buys));
  log('Fake log: bought 10 Glue; log read within 5 s');
  readLogNow();
});
document.getElementById('log16').addEventListener('click', () => ((nextLogReply = 16), log('Next log reply: code 16'), readLogNow()));
document.getElementById('dark').addEventListener('click', () => document.body.classList.toggle('dark-mode'));
document.getElementById('reset').addEventListener('click', () => {
  window.tssmApp && window.tssmApp.stop();
  for (const k of Object.keys(localStorage)) if (k.startsWith('tssm.') || k.startsWith(GM_PREFIX)) localStorage.removeItem(k);
  sessionStorage.clear();
  location.reload();
});
