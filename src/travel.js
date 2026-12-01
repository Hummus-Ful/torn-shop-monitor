// Travel and status detection from /v2/user/basic (its profile.status).
//
// Torn only lets you buy from the city shops while your status is "Okay". In any other state
// (flying, abroad, in hospital, in jail, ...) the leader stops checking shops and reading the
// purchase log until status.until, and for at least 5 minutes, then asks again.
//
// The pure parts take everything as arguments so they are tested in Node. The tracker keeps
// its state in shared localStorage, so every tab shows the same status and a tab that takes
// over keeps the pause. The response holds the user's name, level and status, never the key;
// only state, description and until are stored.
import { classifyError } from './core.js';

export const STATUS_URL = 'https://api.torn.com/v2/user/basic';
// The same status with extra /user selections in one call (needs a key level that allows them).
export const USER_URL = 'https://api.torn.com/v2/user';
export const EXTRA_ORDER = ['money', 'travel'];
export const TRAVEL_KEY = 'tssm.travel';
export const STATE_OKAY = 'Okay';
export const AWAY_MIN_MS = 5 * 60 * 1000;
// status.until is a Unix time in seconds. A smaller positive number is read as seconds from now,
// in case Torn ever sends a duration instead (any value after 2001-09-09 is a timestamp).
const TIMESTAMP_MIN_SEC = 1e9;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// The status URL for a list of extra selections. Without extras it stays /v2/user/basic, so
// nothing changes for keys and users that don't use them. Unknown names are dropped.
export function statusUrl(extras) {
  const want = EXTRA_ORDER.filter((name) => Array.isArray(extras) && extras.includes(name));
  return want.length ? USER_URL + '?selections=basic,' + want.join(',') : STATUS_URL;
}

// Turns a /v2/user/basic (or /v2/user?selections=basic,...) response into
// { ok: true, status: {state, description, until}, extra: {wallet, travel} }
// or { ok: false, error: {code, message} } (Torn errors come with HTTP 200).
// extra.wallet: money.wallet in dollars, or null. Nothing else from money is kept.
// extra.travel: always null for now. A missing money or travel part is not an error.
export function parseUserStatus(json) {
  if (!json || typeof json !== 'object') return { ok: false, error: { code: null, message: 'Response is not a JSON object' } };
  if (json.error) {
    const code = isNum(json.error.code) ? json.error.code : null;
    return { ok: false, error: { code, message: String(json.error.error || 'Unknown API error') } };
  }
  const s = json.profile && json.profile.status;
  if (!s || typeof s !== 'object' || typeof s.state !== 'string' || !s.state) {
    return { ok: false, error: { code: null, message: 'Response has no profile status' } };
  }
  return {
    ok: true,
    status: {
      state: s.state,
      description: typeof s.description === 'string' && s.description ? s.description : s.state,
      until: isNum(s.until) ? s.until : null,
    },
    extra: {
      wallet: json.money && typeof json.money === 'object' && isNum(json.money.wallet) ? json.money.wallet : null,
      travel: null,
    },
  };
}

