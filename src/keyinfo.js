// What the key is allowed to read, from /v2/key/info.
//
// The leader reads it once per key and again once a day, so the script never makes a call that
// is bound to fail with code 16 (access level too low), and the panel can say what works.
//
// The pure parts take everything as arguments so they are tested in Node. The tracker keeps the
// last result in the platform's per-device settings. It never holds the key, only a short tag
// (keyTag) that says which key the result belongs to. info.user (player ID, faction, company)
// is never copied.
import { keyTag, backoffDelay, maskSecrets } from './core.js';
import { LOG_TYPE_SHOP_BUY } from './purchases.js';

export const KEY_INFO_URL = 'https://api.torn.com/v2/key/info';
export const KEY_INFO_MAX_AGE_MS = 24 * 60 * 60 * 1000; // read again once a day
export const KEY_INFO_RETRY_MIN_MS = 5 * 60 * 1000; // after a failed read
export const KEY_INFO_SETTING = 'keyInfo';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string') : []);

// Turns a /v2/key/info response into { ok: true, info } or { ok: false, error: {code, message} }
// (Torn errors come with HTTP 200). info is a reduced copy: type, level, the user, torn and
// market selections, and the log permissions.
export function parseKeyInfo(json) {
  if (!isObj(json)) return { ok: false, error: { code: null, message: 'Response is not a JSON object' } };
  if (json.error) {
    const code = isNum(json.error.code) ? json.error.code : null;
    return { ok: false, error: { code, message: String(json.error.error || 'Unknown API error') } };
  }
  if (!isObj(json.info) || !isObj(json.info.access)) {
    return { ok: false, error: { code: null, message: 'Response has no key info' } };
  }
  const access = json.info.access;
  const sel = isObj(json.info.selections) ? json.info.selections : {};
  const log = isObj(access.log) ? access.log : {};
  const ids = [];
  for (const a of Array.isArray(log.available) ? log.available : []) {
    for (const id of a && Array.isArray(a.log_ids) ? a.log_ids : []) if (isNum(id)) ids.push(id);
  }
  return {
    ok: true,
    info: {
      type: typeof access.type === 'string' && access.type ? access.type : 'Unknown',
      level: isNum(access.level) ? access.level : null,
      selections: { user: strings(sel.user), torn: strings(sel.torn), market: strings(sel.market) },
      selectionsKnown: Array.isArray(sel.user) && Array.isArray(sel.torn),
      log: { custom: log.custom_permissions === true, ids },
    },
  };
}

const CAPABILITY_NAMES = ['log', 'status', 'money', 'travel', 'items', 'timestamp'];

// What each key type can read, used only when the response has no selection lists.
const PUBLIC_CAPS = ['status', 'items', 'timestamp'];
const TYPE_CAPS = {
  'Public Only': PUBLIC_CAPS,
  'Minimal Access': PUBLIC_CAPS.concat('travel'),
  'Limited Access': PUBLIC_CAPS.concat('travel', 'money'),
  'Full Access': PUBLIC_CAPS.concat('travel', 'money', 'log'),
};

// { known, log, status, money, travel, items, timestamp }. Whatever isn't known counts as
// allowed ("try it"; the code 16 handling stays as the safety net).
export function capabilities(info) {
  const known = isObj(info);
  const out = { known };
  for (const name of CAPABILITY_NAMES) out[name] = true;
  if (!known) return out;
  if (info.selectionsKnown && info.selections) {
    const user = strings(info.selections.user);
    const torn = strings(info.selections.torn);
    const log = info.log || {};
    out.status = user.includes('basic');
    out.money = user.includes('money');
    out.travel = user.includes('travel');
    out.items = torn.includes('items');
    out.timestamp = torn.includes('timestamp');
    out.log = user.includes('log') && (!log.custom || (Array.isArray(log.ids) && log.ids.includes(LOG_TYPE_SHOP_BUY)));
  } else if (Object.prototype.hasOwnProperty.call(TYPE_CAPS, info.type)) {
    for (const name of CAPABILITY_NAMES) out[name] = TYPE_CAPS[info.type].includes(name);
  }
  return out;
}

