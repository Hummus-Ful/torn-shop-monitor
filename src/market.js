// Torn's market value of the watched items, from /v2/torn/{ids}/items (any key, Public included).
//
// One call reads every watched item (up to MARKET_BATCH IDs per call), at most once an hour while
// checking runs, so the watch list and the alert popup can say whether an item is worth the trip:
// "Market $4,950 \u00b7 +$2,450 each (x2.0)".
//
// Only id, is_tradable and value.market_price are read. The deprecated value fields (Torn removes
// them on 2027-01-01) are never used; a test checks this file never names them.
// State lives in shared localStorage (MARKET_KEY), so every tab shows the same values. It never
// holds the key. A failed read only delays the next read; it never affects the stock checks.
import { backoffDelay, formatMoney } from './core.js';

export const ITEMS_URL = 'https://api.torn.com/v2/torn/';
export const MARKET_KEY = 'tssm.market'; // shared localStorage, all tabs
export const MARKET_MAX_AGE_MS = 60 * 60 * 1000; // read again after an hour
export const MARKET_RETRY_MS = 15 * 60 * 1000; // after a failed read
export const MARKET_BATCH = 100;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Positive whole item IDs, without repeats, smallest first.
export function cleanIds(ids) {
  const out = new Set();
  for (const id of Array.isArray(ids) ? ids : []) if (Number.isInteger(id) && id > 0) out.add(id);
  return Array.from(out).sort((a, b) => a - b);
}

// Sorted, so the URL is the same for the same items (Torn caches each URL for 29 s).
export function itemsUrl(ids) {
  return ITEMS_URL + cleanIds(ids).join(',') + '/items';
}

// Turns a /v2/torn/{ids}/items response into
//   { ok: true, values: { [itemId]: { market, tradable } } }
//   { ok: false, error: { code, message } }   - code: Torn error code, or null for a malformed body
// market is null when Torn gives no market value (0: the item doesn't trade).
export function parseItemValues(json) {
  if (!isObj(json)) return { ok: false, error: { code: null, message: 'Response is not a JSON object' } };
  if (json.error) {
    const code = isNum(json.error.code) ? json.error.code : null;
    return { ok: false, error: { code, message: String(json.error.error || 'Unknown API error') } };
  }
  if (!Array.isArray(json.items)) return { ok: false, error: { code: null, message: 'Response has no items list' } };
  const values = {};
  for (const it of json.items) {
    if (!isObj(it) || !isNum(it.id)) continue;
    const price = isObj(it.value) ? it.value.market_price : null;
    values[it.id] = { market: isNum(price) && price > 0 ? price : null, tradable: it.is_tradable === true };
  }
  return { ok: true, values };
}

// { market, diff, ratio } per item, or null when the shop price or the market value is unknown.
export function marketFigures(price, market) {
  if (!isNum(price) || !isNum(market) || price <= 0 || market <= 0) return null;
  return { market, diff: market - price, ratio: market / price };
}

const signedMoney = (n) => (n < 0 ? '-' : '+') + formatMoney(Math.abs(n));

// 'Market $4,950 \u00b7 +$2,450 each (x2.0)', or '' without figures.
export function formatMarket(fig) {
  if (!fig) return '';
  return 'Market ' + formatMoney(fig.market) + ' \u00b7 ' + signedMoney(fig.diff) + ' each (x' + fig.ratio.toFixed(1) + ')';
}

// '$4,950 (+$2,450 each, x2.0)' for the popup's Market value line, or '' without figures.
export function formatMarketShort(fig) {
  if (!fig) return '';
  return formatMoney(fig.market) + ' (' + signedMoney(fig.diff) + ' each, x' + fig.ratio.toFixed(1) + ')';
}

function readJson(storage, key) {
  try {
    const raw = storage.getItem(key);
    const v = raw ? JSON.parse(raw) : null;
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
}

// Stored in MARKET_KEY:
//   { values: { [id]: { market, tradable } }, readAt, ids: [id], nextTryAt, failCount, lastError }
//
// deps = {
//   storage,                      // localStorage
//   api,                          // fetchItemValues(ids)
//   clock,                        // { now }
//   watchedIds: () => number[],   // item IDs of the switched-on watched items
// }
export function createMarketTracker({ storage, api, clock, watchedIds }) {
  const get = () => readJson(storage, MARKET_KEY);
  const save = (s) => storage.setItem(MARKET_KEY, JSON.stringify(s));
  const ids = () => cleanIds(watchedIds());

  // A read is due when something is watched, no failed read is being waited out, and the values
  // are missing, an hour old, or don't cover a newly watched item.
  function isDue(now) {
    const want = ids();
    if (!want.length) return false;
    const s = get();
    if (now < (s.nextTryAt || 0)) return false;
    if (!isNum(s.readAt) || now - s.readAt >= MARKET_MAX_AGE_MS) return true;
    const have = new Set(Array.isArray(s.ids) ? s.ids : []);
    return want.some((id) => !have.has(id));
  }

  // One call per MARKET_BATCH IDs (normally exactly one). Resolves { result, calls }, result
  // 'read', 'failed' or 'idle' (nothing watched). A failure keeps the old values; key problems
  // are left to the stock check, which stops checking.
  async function read() {
    const want = ids();
    if (!want.length) return { result: 'idle', calls: 0 };
    const values = {};
    let calls = 0;
    let error = null;
    for (let i = 0; i < want.length && !error; i += MARKET_BATCH) {
      calls++;
      let r;
      try {
        r = await api.fetchItemValues(want.slice(i, i + MARKET_BATCH));
      } catch (e) {
        r = { ok: false, error: { code: null, message: e && e.message ? e.message : 'Market value read failed' } };
      }
      if (r && r.ok) Object.assign(values, r.values);
      else error = (r && r.error) || { code: null, message: 'Market value read failed' };
    }
    const t = clock.now();
    const s = get();
    if (error) {
      const failCount = (s.failCount || 0) + 1;
      save({
        ...s,
        values: isObj(s.values) ? s.values : {},
        failCount,
        nextTryAt: t + Math.max(MARKET_RETRY_MS, backoffDelay(failCount)),
        lastError: { at: t, code: isNum(error.code) ? error.code : null, message: String(error.message || 'Market value read failed') },
      });
      return { result: 'failed', calls };
    }
    // Every watched item was just read: values of items no longer watched are dropped.
    save({ values, readAt: t, ids: want, nextTryAt: null, failCount: 0, lastError: null });
    return { result: 'read', calls };
  }

  function value(itemId) {
    const v = values()[itemId];
    return isObj(v) ? v : null;
  }

  function values() {
    const s = get();
    return isObj(s.values) ? s.values : {};
  }

  // After Save or Resume: forget the wait after failed reads.
  function reset() {
    const s = get();
    if (s.nextTryAt || s.failCount) save({ ...s, nextTryAt: null, failCount: 0 });
  }

  return { get, isDue, read, value, values, reset };
}
