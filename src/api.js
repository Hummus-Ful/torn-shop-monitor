// Torn API client for /v2/torn/cityshops, item market values (/v2/torn/{ids}/items), the purchase log (/v2/user/log?log=4200), the
// user's status (/v2/user/basic, or /v2/user?selections=basic,... with extras) and the key's access level (/v2/key/info).
// It gets its `request(url, headers)` function from the platform layer (or a fake in tests),
// so it never touches the network by itself. The key goes only in the Authorization header.
import { parseCityShops, isValidKeyFormat, createLogger } from './core.js';
import { logUrl, parsePurchaseLog } from './purchases.js';
import { statusUrl, parseUserStatus } from './travel.js';
import { KEY_INFO_URL, parseKeyInfo } from './keyinfo.js';
import { itemsUrl, parseItemValues } from './market.js';

export const CITYSHOPS_URL = 'https://api.torn.com/v2/torn/cityshops';

// Result shapes:
//   { ok: true, parsed }                                   - parsed: see parseCityShops
//   { ok: false, error: { code, kind, message } }          - code: Torn error code or null
//     kind: 'no-key' | 'api' | 'network' | 'timeout' | 'invalid-json' | 'invalid-response' | 'blocked' | 'no-transport'
export function createApiClient({ request, getKey, log }) {
  const logger = log || createLogger(getKey);

  async function getJson(url, key) {
    let res;
    try {
      res = await request(url, { Authorization: 'ApiKey ' + key });
    } catch (e) {
      const kind = (e && e.kind) || 'network';
      logger.warn('Request failed (' + kind + '):', e && e.message ? e.message : String(e));
      return { ok: false, error: { code: null, kind, message: (e && e.message) || 'Network error' } };
    }
    try {
      return { ok: true, json: JSON.parse(res.text) };
    } catch {
      logger.warn('Invalid JSON, HTTP', res.status);
      return { ok: false, error: { code: null, kind: 'invalid-json', message: 'Invalid JSON (HTTP ' + res.status + ')' } };
    }
  }

  async function fetchCityShops() {
    const key = getKey();
    if (!key) return { ok: false, error: { code: 1, kind: 'no-key', message: 'No API key set' } };
    const r = await getJson(CITYSHOPS_URL, key);
    if (!r.ok) return r;
    const parsed = parseCityShops(r.json);
    if (!parsed.ok) {
      const kind = parsed.error.code === null ? 'invalid-response' : 'api';
      logger.warn('API error', parsed.error.code, parsed.error.message);
      return { ok: false, error: { ...parsed.error, kind } };
    }
    return { ok: true, parsed };
  }

  // Today's "Item shop buy" entries. Same result shapes, with `entries` instead of `parsed`.
  async function fetchPurchaseLog(now) {
    const key = getKey();
    if (!key) return { ok: false, error: { code: 1, kind: 'no-key', message: 'No API key set' } };
    const r = await getJson(logUrl(now), key);
    if (!r.ok) return r;
    const parsed = parsePurchaseLog(r.json);
    if (!parsed.ok) {
      const kind = parsed.error.code === null ? 'invalid-response' : 'api';
      logger.warn('Log API error', parsed.error.code, parsed.error.message);
      return { ok: false, error: { ...parsed.error, kind } };
    }
    return { ok: true, entries: parsed.entries };
  }

  // The user's status (Okay, Traveling, Abroad, Hospital, ...). Same result shapes, with `status`
  // and `extra` ({ wallet, travel }). `extras` adds selections to the same call (see statusUrl).
  async function fetchStatus(extras = []) {
    const key = getKey();
    if (!key) return { ok: false, error: { code: 1, kind: 'no-key', message: 'No API key set' } };
    const r = await getJson(statusUrl(extras), key);
    if (!r.ok) return r;
    const parsed = parseUserStatus(r.json);
    if (!parsed.ok) {
      const kind = parsed.error.code === null ? 'invalid-response' : 'api';
      logger.warn('Status API error', parsed.error.code, parsed.error.message);
      return { ok: false, error: { ...parsed.error, kind } };
    }
    return { ok: true, status: parsed.status, extra: parsed.extra };
  }

  // What the key may read. Same result shapes, with `info` (see parseKeyInfo).
  async function fetchKeyInfo() {
    const key = getKey();
    if (!key) return { ok: false, error: { code: 1, kind: 'no-key', message: 'No API key set' } };
    const r = await getJson(KEY_INFO_URL, key);
    if (!r.ok) return r;
    const parsed = parseKeyInfo(r.json);
    if (!parsed.ok) {
      const kind = parsed.error.code === null ? 'invalid-response' : 'api';
      logger.warn('Key info API error', parsed.error.code, parsed.error.message);
      return { ok: false, error: { ...parsed.error, kind } };
    }
    return { ok: true, info: parsed.info };
  }

  // Market value of some items (see market.js). Same result shapes, with `values`.
  async function fetchItemValues(ids) {
    const key = getKey();
    if (!key) return { ok: false, error: { code: 1, kind: 'no-key', message: 'No API key set' } };
    const r = await getJson(itemsUrl(ids), key);
    if (!r.ok) return r;
    const parsed = parseItemValues(r.json);
    if (!parsed.ok) {
      const kind = parsed.error.code === null ? 'invalid-response' : 'api';
      logger.warn('Items API error', parsed.error.code, parsed.error.message);
      return { ok: false, error: { ...parsed.error, kind } };
    }
    return { ok: true, values: parsed.values };
  }

  // Checks a key before it is saved: format first (no call), then exactly one test call. Any
  // valid key can read /v2/key/info, and every key level can read the shop stock.
  // Returns { ok: true, info } or { ok: false, reason: 'format' | 'rejected' | 'unusable' | 'error', error? }.
  async function testKey(candidate) {
    if (!isValidKeyFormat(candidate)) return { ok: false, reason: 'format' };
    const r = await getJson(KEY_INFO_URL, candidate);
    if (!r.ok) return { ok: false, reason: 'error', error: r.error };
    const parsed = parseKeyInfo(r.json);
    if (parsed.ok) return { ok: true, info: parsed.info };
    const code = parsed.error.code;
    if (code === 1 || code === 2) return { ok: false, reason: 'rejected', error: parsed.error };
    if (code === 10 || code === 13 || code === 16 || code === 18) return { ok: false, reason: 'unusable', error: parsed.error };
    return { ok: false, reason: 'error', error: parsed.error };
  }

  return { fetchCityShops, fetchPurchaseLog, fetchStatus, fetchKeyInfo, fetchItemValues, testKey };
}
