// Pure view logic: what the panel and popup show, as data and as HTML strings.
// No DOM here, so all of it is tested in Node. src/ui.js puts these strings on the page.
// Every value that comes from the API, the catalog or storage goes through esc().
import { computeAmounts, currentCount, dayKey, formatDuration, isStale, itemKey, msUntilReset, DAILY_LIMIT, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC, SNOOZE_MS, formatNumber as coreFormatNumber, formatMoney as coreFormatMoney } from './core.js';
import { shopLink } from './catalog.js';
import { marketFigures, formatMarket, formatMarketShort } from './market.js';

export const MOBILE_MAX_WIDTH = 600;

// ---------------------------------------------------------------------------
// Formatting

export function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Live in core.js (market.js needs them too); re-exported here so existing imports keep working.
export const formatNumber = coreFormatNumber;
export const formatMoney = coreFormatMoney;

function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + ' s';
  if (s < 3600) return Math.floor(s / 60) + ' min';
  return Math.floor(s / 3600) + ' h ' + (Math.floor(s / 60) % 60) + ' min';
}

export function formatAgo(ms) {
  return span(ms) + ' ago';
}

export function formatIn(ms) {
  return ms <= 0 ? 'now' : 'in ' + span(ms);
}

// ---------------------------------------------------------------------------
// Watch list helpers

export function findEntry(watchList, key) {
  return (watchList || []).find((e) => itemKey(e.shopId, e.itemId) === key) || null;
}

// Returns a new watch list. change = { type: 'toggle', key, on } | { type: 'minStock', key, value }
export function updateWatchList(watchList, change) {
  const list = (watchList || []).map((e) => ({ ...e }));
  const [shopId, itemId] = String(change.key).split(':').map(Number);
  if (!Number.isFinite(shopId) || !Number.isFinite(itemId)) return list;
  let entry = list.find((e) => e.shopId === shopId && e.itemId === itemId);
  if (change.type === 'toggle') {
    if (entry) entry.enabled = !!change.on;
    else if (change.on) list.push({ itemId, shopId, enabled: true, minStock: 1 });
  } else if (change.type === 'minStock') {
    const v = parseWholeNumber(change.value, 1, 1000000);
    if (v === null) return list;
    if (!entry) return list;
    entry.minStock = v;
  } else if (change.type === 'remove') {
    return list.filter((e) => e !== entry);
  }
  return list;
}

export function parseWholeNumber(input, min, max) {
  const s = String(input === null || input === undefined ? '' : input).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
}

export function parseBoughtInput(input) {
  return parseWholeNumber(input, 0, DAILY_LIMIT);
}

// Splits "Spray Paint : Black" style names into simple lowercase words.
export function searchTokens(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9\u00c0-\u024f]+/)
    .filter(Boolean);
}

function matches(queryTokens, item) {
  if (queryTokens.length === 0) return true;
  const hay = searchTokens(item.name + ' ' + item.shopName).join(' ');
  return queryTokens.every((t) => hay.includes(t));
}

function marketValue(market, itemId) {
  const v = market && typeof market === 'object' ? market[itemId] : null;
  return v && typeof v === 'object' ? v : null;
}

// { marketText, marketLoss } for a watch list row: 'Market $4,950 \u00b7 +$2,450 each',
// 'Not tradable', or '' (option off or no value yet).
function marketRow(market, itemId, price) {
  const v = marketValue(market, itemId);
  if (!v) return { marketText: '', marketLoss: false };
  if (v.tradable === false) return { marketText: 'Not tradable', marketLoss: false };
  const fig = marketFigures(price, v.market);
  return { marketText: formatMarket(fig), marketLoss: !!fig && fig.diff < 0 };
}

// Status of one item for the panel.
//   snapshot: { fetchedAt, items: { key: {stock, price} } } or null
export function itemStatus(snapshot, entry, key, bought) {
  if (!snapshot || !snapshot.items) return { code: 'unknown', label: 'not checked yet' };
  const s = snapshot.items[key];
  if (!s) return { code: 'notListed', label: 'not listed' };
  const min = Math.max(1, (entry && entry.minStock) || 1);
  if (s.stock <= 0) return { code: 'out', label: 'out of stock' };
  if (s.stock < min) return { code: 'below', label: 'below min stock (' + formatNumber(min) + ')' };
  if (DAILY_LIMIT - bought <= 0) return { code: 'limit', label: 'in stock, daily limit reached' };
  return { code: 'in', label: 'in stock' };
}

// Builds the watch list picker: a "Watching" group first, then every shop.
//   items: merged catalog [{itemId, name, shopId, shopName, price}]
//   market: { [itemId]: { market, tradable } } from the market tracker, or null (option off)
export function buildWatchGroups({ items, watchList, snapshot, query, bought = 0, market = null }) {
  const q = searchTokens(query);
  const byKey = new Map(items.map((i) => [itemKey(i.shopId, i.itemId), i]));
  const row = (key, base) => {
    const entry = findEntry(watchList, key);
    const s = snapshot && snapshot.items ? snapshot.items[key] : null;
    const price = s && typeof s.price === 'number' ? s.price : base.price;
    return {
      key,
      itemId: base.itemId,
      shopId: base.shopId,
      name: base.name,
      shopName: base.shopName,
      price,
      stock: s ? s.stock : null,
      watched: !!entry,
      enabled: !!entry && entry.enabled !== false,
      minStock: entry ? Math.max(1, entry.minStock || 1) : 1,
      status: itemStatus(snapshot, entry, key, bought),
      // Only watched items have market values: the others never get one.
      ...(entry ? marketRow(market, base.itemId, price) : { marketText: '', marketLoss: false }),
    };
  };

  const watching = [];
  for (const e of watchList || []) {
    const key = itemKey(e.shopId, e.itemId);
    const base = byKey.get(key) || { itemId: e.itemId, shopId: e.shopId, name: 'Item ' + e.itemId, shopName: 'Shop ' + e.shopId, price: null };
    if (matches(q, base)) watching.push(row(key, base));
  }

  const shops = new Map();
  for (const it of items) {
    const key = itemKey(it.shopId, it.itemId);
    if (findEntry(watchList, key) || !matches(q, it)) continue;
    if (!shops.has(it.shopId)) shops.set(it.shopId, { id: 'shop-' + it.shopId, title: it.shopName, shopId: it.shopId, rows: [] });
    shops.get(it.shopId).rows.push(row(key, it));
  }
  const groups = [];
  if (watching.length) groups.push({ id: 'watching', title: 'Watching', shopId: null, rows: watching });
  const shopGroups = Array.from(shops.values()).sort((a, b) => a.shopId - b.shopId);
  for (const g of shopGroups) g.rows.sort((a, b) => a.name.localeCompare(b.name));
  return groups.concat(shopGroups);
}

