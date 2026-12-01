// Pure logic: parsing, alert decisions, amounts, Torn day, errors, catalog merge.
// No DOM, no network, no timers: everything here takes its inputs (including "now")
// as arguments so it can be tested in Node.

export const DAILY_LIMIT = 100;
export const MIN_INTERVAL_SEC = 30; // Torn caches each response for 29 s
export const MAX_INTERVAL_SEC = 300;
export const DEFAULT_INTERVAL_SEC = 30;
export const SNOOZE_MS = 10 * 60 * 1000;
export const STALE_MS = 2 * 60 * 1000; // never show older stock as "in stock now"
export const DAY_MS = 24 * 60 * 60 * 1000;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function itemKey(shopId, itemId) {
  return shopId + ':' + itemId;
}

// ---------------------------------------------------------------------------
// Response parsing

// Turns a /v2/torn/cityshops response into
//   { ok: true, shops: [{id, name}], items: Map<key, {itemId, name, shopId, shopName, price, stock, stockDefault}>, skipped }
// or { ok: false, error: {code, message} } when Torn returned an error body (it does so with HTTP 200).
// Shops or items with missing/invalid fields are skipped and counted, never thrown on.
export function parseCityShops(json) {
  if (!json || typeof json !== 'object') {
    return { ok: false, error: { code: null, message: 'Response is not a JSON object' } };
  }
  if (json.error) {
    const code = isNum(json.error.code) ? json.error.code : null;
    return { ok: false, error: { code, message: String(json.error.error || 'Unknown API error') } };
  }
  if (!Array.isArray(json.cityshops)) {
    return { ok: false, error: { code: null, message: 'Response has no cityshops list' } };
  }
  const shops = [];
  const items = new Map();
  let skipped = 0;
  for (const shop of json.cityshops) {
    if (!shop || !isNum(shop.id)) {
      skipped++;
      continue;
    }
    const shopName = typeof shop.name === 'string' ? shop.name : 'Shop ' + shop.id;
    shops.push({ id: shop.id, name: shopName });
    for (const it of Array.isArray(shop.items) ? shop.items : []) {
      const current = it && it.stock ? it.stock.current : undefined;
      if (!it || !isNum(it.id) || !isNum(current)) {
        skipped++;
        continue;
      }
      items.set(itemKey(shop.id, it.id), {
        itemId: it.id,
        name: typeof it.name === 'string' ? it.name : 'Item ' + it.id,
        shopId: shop.id,
        shopName,
        price: isNum(it.price) ? it.price : null,
        stock: Math.max(0, current),
        stockDefault: isNum(it.stock.default) ? it.stock.default : null,
      });
    }
  }
  return { ok: true, shops, items, skipped };
}

// ---------------------------------------------------------------------------
// Catalog merge

// Merges live data into the catalog.
//   catalog: hardcoded items; extras: stored "extra items" from earlier checks.
// Returns { items, extras, added }:
//   items  - catalog + extras + new live items, prices taken from the live data when present
//   extras - updated stored extra list (items the hardcoded catalog doesn't have)
//   added  - items seen for the first time in this response
// Items are keyed by shopId + itemId, never by name.
export function mergeCatalog(catalog, extras, parsed) {
  const byKey = new Map();
  for (const it of catalog) byKey.set(itemKey(it.shopId, it.itemId), { ...it });
  const known = new Set(byKey.keys());
  const nextExtras = [];
  for (const it of extras || []) {
    const k = itemKey(it.shopId, it.itemId);
    if (known.has(k)) continue; // now part of the hardcoded catalog
    byKey.set(k, { ...it });
    nextExtras.push({ ...it });
    known.add(k);
  }
  const added = [];
  if (parsed && parsed.ok) {
    for (const [k, live] of parsed.items) {
      const existing = byKey.get(k);
      if (existing) {
        if (live.price !== null) existing.price = live.price;
        continue;
      }
      const entry = {
        itemId: live.itemId,
        name: live.name,
        shopId: live.shopId,
        shopName: live.shopName,
        price: live.price,
        source: 'live',
      };
      byKey.set(k, entry);
      nextExtras.push({ ...entry });
      added.push({ ...entry });
    }
    // Keep stored extras' prices current too.
    for (const ex of nextExtras) {
      const live = parsed.items.get(itemKey(ex.shopId, ex.itemId));
      if (live && live.price !== null) ex.price = live.price;
    }
  }
  return { items: Array.from(byKey.values()), extras: nextExtras, added };
}

