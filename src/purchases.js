// Purchase count from the activity log (/v2/user/log?log=4200, "Item shop buy").
//
// The pure parts (URL, parsing, counting) take everything as arguments so they are tested
// in Node. The tracker keeps its schedule and the last read in shared localStorage, so every
// tab shows the same Today section. The count itself goes through setBought(), the same
// stored {day, bought} the manual buttons use; a manual change is replaced at the next read.
// Log entries hold item IDs, quantities and shop IDs only, never the key.
import { dayKey, dayStartMs, msUntilReset, classifyError, backoffDelay, DAILY_LIMIT } from './core.js';

export const LOG_TYPE_SHOP_BUY = 4200;
export const LOG_URL = 'https://api.torn.com/v2/user/log';
export const LOG_INTERVAL_MS = 2 * 60 * 1000;
export const LOG_FRESH_MS = 30 * 1000; // before an alert, a read older than this is repeated
export const LOG_LIMIT = 100; // each entry is at least 1 item and the day allows 100 items
export const PURCHASES_KEY = 'tssm.purchases';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// `from` is 00:00 TCT today in Unix seconds. Torn filters by it (confirmed in the live check);
// countToday filters by timestamp too, as a safety net.
export function logUrl(now) {
  return LOG_URL + '?log=' + LOG_TYPE_SHOP_BUY + '&from=' + Math.floor(dayStartMs(now) / 1000) + '&limit=' + LOG_LIMIT;
}

// Turns a log response into { ok: true, entries: [{id, timestamp, item, quantity, area}], skipped }
// or { ok: false, error: {code, message} } (Torn errors come with HTTP 200).
// Entries of another log type or with missing fields are skipped and counted, never thrown on.
export function parsePurchaseLog(json) {
  if (!json || typeof json !== 'object') return { ok: false, error: { code: null, message: 'Response is not a JSON object' } };
  if (json.error) {
    const code = isNum(json.error.code) ? json.error.code : null;
    return { ok: false, error: { code, message: String(json.error.error || 'Unknown API error') } };
  }
  if (!Array.isArray(json.log)) return { ok: false, error: { code: null, message: 'Response has no log list' } };
  const entries = [];
  let skipped = 0;
  for (const e of json.log) {
    const d = e && e.data;
    if (!e || !e.details || e.details.id !== LOG_TYPE_SHOP_BUY || !isNum(e.timestamp) || !d || !isNum(d.quantity) || d.quantity < 0) {
      skipped++;
      continue;
    }
    entries.push({
      id: typeof e.id === 'string' ? e.id : null,
      timestamp: e.timestamp,
      item: isNum(d.item) ? d.item : null,
      quantity: Math.floor(d.quantity),
      area: isNum(d.area) ? d.area : null,
    });
  }
  return { ok: true, entries, skipped };
}

// Adds up today's quantities (never the number of entries). Entries before 00:00 TCT are dropped.
// Returns { day, bought (0..100), total (uncapped), buys: [{area, item, quantity}] } with buys
// grouped by shop and item, in the order first seen (the log is newest first).
export function countToday(entries, now) {
  const fromSec = dayStartMs(now) / 1000;
  const groups = new Map();
  let total = 0;
  for (const e of entries || []) {
    if (!e || !isNum(e.timestamp) || e.timestamp < fromSec || !isNum(e.quantity)) continue;
    total += e.quantity;
    const k = e.area + ':' + e.item;
    const g = groups.get(k);
    if (g) g.quantity += e.quantity;
    else groups.set(k, { area: e.area, item: e.item, quantity: e.quantity });
  }
  return { day: dayKey(now), bought: Math.min(DAILY_LIMIT, total), total, buys: Array.from(groups.values()) };
}

function readJson(storage, key) {
  try {
    const raw = storage.getItem(key);
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

// Stored state (shared by all tabs):
//   { mode: 'log' | 'manual' | null, reason, day, readAt, nextAt, failCount, lastError: {at, message}, buys }
//   mode 'manual': the log can't be used with this key (for example code 16, access level too low);
//   no more reads until reset() (a new key saved, or Resume).
//
// deps = { storage, api (fetchPurchaseLog), clock, setBought(n, at), intervalMs?,
//   logBlockedReason?: () => string | null - why this key can't read the log (known before any
//   call, from the key's access level); null when it may be tried }
export function createPurchaseTracker({ storage, api, clock, setBought, intervalMs = LOG_INTERVAL_MS, logBlockedReason }) {
  function get() {
    return readJson(storage, PURCHASES_KEY) || {};
  }

  function update(patch) {
    const next = { ...get(), ...patch };
    storage.setItem(PURCHASES_KEY, JSON.stringify(next));
    return next;
  }

  const canRead = () => get().mode !== 'manual';

  function isDue(now) {
    const s = get();
    return s.mode !== 'manual' && (!isNum(s.nextAt) || now >= s.nextAt);
  }

  // A successful read from today, recent enough to trust right before an alert.
  function isFresh(now) {
    const s = get();
    return s.mode === 'log' && isNum(s.readAt) && now - s.readAt <= LOG_FRESH_MS && dayKey(s.readAt) === dayKey(now);
  }

  const blockedReason = () => (logBlockedReason ? logBlockedReason() : null);

  // One log call, or none when the key is known not to allow it. Returns 'read', 'failed' or 'manual'.
  async function read() {
    const blocked = blockedReason();
    if (blocked) {
      update({ mode: 'manual', reason: blocked, nextAt: null, failCount: 0, lastError: null });
      return 'manual';
    }
    let r;
    try {
      r = await api.fetchPurchaseLog(clock.now());
    } catch (e) {
      r = { ok: false, error: { code: null, kind: 'network', message: e && e.message ? e.message : 'Log read failed' } };
    }
    const t = clock.now();
    if (r.ok) {
      const c = countToday(r.entries, t);
      setBought(c.bought, t);
      update({ mode: 'log', reason: null, day: c.day, readAt: t, nextAt: t + intervalMs, failCount: 0, lastError: null, buys: c.buys });
      return 'read';
    }
    const code = r.error ? r.error.code : null;
    const c = classifyError(code);
    const lastError = { at: t, message: (r.error && r.error.message) || c.reason };
    if (c.action === 'stop') {
      // Confirmed in the live check: reading the log needs a Full Access key.
      const reason = code === 16 ? 'your key\u2019s access level is too low for the activity log. A Full Access key is required' : c.reason;
      update({ mode: 'manual', reason, nextAt: null, failCount: 0, lastError });
      return 'manual';
    }
    const s = get();
    let failCount = s.failCount || 0;
    let delay;
    if (c.action === 'wait') delay = c.delayMs;
    else if (c.action === 'untilReset') delay = msUntilReset(t);
    else delay = backoffDelay(++failCount);
    update({ nextAt: t + Math.max(delay, intervalMs), failCount, lastError });
    return 'failed';
  }

  // After a new key is saved or Resume is pressed: try the log again at the next tick.
  function reset() {
    const s = get();
    update({ mode: s.mode === 'manual' ? null : s.mode || null, reason: null, nextAt: null, failCount: 0 });
  }

  return { get, isDue, isFresh, canRead, blockedReason, read, reset };
}