// ---------------------------------------------------------------------------
// Alert popup

// A wallet amount older than this is not used (for example after a long pause). The status call
// runs before every stock check, so while checking it is at most one interval old.
export const WALLET_FRESH_MS = 5 * 60 * 1000;

// The wallet amount if it is known and recent, else null. wallet: { amount, at } or null.
export function freshWallet(wallet, now) {
  if (!wallet || typeof wallet !== 'object') return null;
  const { amount, at } = wallet;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;
  if (typeof at !== 'number' || !Number.isFinite(at) || Math.abs(now - at) > WALLET_FRESH_MS) return null;
  return amount;
}

// Optional buttons in the alert to fetch the missing cash. Each is an option (off by default,
// settings name = name); when on, it shows on an alert row the wallet can't fully pay for.
// A Private Island vault button was tried in 1.4.0 and removed for now (didn't work well).
export const VAULT_LINKS = [
  { name: 'vaultCompany', label: 'Company funds', option: 'Company funds', url: 'https://www.torn.com/companies.php#/option=funds' },
];

// The vault buttons for a row: [{ label, url }] for the enabled ones, when the wallet is known
// and short of what buys everything; else []. vaults: the enabled names, e.g. ['vaultCompany'].
function vaultButtons(vaults, walletShort) {
  if (!Array.isArray(vaults) || !vaults.length || !(typeof walletShort === 'number' && walletShort > 0)) return [];
  return VAULT_LINKS.filter((v) => vaults.includes(v.name)).map((v) => ({ label: v.label, url: v.url }));
}

// alert: { id, at, keys } from shared state, or null
// wallet: { amount, at } from the status call, or null (unknown); used only when fresh.
// market: { [itemId]: { market, tradable } } from the market tracker, or null (option off).
// vaults: names of the enabled VAULT_LINKS (see vaultButtons).
export function buildAlertRows({ alert, items, snapshot, bought = 0, now, wallet = null, market = null, vaults = [] }) {
  const keys = alert && Array.isArray(alert.keys) ? alert.keys : [];
  const cash = freshWallet(wallet, now);
  const byKey = new Map(items.map((i) => [itemKey(i.shopId, i.itemId), i]));
  const fetchedAt = snapshot ? snapshot.fetchedAt : null;
  const stale = isStale(fetchedAt, now);
  const rows = [];
  for (const key of keys) {
    const [shopId, itemId] = key.split(':').map(Number);
    const base = byKey.get(key) || { itemId, shopId, name: 'Item ' + itemId, shopName: 'Shop ' + shopId, price: null };
    const s = snapshot && snapshot.items ? snapshot.items[key] : null;
    const stock = s ? s.stock : 0;
    const price = s && typeof s.price === 'number' ? s.price : base.price;
    const amounts = computeAmounts({ stock, price, bought, wallet: cash });
    const mv = marketValue(market, itemId);
    const fig = mv && mv.tradable !== false ? marketFigures(price, mv.market) : null;
    const walletShort = amounts.walletShort === undefined ? null : amounts.walletShort;
    rows.push({
      key,
      name: base.name,
      shopName: base.shopName,
      stock,
      price,
      canBuy: amounts.canBuy,
      totalCost: amounts.totalCost,
      remaining: amounts.remaining,
      walletLimited: amounts.walletLimited === true,
      affordable: amounts.affordable === undefined ? null : amounts.affordable,
      fullCount: amounts.fullCount === undefined ? amounts.canBuy : amounts.fullCount, // before the wallet cap
      walletShort,
      vaults: vaultButtons(vaults, walletShort),
      marketText: formatMarketShort(fig), // '' when unknown: no Market value line
      marketLoss: !!fig && fig.diff < 0,
      link: shopLink(shopId),
      linkLabel: 'Go to ' + base.shopName,
    });
  }
  const remaining = Math.max(0, DAILY_LIMIT - bought);
  const preLandingAt = alert && typeof alert.preLandingAt === 'number' && Number.isFinite(alert.preLandingAt) ? alert.preLandingAt : null;
  return {
    id: alert ? alert.id : null,
    // The landing heads-up alert: header says when you land, until you have landed.
    header: preLandingAt !== null && preLandingAt > now ? '(!) In stock: you land in Torn ' + formatIn(preLandingAt - now) : '(!) In stock',
    rows,
    stale,
    checkedAgo: fetchedAt ? formatAgo(now - fetchedAt) : 'never',
    wallet: cash,
    footer: rows.length > 1 ? formatNumber(remaining) + ' left today, shared across all shops' : null,
  };
}

// ---------------------------------------------------------------------------
// Status

const STATUS_TEXT = {
  ok: 'OK',
  checking: 'Checking\u2026',
  paused: 'Paused',
  idle: 'Not checking: watch list is empty or all items are off',
  noKey: 'Not checking: no API key',
  stopped: 'Stopped',
  away: 'Not checking: you can\u2019t buy from shops right now',
  limitReached: 'Paused: daily limit reached (' + DAILY_LIMIT + ' of ' + DAILY_LIMIT + ' bought). Resumes at 00:00 TCT',
};

const PLATFORM_TEXT = {
  pda: 'Torn PDA',
  gm: 'Userscript manager (Tampermonkey or Violentmonkey)',
  none: 'No userscript manager found: no requests are made',
};

