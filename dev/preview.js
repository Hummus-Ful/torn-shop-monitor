// Dev preview: runs the real script (boot) on a fake Torn page with a fake API.
// Nothing here talks to Torn: every "request" is answered from the local fixture.
import { boot } from '../src/main.js';
import { createPlatform } from '../src/platform.js';
import { createApiClient } from '../src/api.js';
import { STATE_KEY } from '../src/leader.js';
import { PURCHASES_KEY } from '../src/purchases.js';
import { MARKET_KEY } from '../src/market.js';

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
let nextMarketReply = null;
// { name, price } of an item from the cityshops fixture, or null.
function fixtureItem(id) {
  for (const shop of fixture.cityshops) {
    const it = shop.items.find((i) => i.id === id);
    if (it) return { name: it.name, price: it.price };
  }
  return null;
}
// Fake purchase log, newest first, kept for this browser tab only.
const buys = JSON.parse(sessionStorage.getItem('preview.buys') || '[]');
// Fake user status for /v2/user/basic, kept for this browser tab only.
const OKAY = { description: 'Okay', details: null, state: 'Okay', color: 'green', until: null };
let fakeStatus = JSON.parse(sessionStorage.getItem('preview.status') || 'null') || OKAY;
// Fake travel part of the combined call (Torn's raw shape), kept for this browser tab only.
// Default: never flown.
const NEVER_FLOWN = { destination: 'Torn', method: null, departed_at: null, arrival_at: null, time_left: 0 };
let fakeTravel = JSON.parse(sessionStorage.getItem('preview.travel') || 'null') || NEVER_FLOWN;
// A fake flight lands by itself: after arrival_at the status is Okay (home) or Abroad. Like
// Torn, status.until stays empty while flying; the landing time is only in travel.arrival_at.
function currentStatus() {
  const nowSec = Math.floor(Date.now() / 1000);
  if (fakeStatus.state === 'Traveling' && typeof fakeTravel.arrival_at === 'number' && fakeTravel.arrival_at <= nowSec) {
    fakeStatus = fakeTravel.destination === 'Torn'
      ? OKAY
      : { description: 'In ' + fakeTravel.destination, details: null, state: 'Abroad', color: 'blue', until: 0 };
    fakeTravel = { ...fakeTravel, time_left: 0 };
    sessionStorage.setItem('preview.status', JSON.stringify(fakeStatus));
    sessionStorage.setItem('preview.travel', JSON.stringify(fakeTravel));
    log('Fake flight landed: ' + fakeStatus.description);
  }
  if (fakeStatus.state === 'Traveling' && typeof fakeTravel.arrival_at === 'number') {
    return { travel: { ...fakeTravel, time_left: Math.max(0, fakeTravel.arrival_at - nowSec) }, status: fakeStatus };
  }
  return { travel: fakeTravel, status: fakeStatus };
}
// Fake key level for /v2/key/info, kept for this browser tab only.
const MINIMAL_USER = ['basic', 'timestamp', 'travel'];
const ACCESS = {
  'Public Only': { level: 1, user: ['basic', 'timestamp'] },
  'Minimal Access': { level: 2, user: MINIMAL_USER },
  'Limited Access': { level: 3, user: [...MINIMAL_USER, 'money'] },
  'Full Access': { level: 4, user: [...MINIMAL_USER, 'money', 'log'] },
};
let fakeAccess = sessionStorage.getItem('preview.access') || 'Full Access';
// Fake wallet for the combined /v2/user?selections=basic,money call, kept for this browser tab only.
let fakeWallet = Number(sessionStorage.getItem('preview.wallet') || 250000);
const keyInfoReply = () => ({
  info: {
    selections: { user: ACCESS[fakeAccess].user, torn: ['cityshops', 'items', 'timestamp'], market: [] },
    access: { level: ACCESS[fakeAccess].level, type: fakeAccess, log: { custom_permissions: false, available: [] } },
  },
});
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
  // Combined status call: /v2/user?selections=basic,money,... Code 16 when the fake key can't
  // read a part (money needs Limited or Full), as Torn does for the whole call.
  if (url.startsWith('https://api.torn.com/v2/user?')) {
    const selections = (new URL(url).searchParams.get('selections') || '').split(',');
    if (selections.some((s) => !ACCESS[fakeAccess].user.includes(s))) {
      return { status: 200, text: JSON.stringify({ error: { code: 16, error: 'Access level of this key is not high enough' } }) };
    }
    const now = currentStatus();
    const body = { profile: { id: 1, name: 'Preview', level: 1, gender: 'Enby', status: now.status } };
    if (selections.includes('money')) {
      body.money = { points: 0, wallet: fakeWallet, company: 0, vault: 0, cayman_bank: 0, city_bank: null, faction: null, daily_networth: fakeWallet };
    }
    if (selections.includes('travel')) body.travel = now.travel;
    return { status: 200, text: JSON.stringify(body) };
  }
  if (url.includes('/v2/user/basic')) {
    return { status: 200, text: JSON.stringify({ profile: { id: 1, name: 'Preview', level: 1, gender: 'Enby', status: currentStatus().status } }) };
  }
  if (url.includes('/v2/user/log')) {
    const logReply = nextLogReply;
    nextLogReply = null;
    if (typeof logReply === 'number') return { status: 200, text: JSON.stringify({ error: { code: logReply, error: 'Simulated error ' + logReply } }) };
    return { status: 200, text: JSON.stringify({ log: buys, _metadata: { links: { prev: null, next: null } } }) };
  }
  if (url.includes('/v2/key/info')) {
    return { status: 200, text: JSON.stringify(keyInfoReply()) };
  }
  // Market values: /v2/torn/{ids}/items. market_price is twice the shop price from the fixture
  // (unknown items: 1000); Glue (1318) is untradable so that case shows too.
  const itemsMatch = url.match(/\/v2\/torn\/([\d,]+)\/items$/);
  if (itemsMatch) {
    const marketReply = nextMarketReply;
    nextMarketReply = null;
    if (typeof marketReply === 'number') return { status: 200, text: JSON.stringify({ error: { code: marketReply, error: 'Simulated error ' + marketReply } }) };
    const items = itemsMatch[1].split(',').map(Number).map((id) => {
      const known = fixtureItem(id);
      return {
        id, name: known ? known.name : 'Item ' + id, is_tradable: id !== 1318,
        value: { shops: [], market_price: id === 1318 ? 0 : (known ? known.price * 2 : 1000) },
      };
    });
    return { status: 200, text: JSON.stringify({ items }) };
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

// ---- Fake Torn sidebar ----------------------------------------------------------------------
// Same structure and class-name patterns as torn.com's sidebar (from a saved page), with made-up
// hash suffixes and no real content: desktop "Areas" list and the mobile fly-out menu.
// "Redraw" replaces it like a React re-render, so the script has to put its row back.
const AREAS = [['home', 'Home'], ['items', 'Items'], ['city', 'City'], ['crimes', 'Crimes'], ['gym', 'Gym'], ['newspaper', 'Newspaper']];
const ICON = (g) => '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="url(#' + g + ')"><rect x="2" y="2" width="12" height="12" rx="2"/></svg>';
function fakeRows(kind) {
  const g = kind === 'desktop' ? 'sidebar_svg_gradient_regular_desktop' : 'sidebar_svg_gradient_regular_mobile';
  return AREAS.map(([id, name]) =>
    '<div class="area-' + kind + '___pv1Aa notList___pv2Bb' + (id === 'home' ? ' active___pv3Cc' : '') + (id === 'gym' ? ' attention___pv4Dd' : '') + '" id="nav-' + id + '">' +
    '<div class="areaRow___pv5Ee"><a href="#' + id + '" class="link___pv6Ff ' + kind + 'Link___pv7Gg">' +
    '<span class="svgIconWrap___pv8Hh"><span class="defaultIcon___pv9Ii">' + ICON(g) + '</span></span>' +
    '<span class="linkName___pv0Jj">' + name + '</span></a></div></div>').join('');
}
function renderFakeSidebar() {
  document.getElementById('sidebarroot').innerHTML =
    '<svg width="0" height="0" style="position:absolute"><defs>' +
    '<linearGradient id="sidebar_svg_gradient_regular_desktop" gradientTransform="rotate(90)"><stop offset="0" stop-color="#999999"/><stop offset="1" stop-color="#cccccc"/></linearGradient>' +
    '<linearGradient id="sidebar_svg_gradient_regular_mobile" gradientTransform="rotate(90)"><stop offset="0" stop-color="#888888"/><stop offset="1" stop-color="#666666"/></linearGradient>' +
    '</defs></svg>' +
    '<div id="sidebar" class="sidebar___pvAa1 desktop___pvBb2"><div class="areas___pvCc3 areasDesktop___pvDd4">' +
    '<div class="header___pvEe5"><h2 class="title___pvFf6">Areas</h2></div>' + fakeRows('desktop') + '</div></div>' +
    '<div id="fly-out-panel" hidden><div class="areasMobile___pvGg7">' + fakeRows('mobile') + '</div></div>';
}
renderFakeSidebar();
document.getElementById('menu').addEventListener('click', () => {
  const p = document.getElementById('fly-out-panel');
  if (p) p.hidden = !p.hidden;
});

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
const STATUSES = {
  Okay: () => OKAY,
  Traveling: () => ({ description: 'Traveling to Mexico', details: null, state: 'Traveling', color: 'blue', until: Math.floor(Date.now() / 1000) + 360, plane_image_type: 'airliner' }),
  Abroad: () => ({ description: 'In Mexico', details: null, state: 'Abroad', color: 'blue', until: 0 }),
  Hospital: () => ({ description: 'In hospital for 2 mins', details: 'Hospitalized by someone', state: 'Hospital', color: 'red', until: Math.floor(Date.now() / 1000) + 120 }),
};
for (const b of document.querySelectorAll('[data-status]')) {
  b.addEventListener('click', () => {
    fakeStatus = STATUSES[b.getAttribute('data-status')]();
    // These statuses come without a flight (as for a Public key, or no travel data).
    fakeTravel = NEVER_FLOWN;
    sessionStorage.setItem('preview.status', JSON.stringify(fakeStatus));
    sessionStorage.setItem('preview.travel', JSON.stringify(fakeTravel));
    log('Fake status: ' + fakeStatus.description + '; status read within 5 s');
    checkNow();
  });
}
// A fake flight landing in 2 minutes, left 20 minutes ago. status.until is empty, as on Torn.
function fly(destination) {
  const nowSec = Math.floor(Date.now() / 1000);
  fakeTravel = { destination, method: 'Standard', departed_at: nowSec - 20 * 60, arrival_at: nowSec + 120, time_left: 120 };
  fakeStatus = {
    description: destination === 'Torn' ? 'Traveling from Mexico to Torn' : 'Traveling to ' + destination,
    details: '', state: 'Traveling', color: 'blue', until: null, plane_image_type: 'airliner',
  };
  sessionStorage.setItem('preview.travel', JSON.stringify(fakeTravel));
  sessionStorage.setItem('preview.status', JSON.stringify(fakeStatus));
  log('Fake flight to ' + destination + ', lands in 2 min; status read within 5 s');
  checkNow();
}
for (const b of document.querySelectorAll('[data-fly]')) {
  b.addEventListener('click', () => fly(b.getAttribute('data-fly')));
}
for (const b of document.querySelectorAll('[data-access]')) {
  b.addEventListener('click', () => {
    fakeAccess = b.getAttribute('data-access');
    sessionStorage.setItem('preview.access', fakeAccess);
    // The script would ask again only on Save, Resume or after 24 h: forget the stored answer.
    localStorage.removeItem(GM_PREFIX + 'keyInfo');
    window.tssmApp.actions.retryLog();
    log('Fake key: ' + fakeAccess + '; key info read within 5 s');
    checkNow();
  });
}
for (const b of document.querySelectorAll('[data-wallet]')) {
  b.addEventListener('click', () => {
    fakeWallet = Number(b.getAttribute('data-wallet'));
    sessionStorage.setItem('preview.wallet', String(fakeWallet));
    log('Fake wallet: $' + fakeWallet.toLocaleString('en-US') + '; read with the status within 5 s');
    checkNow();
  });
}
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
// The market values are read hourly: forget the last read so the next tick reads them.
function readMarketNow() {
  const m = JSON.parse(localStorage.getItem(MARKET_KEY) || '{}');
  m.readAt = null;
  m.nextTryAt = null;
  localStorage.setItem(MARKET_KEY, JSON.stringify(m));
}
document.getElementById('market-now').addEventListener('click', () => (readMarketNow(), log('Market values read within 5 s')));
document.getElementById('market17').addEventListener('click', () => ((nextMarketReply = 17), log('Next market reply: code 17'), readMarketNow()));
document.getElementById('log16').addEventListener('click', () => ((nextLogReply = 16), log('Next log reply: code 16'), readLogNow()));
document.getElementById('dark').addEventListener('click', () => document.body.classList.toggle('dark-mode'));
document.getElementById('redraw').addEventListener('click', () => (renderFakeSidebar(), log('Fake sidebar redrawn (like a React re-render)')));
// Another script adding its own row to the end of the Areas list (like TornTools or Fortie).
function otherRow(id, name) {
  const list = document.querySelector('[class*="areas___"]');
  if (!list) return null;
  let row = document.getElementById(id);
  if (!row) {
    row = document.createElement('div');
    row.id = id;
    row.className = 'area-desktop___pv1Aa notList___pv2Bb';
    row.innerHTML = '<div class="areaRow___pv5Ee"><a href="#" class="link___pv6Ff desktopLink___pv7Gg"><span class="linkName___pv0Jj">' + name + '</span></a></div>';
  }
  list.appendChild(row);
  return row;
}
document.getElementById('otherrow').addEventListener('click', () => {
  otherRow('preview-other-' + Date.now(), 'Other script');
  log('Another script added a row at the end: Shop Monitor stays where it is (it is never moved)');
});
document.getElementById('nosidebar').addEventListener('click', () => {
  document.getElementById('sidebarroot').innerHTML = '';
  log('Fake sidebar removed: no Shop Monitor row (open the panel from the Tampermonkey menu)');
});
document.getElementById('reset').addEventListener('click', () => {
  window.tssmApp && window.tssmApp.stop();
  for (const k of Object.keys(localStorage)) if (k.startsWith('tssm.') || k.startsWith(GM_PREFIX)) localStorage.removeItem(k);
  sessionStorage.clear();
  location.reload();
});