// ---------------------------------------------------------------------------
// Amounts

// min(stock, limit - bought), capped by what the wallet pays for when it is known, and its
// total cost. Never negative. wallet: dollars, or null/missing (unknown: not used).
// Without a wallet the result is { remaining, canBuy, totalCost } as before; with one it also
// has affordable (how many the wallet pays for, null without a price) and walletLimited (the
// wallet, not stock or allowance, is what limits canBuy). Without a price the wallet is ignored.
export function computeAmounts({ stock, price, bought, limit = DAILY_LIMIT, wallet = null }) {
  const remaining = Math.max(0, limit - Math.max(0, bought || 0));
  const byStock = Math.max(0, Math.min(Math.max(0, stock || 0), remaining));
  if (!isNum(wallet)) return { remaining, canBuy: byStock, totalCost: isNum(price) ? byStock * price : null };
  let canBuy = byStock;
  let affordable = null;
  if (wallet >= 0 && isNum(price) && price > 0) {
    affordable = Math.floor(wallet / price);
    canBuy = Math.min(byStock, affordable);
  }
  const totalCost = isNum(price) ? canBuy * price : null;
  // fullCount/fullCost: what stock and allowance allow, before the wallet cap. walletShort: how
  // much more cash buys all of it (0 when the wallet is enough; null without a usable price).
  const fullCost = isNum(price) ? byStock * price : null;
  return {
    remaining, canBuy, totalCost,
    walletLimited: affordable !== null && affordable < byStock, affordable,
    fullCount: byStock, fullCost,
    walletShort: affordable !== null ? Math.max(0, fullCost - wallet) : null,
  };
}

// ---------------------------------------------------------------------------
// Torn day (TCT equals UTC)