// TCT (= UTC) clock time of a ms timestamp, 'HH:MM'.
function tct(ms) {
  return new Date(ms).toISOString().slice(11, 16);
}

// The "Your status" text while away: where you fly to and when you land when the travel
// selection is known, else the state and when it ends (if Torn says).
export function awayText(away, now) {
  if (!away) return '';
  const fin = (v) => typeof v === 'number' && Number.isFinite(v);
  if (away.state === 'Traveling' && away.destination && fin(away.arrivalAt)) {
    return 'Traveling to ' + away.destination + ', lands ' + tct(away.arrivalAt) + ' TCT (' + formatIn(away.arrivalAt - now) + ')';
  }
  if (away.state === 'Abroad' && away.destination) return 'Abroad in ' + away.destination;
  const recheck = fin(away.recheckAt) && away.recheckAt > now
    ? ' (status recheck ' + formatIn(away.recheckAt - now) + ' in case you are out early)'
    : '';
  return away.state + (away.until && away.until > now ? ', ends ' + formatIn(away.until - now) : '') + recheck;
}

// platform: 'pda' | 'gm' | 'none' (from the platform layer); no row when missing.
// travel: the travel tracker's stored state (or null when there is none).
// snoozed: how many watched items are snoozed right now.
export function buildStatus({ state, now, leader, travel, platform, snoozed = 0 }) {
  const st = state || {};
  const tr = travel || {};
  const away = !st.stopped && tr.away && typeof tr.away === 'object' ? tr.away : null;
  const rows = [];
  let status = st.stopped ? 'Stopped: ' + st.stopped.reason : STATUS_TEXT[st.status] || st.status || 'Starting\u2026';
  if (away && st.status === 'away') status = 'Not checking: ' + away.description + ' (shops need status Okay)';
  rows.push(['Status', status]);
  rows.push(['Last check', st.lastCheckAt ? formatAgo(now - st.lastCheckAt) : 'never']);
  const limitPaused = !st.stopped && st.status === 'limitReached';
  rows.push(['Next check', limitPaused
    ? 'after 00:00 TCT (' + formatIn(msUntilReset(now)) + ')'
    : st.stopped || !st.nextCheckAt ? '\u2014' : formatIn(st.nextCheckAt - now)]);
  rows.push(['This tab checks', leader ? 'yes' : 'no (another Torn tab does)']);
  rows.push(['API calls, last 60 s', formatNumber(callsIn(st.calls, now))]);
  if (st.lastError) rows.push(['Last error', st.lastError.message + ' (' + formatAgo(now - st.lastError.at) + ')']);
  if (away) rows.push(['Your status', awayText(away, now)]);
  if (tr.mode === 'unavailable') rows.push(['Travel check', 'Off: ' + tr.reason + '. Alerts also show while flying or abroad.']);
  else if (tr.failCount > 0 && tr.lastError) {
    rows.push(['Travel check', 'Failing (' + tr.failCount + ' in a row): ' + tr.lastError.message + '. Checking carries on as if your status were Okay.']);
  }
  if (Object.prototype.hasOwnProperty.call(PLATFORM_TEXT, platform)) rows.push(['Running in', PLATFORM_TEXT[platform]]);
  if (snoozed > 0 && !st.stopped) rows.push(['Snoozed', formatNumber(snoozed) + (snoozed === 1 ? ' item' : ' items')]);
  const pill = scriptPill(st, away, snoozed);
  pill.title = pill.code === 'snoozed' ? status + ', ' + formatNumber(snoozed) + ' snoozed' : status;
  if (away && pill.code === 'paused' && st.status !== 'noKey') pill.title = awayText(away, now);
  return { rows, stopped: !!st.stopped, keyProblem: !!(st.stopped && st.stopped.keyProblem), away: !!away, limitReached: limitPaused, pill };
}

// The header pill: the script's state in one word or two. First match wins:
//   Stopped (salmon)  - stopped until the user acts (key rejected or unusable)
//   Paused (yellow)   - no key, not "Okay" in Torn (Traveling...), paused by hand, daily limit,
//                       nothing watched
//   Retrying (yellow) - a check failed; the next one is planned (backoff or a fixed wait)
//   Snoozed (yellow)  - running, and at least one watched item is snoozed
//   OK (green)        - running normally, also while a check is in flight
//   Starting (grey)   - no state yet
const PAUSED_LABELS = {
  paused: 'Paused',
  limitReached: 'Paused: daily limit',
  noKey: 'Paused: no API key',
  idle: 'Paused: nothing watched',
};
const RUNNING_STATUSES = ['ok', 'checking', 'away'];

function scriptPill(st, away, snoozed) {
  if (st.stopped) return { code: 'stopped', label: 'Stopped' };
  if (away && st.status !== 'noKey') return { code: 'paused', label: 'Paused: ' + (away.state || 'away') };
  if (PAUSED_LABELS[st.status]) return { code: 'paused', label: PAUSED_LABELS[st.status] };
  if (!st.status) return { code: 'starting', label: 'Starting' };
  if (!RUNNING_STATUSES.includes(st.status)) return { code: 'retrying', label: 'Retrying' };
  if (snoozed > 0) return { code: 'snoozed', label: 'Snoozed' };
  return { code: 'ok', label: 'OK' };
}

export function renderStatusPill(status) {
  const p = (status && status.pill) || { code: 'starting', label: 'Starting' };
  const title = p.title ? ' title="' + esc(p.title) + '"' : '';
  return '<span class="tssm-pill tssm-pill-' + esc(p.code) + '"' + title + '>' + esc(p.label) + '</span>';
}

function callsIn(calls, now) {
  return (Array.isArray(calls) ? calls : []).filter((t) => now - t < 60000).length;
}