// The panel's Access line, for example
// 'Public Only: stock alerts and travel pause. Purchase counting needs a Full Access key'.
export function describeAccess(info) {
  if (!isObj(info)) return 'not checked yet';
  const caps = capabilities(info);
  const works = ['stock alerts'];
  if (caps.status) works.push('travel pause');
  if (caps.log) works.push('purchase counting');
  const last = works.pop();
  const list = works.length ? works.join(', ') + ' and ' + last : last;
  return info.type + ': ' + list + (caps.log ? '' : '. Purchase counting needs a Full Access key');
}

// Stored (per device): { tag, info, checkedAt, nextTryAt, failCount, lastError: {at, message}, rejected }
//   rejected: Torn refused this key (code 1 or 2); no more reads until reset() or another key.
//
// deps = { settings (platform.settings), api (fetchKeyInfo), clock, getKey }
export function createKeyInfoTracker({ settings, api, clock, getKey }) {
  const stored = () => {
    const s = settings.get(KEY_INFO_SETTING, null);
    return isObj(s) ? s : {};
  };
  const save = (s) => settings.set(KEY_INFO_SETTING, s);

  // The stored record if it belongs to this key, else an empty one.
  function recordFor(key) {
    const s = stored();
    return key && s.tag === keyTag(key) ? s : {};
  }

  const get = () => recordFor(getKey()).info || null;
  // The last stored info, whichever key it belongs to.
  const last = () => stored().info || null;
  const lastError = () => recordFor(getKey()).lastError || null;

  function isDue(now) {
    const key = getKey();
    if (!key) return false;
    const s = recordFor(key);
    if (s.rejected) return false;
    if (s.info && isNum(s.checkedAt) && now - s.checkedAt < KEY_INFO_MAX_AGE_MS) return false;
    return now >= (s.nextTryAt || 0);
  }

  // Stores a result for `key` (from read(), or from the key test on Save).
  function remember(info, key, now) {
    save({ tag: keyTag(key), info, checkedAt: now, nextTryAt: null, failCount: 0, lastError: null, rejected: false });
  }

  // One key info call. Returns 'read', 'failed' or 'rejected'.
  async function read() {
    const key = getKey();
    let r;
    try {
      r = await api.fetchKeyInfo();
    } catch (e) {
      r = { ok: false, error: { code: null, kind: 'network', message: e && e.message ? e.message : 'Key info read failed' } };
    }
    // The key changed while the call was on its way: the answer is about the old one.
    if (!key || getKey() !== key) return 'failed';
    const t = clock.now();
    if (r.ok) {
      remember(r.info, key, t);
      return 'read';
    }
    const s = recordFor(key);
    const code = r.error ? r.error.code : null;
    const error = { at: t, message: maskSecrets((r.error && r.error.message) || 'Key info read failed', key) };
    const base = { tag: keyTag(key), info: s.info || null, checkedAt: s.checkedAt || null, lastError: error };
    if (code === 1 || code === 2) {
      // The stock check stops the script on the same key; asking again would only add calls
      // with a refused key.
      save({ ...base, nextTryAt: null, failCount: s.failCount || 0, rejected: true });
      return 'rejected';
    }
    const failCount = (s.failCount || 0) + 1;
    save({ ...base, nextTryAt: t + Math.max(KEY_INFO_RETRY_MIN_MS, backoffDelay(failCount)), failCount, rejected: false });
    return 'failed';
  }

  // After Resume or a new key: forget the wait after failed reads.
  function reset() {
    const s = stored();
    if (s.tag) save({ ...s, nextTryAt: null, failCount: 0, rejected: false });
  }

  return { get, last, lastError, capabilities: () => capabilities(get()), isDue, read, remember, reset };
}