// null when the user can buy (state "Okay"). Otherwise { state, description, until, resumeAt }:
// until in ms (null when Torn gives none, as when abroad), resumeAt = when to ask again.
export function planAway(status, now) {
  if (!status || status.state === STATE_OKAY) return null;
  let until = null;
  if (isNum(status.until) && status.until > 0) {
    until = status.until >= TIMESTAMP_MIN_SEC ? status.until * 1000 : now + status.until * 1000;
  }
  return {
    state: status.state,
    description: status.description || status.state,
    until,
    resumeAt: Math.max(now + AWAY_MIN_MS, until || 0),
  };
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
//   { mode: 'unavailable' | null, reason, away: null | planAway(...), checkedAt, failCount, lastError: {at, message},
//     extrasOff, extra: { wallet, walletAt, travel } }
//   failCount: failed reads in a row, shown in the panel so a broken status check is never silent.
//   mode 'unavailable': the key can't read the status (code 16); no more reads until reset()
//   (a new key saved, or Resume), and checking carries on as before, without travel detection.
//   extrasOff: the combined call (with extra selections) failed with code 16 or had no status;
//   reads ask for /v2/user/basic only until reset() or retryExtras().
//   extra: the wallet amount (and when it was read) from the last read that had it. Nothing
//   else from money is stored.
//
// deps = { storage, api (fetchStatus(extras)), clock,
//          extras: () => string[] (extra selections to ask for at each read, default none),
//          onCall: () => void (called for a retry call made inside read(), so it is counted) }
export function createTravelTracker({ storage, api, clock, extras = () => [], onCall = () => {} }) {
  function get() {
    return readJson(storage, TRAVEL_KEY) || {};
  }

  function update(patch) {
    const next = { ...get(), ...patch };
    storage.setItem(TRAVEL_KEY, JSON.stringify(next));
    return next;
  }

  const canRead = () => get().mode !== 'unavailable';

  // The last read said the user can't buy now (the pause may already be over; the next read decides).
  const away = () => {
    const a = get().away;
    return a && typeof a === 'object' && isNum(a.resumeAt) ? a : null;
  };

  // One status call. Returns 'okay', 'away', 'failed' or 'unavailable'.
  // A failed read never holds checking back: the shop check runs as if the user were Okay.
  const networkError = (e) => ({ ok: false, error: { code: null, kind: 'network', message: e && e.message ? e.message : 'Status read failed' } });

  async function read() {
    const want = get().extrasOff ? [] : (extras() || []);
    let r;
    try {
      r = await api.fetchStatus(want);
    } catch (e) {
      r = networkError(e);
    }
    // The combined call failed because of the extras (key level too low: code 16), or answered
    // without a status: ask for the status alone once now, and only for it until reset().
    const e = r.ok ? null : r.error || {};
    if (want.length > 0 && e && (e.code === 16 || (e.code === null && e.kind === 'invalid-response'))) {
      update({ extrasOff: true });
      onCall();
      try {
        r = await api.fetchStatus([]);
      } catch (e2) {
        r = networkError(e2);
      }
    }
    const t = clock.now();
    if (r.ok) {
      const a = planAway(r.status, t);
      const old = extra();
      const got = r.extra || {};
      const wallet = isNum(got.wallet) ? got.wallet : null;
      const next = {
        wallet: wallet !== null ? wallet : (isNum(old.wallet) ? old.wallet : null),
        walletAt: wallet !== null ? t : (isNum(old.walletAt) ? old.walletAt : null),
        travel: got.travel || null,
      };
      update({ mode: null, reason: null, away: a, checkedAt: t, failCount: 0, lastError: null, extra: next });
      return a ? 'away' : 'okay';
    }
    const code = r.error ? r.error.code : null;
    const lastError = { at: t, message: (r.error && r.error.message) || classifyError(code).reason };
    if (code === 16) {
      update({ mode: 'unavailable', reason: 'your key\u2019s access level is too low to read your status', away: null, failCount: 0, lastError });
      return 'unavailable';
    }
    update({ away: null, failCount: (get().failCount || 0) + 1, lastError });
    return 'failed';
  }

  // After a new key is saved or Resume is pressed: forget the pause and ask again at the next check.
  function reset() {
    update({ mode: null, reason: null, away: null, failCount: 0, extrasOff: false });
  }

  // The key's access level changed: try the extra selections again at the next read.
  function retryExtras() {
    if (get().extrasOff) update({ extrasOff: false });
  }

  // The stored extras ({ wallet, walletAt, travel }), or {}.
  function extra() {
    const x = get().extra;
    return x && typeof x === 'object' ? x : {};
  }

  return { get, canRead, away, read, reset, retryExtras, extra };
}