// storedCount: {day, bought}. log: the purchase tracker's stored state (or null).
// items: catalog items, used to name the shops and items in today's buys.
// source: 'log' (count from the activity log), 'manual' (log can't be used) or 'pending' (no read yet).
export function buildToday(storedCount, now, log = null, items = []) {
  const c = currentCount(storedCount, now);
  const today = { bought: c.bought, limit: DAILY_LIMIT, remaining: DAILY_LIMIT - c.bought, resetIn: formatDuration(msUntilReset(now)) };
  const l = log || {};
  const readToday = typeof l.readAt === 'number' && dayKey(l.readAt) === dayKey(now);
  let source = 'pending';
  let sourceText = 'Counted by hand until the activity log is read (every 2 min while checking runs).';
  if (l.mode === 'manual') {
    source = 'manual';
    sourceText = 'Counted by hand: ' + (l.reason || 'the activity log can\u2019t be read') + '.';
  } else if (l.mode === 'log' && readToday) {
    source = 'log';
    sourceText = 'From your activity log, read ' + formatAgo(now - l.readAt) + '.';
  } else if (l.mode === 'log') {
    sourceText = 'From your activity log; not read yet today.';
  }
  const lastError = l.lastError && typeof l.lastError.at === 'number' && (!readToday || l.lastError.at > l.readAt) && l.mode !== 'manual'
    ? 'Last log read failed: ' + l.lastError.message + ' (' + formatAgo(now - l.lastError.at) + ').'
    : null;
  return { ...today, source, sourceText, lastError, buys: source === 'log' && l.day === dayKey(now) ? nameBuys(l.buys, items) : [] };
}

function nameBuys(buys, items) {
  const itemNames = new Map();
  const shopNames = new Map();
  for (const it of items || []) {
    if (!itemNames.has(it.itemId)) itemNames.set(it.itemId, it.name);
    if (!shopNames.has(it.shopId)) shopNames.set(it.shopId, it.shopName);
  }
  return (Array.isArray(buys) ? buys : []).map((b) => ({
    shopName: shopNames.get(b.area) || 'Shop ' + b.area,
    itemName: itemNames.get(b.item) || 'Item ' + b.item,
    quantity: b.quantity,
  }));
}

// ---------------------------------------------------------------------------
// HTML

const btn = (action, label, extra = '') =>
  '<button type="button" class="tssm-btn" data-action="' + esc(action) + '"' + extra + '>' + esc(label) + '</button>';

export function renderStatus(status) {
  let html = '<dl class="tssm-status">';
  for (const [k, v] of status.rows) html += '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>';
  html += '</dl>';
  if (status.stopped && !status.keyProblem) html += btn('resume', 'Resume checking');
  else if (status.away) html += btn('resume', 'I\u2019m back: check now');
  return html;
}

// ' \u00b7 Market ...' at the end of a watch list row's meta line, coloured by gain or loss.
function marketSpan(r) {
  if (!r.marketText) return '';
  const cls = r.marketText === 'Not tradable' ? 'tssm-market' : 'tssm-market ' + (r.marketLoss ? 'tssm-loss' : 'tssm-gain');
  return ' \u00b7 <span class="' + cls + '">' + esc(r.marketText) + '</span>';
}

export function renderWatchList(groups) {
  if (groups.length === 0) return '<p class="tssm-muted">No items match.</p>';
  let html = '';
  for (const g of groups) {
    html += '<section class="tssm-group"><h4>' + esc(g.title) + ' <span class="tssm-muted">(' + g.rows.length + ')</span></h4><ul class="tssm-tiles">';
    for (const r of g.rows) {
      const where = g.id === 'watching' ? ' <span class="tssm-muted">' + esc(r.shopName) + '</span>' : '';
      const stock = r.stock === null ? '' : formatNumber(r.stock) + ' in stock \u00b7 ';
      html +=
        '<li class="tssm-item tssm-st-' + esc(r.status.code) + '">' +
        '<label class="tssm-check"><input type="checkbox" data-action="toggle-watch" data-key="' + esc(r.key) + '"' + (r.enabled ? ' checked' : '') + '>' +
        '<span class="tssm-name">' + esc(r.name) + where + '</span></label>' +
        '<span class="tssm-meta">' + esc(stock) + esc(formatMoney(r.price)) + ' \u00b7 ' + esc(r.status.label) + marketSpan(r) + '</span>' +
        (r.watched
          ? '<label class="tssm-min">Min stock <input type="number" inputmode="numeric" min="1" step="1" data-action="min-stock" data-key="' + esc(r.key) + '" value="' + esc(r.minStock) + '"></label>' +
            btn('remove-watch', 'Remove', ' data-key="' + esc(r.key) + '"')
          : '') +
        '</li>';
    }
    html += '</ul></section>';
  }
  return html;
}

export function renderToday(today) {
  return (
    '<p class="tssm-big">Bought today: <strong>' + esc(today.bought) + '</strong> of ' + esc(today.limit) + '</p>' +
    '<div class="tssm-row">' + btn('bought-minus', '\u2212') + btn('bought-plus', '+') +
    '<input type="number" inputmode="numeric" min="0" max="100" class="tssm-bought-input" aria-label="Bought today" placeholder="Set to\u2026">' +
    btn('bought-set', 'Set') + '</div>' +
    (today.buys && today.buys.length
      ? '<ul class="tssm-buys">' +
        today.buys.map((b) => '<li>' + esc(b.shopName) + ': ' + esc(formatNumber(b.quantity)) + ' \u00d7 ' + esc(b.itemName) + '</li>').join('') +
        '</ul>'
      : '') +
    '<p class="' + (today.source === 'manual' ? 'tssm-warn' : 'tssm-muted') + '">' + esc(today.sourceText || '') +
    (today.source === 'log' ? ' Changes made here are replaced at the next read.' : '') + '</p>' +
    (today.lastError ? '<p class="tssm-muted">' + esc(today.lastError) + '</p>' : '') +
    (today.source === 'manual' ? btn('retry-log', 'Try the log again') : '') +
    '<p class="tssm-muted">Resets in ' + esc(today.resetIn) + ' (00:00 TCT).</p>'
  );
}