export function dayKey(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function dayStartMs(nowMs) {
  return Math.floor(nowMs / DAY_MS) * DAY_MS;
}

export function msUntilReset(nowMs) {
  return dayStartMs(nowMs) + DAY_MS - nowMs;
}

// Stored count is {day, bought}. A count from another day is worth 0 today.
export function currentCount(stored, nowMs) {
  const today = dayKey(nowMs);
  if (!stored || stored.day !== today || !isNum(stored.bought)) return { day: today, bought: 0 };
  return { day: today, bought: Math.min(DAILY_LIMIT, Math.max(0, Math.floor(stored.bought))) };
}

// 1200 -> '1,200', -1500 -> '-1,500', anything not a finite number -> '?'.
export function formatNumber(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '?';
  const s = String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (n < 0 ? '-' : '') + s;
}

export function formatMoney(n) {
  return typeof n === 'number' && Number.isFinite(n) ? '$' + formatNumber(n) : '?';
}

export function formatDuration(ms) {
  const totalMin = Math.max(0, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? h + ' h ' + m + ' min' : m + ' min';
}

// ---------------------------------------------------------------------------
// Alert decisions

// Per watched item we keep a record { state, notified, snoozeUntil, mutedDay? }.
//   state:    'in' (stock >= minStock), 'out' (listed, below minStock) or 'notListed'
//   notified: an alert was shown (or deliberately skipped on load) for the current 'in' spell
//   mutedDay: the Torn day (dayKey) the user dismissed the item on; set only while muted
// An alert fires when an item is 'in' and not yet notified, unless it is snoozed, the user
// is travelling, or today's allowance is used up. In those cases `notified` stays false,
// so the alert fires on the first check after the hold ends, if the item is still in stock.
// Going 'out' or 'notListed' re-arms the item.
// A dismissed item is muted until 00:00 TCT: no alert at all that day, whatever its stock
// does. It stays armed meanwhile, so it alerts on the first check of the next day if in stock.

export function itemState(parsed, entry) {
  const live = parsed.items.get(itemKey(entry.shopId, entry.itemId));
  if (!live) return { state: 'notListed', live: null };
  const min = Math.max(1, entry.minStock || 1);
  return { state: live.stock >= min ? 'in' : 'out', live };
}

// input: {
//   watchList: [{itemId, shopId, enabled, minStock}],
//   parsed:    result of parseCityShops (ok),
//   records:   { [key]: {state, notified, snoozeUntil} } from earlier checks (may be empty),
//   now, bought, travelling, alertOnLoad (default true)
// }
// returns { records, alerts: [{key, entry, live, amounts}], held: [{key, reason}] }
export function decideAlerts(input) {
  const { watchList, parsed, now, bought = 0, travelling = false } = input;
  const alertOnLoad = input.alertOnLoad !== false;
  const prev = input.records || {};
  const records = {};
  const alerts = [];
  const held = [];
  const remaining = Math.max(0, DAILY_LIMIT - bought);
  const today = dayKey(now);

  for (const entry of watchList) {
    const key = itemKey(entry.shopId, entry.itemId);
    const old = prev[key];
    if (entry.enabled === false) {
      if (old) records[key] = { ...old };
      continue;
    }
    const { state, live } = itemState(parsed, entry);
    const rec = {
      state,
      notified: old ? !!old.notified : false,
      snoozeUntil: old && old.snoozeUntil > now ? old.snoozeUntil : 0,
    };
    if (isMuted(old, now)) {
      rec.mutedDay = today;
      rec.notified = false;
      records[key] = rec;
      continue;
    }
    if (state !== 'in') {
      rec.notified = false;
      records[key] = rec;
      continue;
    }
    if (!old && !alertOnLoad) rec.notified = true; // already in stock at load, user opted out
    if (!rec.notified) {
      let reason = null;
      if (rec.snoozeUntil > now) reason = 'snoozed';
      else if (travelling) reason = 'travelling';
      else if (remaining <= 0) reason = 'limitReached';
      if (reason) {
        held.push({ key, reason });
      } else {
        rec.notified = true;
        alerts.push({ key, entry, live, amounts: computeAmounts({ stock: live.stock, price: live.price, bought }) });
      }
    }
    records[key] = rec;
  }
  return { records, alerts, held };
}

// Snooze: silence this item for 10 min, then alert again if it is still in stock.
export function snoozeRecord(rec, now) {
  return { ...(rec || { state: 'in' }), notified: false, snoozeUntil: now + SNOOZE_MS };
}

// Dismiss: no new alert for this item until 00:00 TCT. Replaces any snooze.
export function dismissRecord(rec, now) {
  return { ...(rec || { state: 'in' }), notified: true, snoozeUntil: 0, mutedDay: dayKey(now) };
}

// True while the item is dismissed for the current Torn day.
export function isMuted(rec, now) {
  return !!rec && rec.mutedDay === dayKey(now);
}

// For a fresh start (Torn was closed): drop all alert states except the user's own holds,
// today's dismissals and snoozes that haven't run out, so reopening Torn doesn't bring back
// alerts the user dismissed for the day or snoozed a moment ago.
export function keepUserHolds(records, now) {
  const kept = {};
  for (const [key, rec] of Object.entries(records || {})) {
    if (!rec) continue;
    const hold = {};
    if (isMuted(rec, now)) hold.mutedDay = rec.mutedDay;
    if (isNum(rec.snoozeUntil) && rec.snoozeUntil > now) hold.snoozeUntil = rec.snoozeUntil;
    if (Object.keys(hold).length) kept[key] = hold;
  }
  return kept;
}

export function isStale(fetchedAt, now) {
  return !isNum(fetchedAt) || now - fetchedAt > STALE_MS;
}

export function hasActiveWatch(watchList) {
  return Array.isArray(watchList) && watchList.some((e) => e && e.enabled !== false);
}

export function clampInterval(sec) {
  if (!isNum(sec)) return DEFAULT_INTERVAL_SEC;
  return Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, Math.round(sec)));
}

// ---------------------------------------------------------------------------
// Errors and backoff

const STOP_REASONS = {
  1: 'API key rejected (key is empty)',
  2: 'API key rejected',
  10: 'Key owner is in federal jail',
  13: 'Key owner is inactive',
  16: 'Key access level is too low',
  18: 'API key is paused',
};