export function renderOptions(o) {
  const check = (name, label, on) =>
    '<label class="tssm-check"><input type="checkbox" data-action="option" data-name="' + esc(name) + '"' + (on ? ' checked' : '') + '>' + esc(label) + '</label>';
  return (
    '<label class="tssm-field">Check every <input type="number" inputmode="numeric" min="' + MIN_INTERVAL_SEC + '" max="' + MAX_INTERVAL_SEC +
    '" step="5" data-action="option" data-name="intervalSec" value="' + esc(o.intervalSec) + '"> seconds (' + MIN_INTERVAL_SEC + '\u2013' + MAX_INTERVAL_SEC + ')</label>' +
    '<div class="tssm-row">' + check('sound', 'Sound', o.sound) + btn('test-sound', 'Test sound') + '</div>' +
    (o.canNotify ? check('notify', 'System notification', o.notify) : '') +
    check('alertOnLoad', 'Alert for items already in stock when Torn opens', o.alertOnLoad) +
    walletOption(o) +
    check('showMarket', 'Show market value (one API call per hour)', o.showMarket) +
    headsUpOption(o) +
    vaultOptions(o) +
    check('paused', 'Pause all checks', o.paused)
  );
}

// The vault buttons need the wallet amount, so they are disabled with a note while the wallet
// can't be read (option off, or the key can't read money).
function vaultOptions(o) {
  const blocked = o.canReadMoney === false || o.useWallet === false;
  return '<p class="tssm-muted">' + esc('Buttons in the alert when your wallet is short (the missing amount is copied, ready to paste):') + '</p>' +
    VAULT_LINKS.map((v) =>
      '<label class="tssm-check"><input type="checkbox" data-action="option" data-name="' + esc(v.name) + '"' +
      (o[v.name] ? ' checked' : '') + (blocked ? ' disabled' : '') + '>' + esc(v.option) + '</label>').join('') +
    (blocked ? '<p class="tssm-muted">' + esc('Needs "Show how many you can afford" and a Limited key') + '</p>' : '');
}

// Shown always; disabled with a note when the key can't read money. canReadMoney missing
// counts as allowed (the key info isn't known yet).
function walletOption(o) {
  const blocked = o.canReadMoney === false;
  return '<label class="tssm-check"><input type="checkbox" data-action="option" data-name="useWallet"' +
    (o.useWallet ? ' checked' : '') + (blocked ? ' disabled' : '') + '>' +
    esc('Show how many you can afford (reads your wallet; needs a Limited key)') + '</label>' +
    (blocked ? '<p class="tssm-muted">' + esc('Your key can\u2019t read money') + '</p>' : '');
}

// Shown always; disabled with a note when the key can't read travel. canReadTravel missing
// counts as allowed (the key info isn't known yet).
function headsUpOption(o) {
  const blocked = o.canReadTravel === false;
  return '<label class="tssm-check"><input type="checkbox" data-action="option" data-name="landingHeadsUp"' +
    (o.landingHeadsUp ? ' checked' : '') + (blocked ? ' disabled' : '') + '>' +
    esc('Check the shops 1 minute before you land in Torn (one extra call per flight)') + '</label>' +
    (blocked ? '<p class="tssm-muted">' + esc('Needs a Minimal key or better') + '</p>' : '');
}

// What each key level lets the script do, shown at the bottom of the API key tab.
const KEY_LEVELS_TABLE =
  '<p class="tssm-muted">Which features each API key level unlocks. A lower level still gets stock alerts; you count purchases by hand.</p>' +
  '<table class="tssm-levels"><thead><tr><th>Feature</th><th>Public / Minimal</th><th>Limited</th><th>Full</th></tr></thead><tbody>' +
  '<tr><td>Alerts when items are in stock. Pauses while you\u2019re travelling, abroad, in hospital or in jail</td><td>V</td><td>V</td><td>V</td></tr>' +
  '<tr><td>Shows in the alert if you have enough cash to buy the stock, and how many you can afford</td><td></td><td>V</td><td>V</td></tr>' +
  '<tr><td>Counts what you bought today from your Torn activity log and stops alerting once the daily limit is reached</td><td></td><td></td><td>V</td></tr>' +
  '</tbody></table>';

export function renderKey(k) {
  return renderKeyMain(k) + KEY_LEVELS_TABLE;
}

function renderKeyMain(k) {
  const access =
    (k.access ? '<p class="' + (k.accessWarn ? 'tssm-warn' : 'tssm-muted') + '">Access: ' + esc(k.access) + '</p>' : '') +
    (k.accessError ? '<p class="tssm-muted">Last access check failed: ' + esc(k.accessError) + '</p>' : '');
  if (!k.editable) {
    return '<p>API key: ' + (k.masked ? 'from Torn PDA (' + esc(k.masked) + ')' : 'not set') + '</p>' +
      (k.warning ? '<p class="tssm-warn">' + esc(k.warning) + '. Set it in Torn PDA\u2019s settings.</p>' : '') +
      access;
  }
  return (
    '<p>Saved key: ' + (k.masked ? esc(k.masked) : 'none') + '</p>' +
    (k.warning ? '<p class="tssm-warn">' + esc(k.warning) + '</p>' : '') +
    access +
    '<div class="tssm-row"><input type="password" class="tssm-key-input" autocomplete="off" spellcheck="false" maxlength="16" placeholder="16-character key" aria-label="API key">' +
    btn('key-save', 'Save') + (k.masked ? btn('key-remove', 'Remove') : '') + '</div>' +
    (k.message ? '<p class="' + (k.messageOk ? 'tssm-ok' : 'tssm-warn') + '">' + esc(k.message) + '</p>' : '') +
    '<p class="tssm-muted">Use a dedicated key named \u201cShop Monitor\u201d. It is kept in your userscript manager\u2019s storage and only sent to api.torn.com.</p>'
  );
}

// Why "You can buy now" is lower than stock and allowance allow, when the wallet is the reason.
function canBuyNote(vm, r) {
  if (vm.wallet === null || vm.wallet === undefined) return '';
  if (r.affordable === 0) return ': not enough cash on hand';
  if (r.walletLimited && r.canBuy > 0) return ' (wallet)';
  return '';
}

// The Wallet line: green "$250,000 \u00b7 enough for all 80" when the wallet buys everything stock
// and allowance allow, red "$1,000 \u00b7 add $200 for all 80" when it doesn't. Plain amount when
// there is nothing to buy or no price; no line at all without a (fresh) wallet.
function walletLine(vm, r) {
  if (vm.wallet === null || vm.wallet === undefined) return '';
  let text = formatMoney(vm.wallet);
  let cls = '';
  if (r.walletShort !== null && r.walletShort !== undefined && r.fullCount > 0) {
    const all = 'for all ' + formatNumber(r.fullCount);
    if (r.walletShort > 0) {
      text += ' \u00b7 add ' + formatMoney(r.walletShort) + ' ' + all;
      cls = 'tssm-warn';
    } else {
      text += ' \u00b7 enough ' + all;
      cls = 'tssm-ok';
    }
  }
  return '<dt>Wallet</dt><dd' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(text) + '</dd>';
}

export const SNOOZE_LABEL = 'Snooze ' + SNOOZE_MS / 60000 + ' min';

// The enabled vault buttons of a row whose wallet is short. A click copies the missing amount
// (plain digits, as the withdraw box takes it) and then opens the page (src/ui.js).
function vaultRow(r) {
  if (!r.vaults || !r.vaults.length) return '';
  const amount = String(Math.ceil(r.walletShort));
  const hint = 'Copies ' + formatMoney(r.walletShort) + ' to paste as the amount';
  return '<div class="tssm-row">' +
    r.vaults.map((v) =>
      '<a class="tssm-btn" href="' + esc(v.url) + '" data-action="vault" data-copy="' + esc(amount) + '" title="' + esc(hint) + '">' + esc(v.label) + '</a>').join('') +
    '<span class="tssm-muted">' + esc('copies ' + formatMoney(r.walletShort)) + '</span>' +
    '</div>';
}

export function renderPopup(vm) {
  if (!vm.rows.length) return '';
  let html =
    '<div class="tssm-popup-head"><strong>' + esc(vm.header || '(!) In stock') + '</strong>' +
    '<span class="tssm-popup-actions">' +
    '<button type="button" class="tssm-icon" data-action="minimize-popup" aria-label="Minimize" title="Minimize">\u2013</button>' +
    '<button type="button" class="tssm-icon" data-action="dismiss-all" aria-label="Dismiss all for the day" title="Dismiss all for the day">\u00d7</button></span></div>';
  for (const r of vm.rows) {
    html +=
      '<div class="tssm-alert-row">' +
      '<div class="tssm-alert-title"><strong>' + esc(r.name) + '</strong> <span class="tssm-muted">' + esc(r.shopName) + '</span></div>' +
      '<dl class="tssm-alert-grid">' +
      '<dt>' + (vm.stale ? 'Stock when checked' : 'In stock now') + '</dt><dd>' + esc(formatNumber(r.stock)) + '</dd>' +
      '<dt>Price each</dt><dd>' + esc(formatMoney(r.price)) + '</dd>' +
      (r.marketText
        ? '<dt>Market value</dt><dd class="tssm-market ' + (r.marketLoss ? 'tssm-loss' : 'tssm-gain') + '">' + esc(r.marketText) + '</dd>'
        : '') +
      '<dt>You can buy now</dt><dd>' + esc(formatNumber(r.canBuy) + canBuyNote(vm, r)) + '</dd>' +
      '<dt>Total cost</dt><dd>' + esc(formatMoney(r.totalCost)) + '</dd>' +
      walletLine(vm, r) +
      '<dt>Allowance left</dt><dd>' + esc(r.remaining) + ' of ' + DAILY_LIMIT + '</dd>' +
      '</dl>' +
      '<div class="tssm-row">' +
      // The shop link also snoozes the item (same SNOOZE_MS as the Snooze button), so the alert
      // comes back if the user forgets to buy. The click doesn't stop the link from opening.
      '<a class="tssm-btn tssm-primary" href="' + esc(r.link) + '" data-action="shop" data-key="' + esc(r.key) + '">' + esc(r.linkLabel) + '</a>' +
      btn('snooze', SNOOZE_LABEL, ' data-key="' + esc(r.key) + '"') +
      btn('dismiss', 'Dismiss for the day',' data-key="' + esc(r.key) + '"') +
      '</div>' +
      vaultRow(r) +
      '</div>';
  }
  html += '<p class="tssm-muted">Checked ' + esc(vm.checkedAgo) + (vm.stale ? ': stock may have changed since' : '') + '</p>';
  if (vm.footer) html += '<p class="tssm-muted">' + esc(vm.footer) + '</p>';
  return html;
}

// What the alert area shows: nothing, the popup, or (minimized) the floating button.
export function popupMode(rowCount, minimized) {
  if (!rowCount) return 'none';
  return minimized ? 'fab' : 'popup';
}

// The floating button in the bottom-right corner while the alert popup is minimized.
// A click opens the popup again (src/ui.js); the badge is the number of items in it.
export function renderPopupFab(count) {
  if (!count) return '';
  const label = 'Show in-stock alert (' + count + (count === 1 ? ' item)' : ' items)');
  return '<button type="button" class="tssm-fab" data-action="restore-popup" aria-label="' + esc(label) +
    '" title="' + esc(label) + '"><span class="tssm-logo" aria-hidden="true">TS</span>' +
    '<span class="tssm-fab-badge" aria-hidden="true">' + esc(formatNumber(count)) + '</span></button>';
}

// ---------------------------------------------------------------------------
// Midnight Cyan palette (Design A): the panel is dark navy in both Torn light and dark mode.
// Cyan is for the selected tab, primary buttons and watched in-stock items; text on cyan is navy.
// Styles. Everything is scoped under #tssm-root with tssm- class names, except the few rules
// for our row in Torn's sidebar, scoped under its own .tssm-nav class (src/sidebar.js).
// The panel has a fixed size and is always in the middle of the screen: only the section area
// (.tssm-main) scrolls, so the panel never moves or resizes when its content changes.