// Maps an error code (null for network / timeout / invalid JSON) to an action:
//   { action: 'stop', reason, keyProblem }        - stop all checks until the user acts
//   { action: 'wait', delayMs, reason }           - fixed wait, then carry on (no backoff step)
//   { action: 'untilReset', reason }              - stop until 00:00 TCT
//   { action: 'backoff', reason, unknown? }       - use backoffDelay
export function classifyError(code) {
  if (code === 1 || code === 2) return { action: 'stop', reason: STOP_REASONS[code], keyProblem: true };
  if (code in STOP_REASONS) return { action: 'stop', reason: STOP_REASONS[code], keyProblem: false };
  if (code === 5) return { action: 'wait', delayMs: 60 * 1000, reason: 'Torn rate limit hit' };
  if (code === 8) return { action: 'wait', delayMs: 10 * 60 * 1000, reason: 'IP blocked by Torn' };
  if (code === 9) return { action: 'backoff', reason: 'Torn API is disabled' };
  if (code === 17) return { action: 'backoff', reason: 'Torn backend error' };
  if (code === 14) return { action: 'untilReset', reason: 'Daily read limit reached' };
  if (code === null || code === undefined) return { action: 'backoff', reason: 'Network error' };
  return { action: 'backoff', reason: 'Unknown API error code ' + code, unknown: true };
}

// failCount is the number of failures in a row (1 for the first): 30 s, 60 s, 120 s, then 5 min.
export function backoffDelay(failCount) {
  const steps = [30, 60, 120];
  const sec = failCount >= 1 && failCount <= steps.length ? steps[failCount - 1] : 300;
  return sec * 1000;
}

// Decides when to check next after a result.
//   sched:  { failCount }
//   result: { ok: true } or { ok: false, error: {code, message} }
// returns { failCount, delayMs, stopped: null | {reason, keyProblem}, status }
export function planNext(sched, result, now, intervalSec) {
  const intervalMs = clampInterval(intervalSec) * 1000;
  if (result.ok) return { failCount: 0, delayMs: intervalMs, stopped: null, status: 'ok' };
  const c = classifyError(result.error ? result.error.code : null);
  const failCount = (sched && sched.failCount) || 0;
  if (c.action === 'stop') {
    return { failCount, delayMs: null, stopped: { reason: c.reason, keyProblem: c.keyProblem }, status: c.reason };
  }
  if (c.action === 'wait') return { failCount, delayMs: Math.max(c.delayMs, intervalMs), stopped: null, status: c.reason };
  if (c.action === 'untilReset') return { failCount, delayMs: msUntilReset(now), stopped: null, status: c.reason };
  const n = failCount + 1;
  return { failCount: n, delayMs: Math.max(backoffDelay(n), intervalMs), stopped: null, status: c.reason };
}

// ---------------------------------------------------------------------------
// Key handling

export function isValidKeyFormat(key) {
  return typeof key === 'string' && /^[A-Za-z0-9]{16}$/.test(key);
}

export function maskKey(key) {
  if (typeof key !== 'string' || key.length === 0) return '';
  return key.slice(0, 4) + '\u2026';
}

// Short tag (FNV-1a 32-bit, 8 hex characters) that tells whether stored data belongs to a key.
// The key can't be read back from it. Never shown.
export function keyTag(key) {
  const s = String(key || '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

// Replaces every occurrence of the key in a text with its masked form.
export function maskSecrets(text, key) {
  const s = String(text);
  if (typeof key !== 'string' || key.length < 4) return s;
  return s.split(key).join(maskKey(key));
}

// Logger that never writes the key. `sink` defaults to console; getKey returns the current key.
export function createLogger(getKey, sink) {
  const out = sink || console;
  const fmt = (args) => maskSecrets(args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' '), getKey());
  return {
    info: (...a) => out.log('[tssm] ' + fmt(a)),
    warn: (...a) => out.warn('[tssm] ' + fmt(a)),
    error: (...a) => out.error('[tssm] ' + fmt(a)),
  };
}

function safeJson(v) {
  if (v instanceof Error) return v.name + ': ' + v.message;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

// ---------------------------------------------------------------------------
// Call counter (timestamps of API calls, shared between tabs)

export function recordCall(calls, now) {
  return pruneCalls(calls, now).concat(now);
}

export function pruneCalls(calls, now) {
  return (Array.isArray(calls) ? calls : []).filter((t) => isNum(t) && now - t < 60 * 1000);
}

export function callsInLastMinute(calls, now) {
  return pruneCalls(calls, now).length;
}