export const STYLES = `
#tssm-root { --tssm-bg: #17243a; --tssm-fg: #eaf4ff; --tssm-muted: #8fa6c1; --tssm-line: #2c3f5c;
  --tssm-accent: #5fe3ff; --tssm-accent-fg: #17243a; --tssm-ok: #6ee7b7; --tssm-warn: #ff8a80; --tssm-hold: #ffd166;
  --tssm-btn: #1f2f4a; --tssm-card: #22344f;
  font: 14px/1.4 Inter, system-ui, Arial, Helvetica, sans-serif; color: var(--tssm-fg); }
#tssm-root * { box-sizing: border-box; }
#tssm-root .tssm-panel, #tssm-root .tssm-popup { position: fixed; z-index: 2147483001; background: var(--tssm-bg);
  color: var(--tssm-fg); border: 1px solid var(--tssm-line); border-radius: 20px; box-shadow: 0 4px 16px rgba(0,0,0,.35); }
#tssm-root .tssm-backdrop { position: fixed; inset: 0; z-index: 2147483000; background: rgba(10,18,32,.55);
  backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); }
#tssm-root .tssm-panel { top: 50%; left: 50%; right: auto; transform: translate(-50%, -50%);
  width: min(960px, calc(100vw - 32px)); height: min(600px, calc(100vh - 32px)); overflow: hidden; padding: 0;
  display: flex; flex-direction: column; }
#tssm-root .tssm-panel > .tssm-panel-head { flex: none; min-height: 64px; margin: 0; padding: 0 16px 0 28px; border-bottom: 1px solid var(--tssm-line); }
#tssm-root .tssm-brand, #tssm-root .tssm-head-side { display: flex; align-items: center; gap: 10px; min-width: 0; }
#tssm-root .tssm-brand h3 { font-size: 18px; font-weight: 600; }
#tssm-root .tssm-logo { flex: none; width: 36px; height: 36px; border-radius: 10px; background: var(--tssm-accent); color: var(--tssm-accent-fg);
  font-weight: 700; display: flex; align-items: center; justify-content: center; }
#tssm-root .tssm-head-label { font-size: 13px; color: var(--tssm-muted); }
#tssm-root .tssm-pill { display: inline-block; font-size: 13px; font-weight: 600; padding: 6px 12px; border-radius: 999px; }
#tssm-root .tssm-pill-ok { background: var(--tssm-ok); color: #0b2a1f; }
#tssm-root .tssm-pill-snoozed, #tssm-root .tssm-pill-paused, #tssm-root .tssm-pill-retrying { background: var(--tssm-hold); color: #3a2a00; }
#tssm-root .tssm-pill-stopped { background: var(--tssm-warn); color: #3a0d0a; }
#tssm-root .tssm-pill-starting { background: var(--tssm-btn); color: var(--tssm-muted); border: 1px solid var(--tssm-line); }
#tssm-root .tssm-panel-body { flex: 1; display: flex; min-height: 0; }
#tssm-root .tssm-tabs { flex: none; width: 200px; padding: 24px 16px; border-right: 1px solid var(--tssm-line); display: flex; flex-direction: column; gap: 8px; overflow-y: auto; }
#tssm-root .tssm-tab { min-height: 44px; text-align: left; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--tssm-line);
  background: var(--tssm-btn); color: var(--tssm-fg); font: inherit; font-size: 14px; cursor: pointer; }
#tssm-root .tssm-tab[aria-selected="true"] { background: var(--tssm-accent); border-color: var(--tssm-accent); color: var(--tssm-accent-fg); font-weight: 600; }
#tssm-root .tssm-tab:focus-visible, #tssm-root .tssm-btn:focus-visible, #tssm-root .tssm-icon:focus-visible, #tssm-root .tssm-fab:focus-visible { outline: 2px solid var(--tssm-accent); outline-offset: 2px; }
#tssm-root .tssm-main { flex: 1; min-width: 0; overflow-y: auto; padding: 24px 28px; }
#tssm-root .tssm-section h2 { margin: 0 0 12px; font-size: 24px; font-weight: 600; }
#tssm-root .tssm-popup { top: 60px; right: 64px; width: 360px; max-height: calc(100vh - 80px); overflow-y: auto; padding: 12px; z-index: 2147483003; }
#tssm-root .tssm-popup-actions { display: flex; align-items: center; flex: none; }
#tssm-root .tssm-fab { position: fixed; right: 20px; bottom: 20px; z-index: 2147483003; width: 56px; height: 56px; padding: 0;
  border: 1px solid var(--tssm-line); border-radius: 16px; background: var(--tssm-bg); box-shadow: 0 4px 16px rgba(0,0,0,.35);
  display: flex; align-items: center; justify-content: center; cursor: pointer; }
#tssm-root .tssm-fab-badge { position: absolute; top: -4px; right: -4px; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 999px;
  background: var(--tssm-warn); color: #3a0d0a; font: bold 12px/22px Inter, system-ui, Arial, Helvetica, sans-serif; text-align: center; }
@keyframes tssm-pulse { 0% { box-shadow: 0 0 0 0 rgba(95,227,255,.7); } 100% { box-shadow: 0 0 0 14px rgba(95,227,255,0); } }
#tssm-root .tssm-fab-pulse { animation: tssm-pulse 1s ease-out 2; }
@media (prefers-reduced-motion: reduce) { #tssm-root .tssm-fab-pulse { animation: none; } }
#tssm-root [hidden] { display: none !important; }
#tssm-root h3 { margin: 0; font-size: 16px; }
#tssm-root h4 { margin: 12px 0 4px; font-size: 14px; }
#tssm-root .tssm-panel-head, #tssm-root .tssm-popup-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
#tssm-root .tssm-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 6px 0; }
#tssm-root .tssm-btn { min-height: 44px; min-width: 44px; padding: 0 12px; border: 1px solid var(--tssm-line); border-radius: 6px;
  background: var(--tssm-btn); color: var(--tssm-fg); font: inherit; cursor: pointer; text-decoration: none;
  display: inline-flex; align-items: center; justify-content: center; border-radius: 12px; }
#tssm-root .tssm-primary { background: var(--tssm-accent); color: var(--tssm-accent-fg); border-color: var(--tssm-accent); font-weight: bold; }
#tssm-root .tssm-header-pill { min-height: 36px; border-radius: 999px; border: 1px solid var(--tssm-accent); background: transparent; color: var(--tssm-accent); font: inherit; font-weight: bold; padding: 0 12px; cursor: pointer; }
#tssm-root .tssm-icon { min-width: 44px; min-height: 44px; border: 0; background: transparent; color: var(--tssm-fg); font-size: 22px; cursor: pointer; }
#tssm-root input[type=number], #tssm-root input[type=password], #tssm-root input[type=search] { min-height: 44px; padding: 0 8px; font: inherit;
  color: var(--tssm-fg); background: var(--tssm-bg); border: 1px solid var(--tssm-line); border-radius: 10px; }
#tssm-root input[type=number] { width: 90px; }
#tssm-root input[type=search], #tssm-root .tssm-key-input { flex: 1 1 160px; width: 100%; }
#tssm-root input[type=checkbox] { width: 20px; height: 20px; margin: 0 8px 0 0; flex: none; }
#tssm-root .tssm-check { display: flex; align-items: center; min-height: 44px; cursor: pointer; }
#tssm-root .tssm-field { display: block; margin: 6px 0; }
#tssm-root .tssm-status { display: grid; grid-template-columns: max-content 1fr; gap: 8px 16px; margin: 0 0 12px; padding: 14px 16px;
  border: 1px solid var(--tssm-line); border-radius: 14px; background: var(--tssm-card); }
#tssm-root .tssm-status dt, #tssm-root .tssm-alert-grid dt { color: var(--tssm-muted); }
#tssm-root .tssm-status dd, #tssm-root .tssm-alert-grid dd { margin: 0; }
#tssm-root .tssm-group ul { list-style: none; margin: 0; padding: 0; }
#tssm-root .tssm-item { border-bottom: 1px solid var(--tssm-line); padding: 4px 0; }
#tssm-root .tssm-meta { display: block; margin-left: 28px; color: var(--tssm-muted); font-size: 13px; }
#tssm-root .tssm-st-in .tssm-meta { color: var(--tssm-ok); }
#tssm-root .tssm-min { display: inline-flex; align-items: center; gap: 6px; margin: 4px 6px 0 28px; }
#tssm-root .tssm-muted { color: var(--tssm-muted); font-size: 13px; }
#tssm-root .tssm-buys { margin: 6px 0; padding-left: 20px; }
#tssm-root .tssm-warn { color: var(--tssm-warn); }
#tssm-root .tssm-ok { color: var(--tssm-ok); }
#tssm-root .tssm-gain { color: var(--tssm-ok); }
#tssm-root .tssm-loss { color: var(--tssm-warn); }
#tssm-root .tssm-levels { border-collapse: collapse; width: 100%; margin-top: 8px; font-size: 13px; color: var(--tssm-fg); }
#tssm-root .tssm-levels th, #tssm-root .tssm-levels td { border: 1px solid var(--tssm-line); padding: 6px 8px; text-align: center; color: var(--tssm-fg); background: transparent; }
#tssm-root .tssm-levels th:first-child, #tssm-root .tssm-levels td:first-child { text-align: left; }
#tssm-root .tssm-tiles { list-style: none; margin: 6px 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
#tssm-root .tssm-tiles .tssm-item { border: 1px solid var(--tssm-line); border-radius: 14px; background: var(--tssm-card); padding: 14px 16px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
#tssm-root .tssm-tiles .tssm-item.tssm-st-in:has(input:checked) { border-color: var(--tssm-accent); }
#tssm-root .tssm-tiles .tssm-item.tssm-st-in:has(input:checked) .tssm-meta { color: var(--tssm-accent); }
#tssm-root .tssm-tiles .tssm-meta, #tssm-root .tssm-tiles .tssm-min { margin-left: 0; }
#tssm-root .tssm-tiles .tssm-check { min-height: 44px; }
#tssm-root .tssm-tiles .tssm-name { font-weight: bold; }
#tssm-root .tssm-big { font-size: 16px; margin: 4px 0; }
#tssm-root .tssm-alert-row { border-top: 1px solid var(--tssm-line); padding: 8px 0; }
#tssm-root .tssm-alert-grid { display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; margin: 6px 0; }
#tssm-root .tssm-alert-grid dd { text-align: right; font-weight: bold; }
.tssm-nav .tssm-nav-badge { display: inline-block; margin-left: 6px; padding: 0 5px; min-width: 16px; border-radius: 999px;
  font: bold 11px/16px Arial, Helvetica, sans-serif; text-align: center; color: #17243a; background: #5fe3ff; vertical-align: middle; }
.tssm-nav .tssm-nav-badge.tssm-nav-stopped { color: #ffffff; background: #b3261e; }
.tssm-nav .tssm-nav-badge[hidden] { display: none !important; }
.tssm-nav .tssm-nav-icon { width: 16px; height: 16px; }
@media (max-width: 600px) {
  #tssm-root .tssm-panel { top: 0; left: 0; right: 0; bottom: 0; width: auto; height: auto; max-height: none; border-radius: 0; transform: none; }
  #tssm-root .tssm-panel > .tssm-panel-head { padding: 0 8px 0 16px; }
  #tssm-root .tssm-head-label { display: none; }
  #tssm-root .tssm-panel-body { flex-direction: column; }
  #tssm-root .tssm-tabs { width: auto; flex-direction: row; padding: 8px 12px; border-right: 0; border-bottom: 1px solid var(--tssm-line); overflow-x: auto; overflow-y: hidden; }
  #tssm-root .tssm-tab { flex: none; white-space: nowrap; }
  #tssm-root .tssm-main { padding: 16px; }
  #tssm-root .tssm-section h2 { font-size: 20px; }
  #tssm-root .tssm-tiles { grid-template-columns: minmax(0, 1fr); }
  #tssm-root .tssm-popup, #tssm-root.tssm-panel-open .tssm-popup { top: auto; left: 0; right: 0; bottom: 0; width: auto; max-height: 70vh; border-radius: 12px 12px 0 0; }
  #tssm-root .tssm-fab { right: 16px; bottom: 16px; }
}
`;
