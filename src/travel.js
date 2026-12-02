// Travel and status detection from /v2/user/basic (its profile.status), plus the travel
// selection (exact landing time) when the key allows it.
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
// The travel selection's destination on the way home.
export const DEST_TORN = 'Torn';
// With the exact landing time (travel.arrival_at): first status read this long after landing,
// and the optional heads-up stock check this long before landing in Torn.
export const LANDING_GRACE_MS = 3 * 1000;
export const LANDING_LEAD_MS = 60 * 1000;
// Hospital and jail can end before status.until (early discharge, bail, bust): while in one of
// these states the status alone is read again every 30 minutes. The pause itself (resumeAt) still
// runs to the release time; only a read that says "Okay" ends it early.
export const RECHECK_MS = 30 * 60 * 1000;
export const RECHECK_STATES = ['Hospital', 'Jail'];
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
// extra.travel: parseTravel(json.travel) (destination and times only), or null.
// A missing money or travel part is not an error.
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
      travel: parseTravel(json.travel),
    },
  };
}

// The travel selection's last or current flight: { destination, departedAt, arrivalAt } with
// the times in ms (null when missing, as for a user who never flew), or null for anything that
// has no destination. method and time_left are not kept (arrival_at doesn't drift).
// Only meaningful while the status is Traveling or Abroad: when Okay it describes an old flight.
export function parseTravel(t) {
  if (!t || typeof t !== 'object' || typeof t.destination !== 'string' || !t.destination) return null;
  const ms = (v) => (isNum(v) && v >= TIMESTAMP_MIN_SEC ? v * 1000 : null);
  return { destination: t.destination, departedAt: ms(t.departed_at), arrivalAt: ms(t.arrival_at) };
}

// null when the user can buy (state "Okay"). Otherwise { state, description, until, resumeAt },
// plus destination, arrivalAt and preLandingAt when travel data applies (missing means none):
// until in ms (null when Torn gives none, as when abroad or flying), resumeAt = when to ask again.
// travel: parseTravel(...) or null. Torn leaves status.until empty while flying, so the landing
// time comes only from travel.arrivalAt:
//   - flying home: resume 3 s after landing (no 5-minute floor: the time is exact), and
//     preLandingAt = 60 s before landing for the optional heads-up check (null when too late);
//   - flying out: no reads until landing abroad, and at least 5 minutes;
//   - abroad: as without travel (5 minutes), with the destination for display.
// Without travel data (Public key), a flight is re-read every 5 minutes: the only way to notice
// the landing.
// recheckAt (Hospital and Jail only, else null): a status-only read 30 minutes from now, when that
// comes before resumeAt, to notice an early release. It never starts shop checks by itself.
export function planAway(status, now, travel = null) {
  if (!status || status.state === STATE_OKAY) return null;
  let until = null;
  if (isNum(status.until) && status.until > 0) {
    until = status.until >= TIMESTAMP_MIN_SEC ? status.until * 1000 : now + status.until * 1000;
  }
  const resumeAt = Math.max(now + AWAY_MIN_MS, until || 0);
  const base = {
    state: status.state,
    description: status.description || status.state,
    until,
    resumeAt,
    recheckAt: RECHECK_STATES.includes(status.state) && now + RECHECK_MS < resumeAt ? now + RECHECK_MS : null,
  };
  const tr = travel && typeof travel === 'object' && typeof travel.destination === 'string' ? travel : null;
  if (tr && status.state === 'Traveling' && isNum(tr.arrivalAt) && tr.arrivalAt > now) {
    const arrivalAt = tr.arrivalAt;
    const home = tr.destination === DEST_TORN;
    const lead = arrivalAt - LANDING_LEAD_MS;
    return {
      ...base,
      until: arrivalAt,
      destination: tr.destination,
      arrivalAt,
      resumeAt: Math.max(now + 1000, home ? arrivalAt + LANDING_GRACE_MS : Math.max(now + AWAY_MIN_MS, arrivalAt + LANDING_GRACE_MS)),
      preLandingAt: home && lead > now ? lead : null,
    };
  }
  if (tr && status.state === 'Abroad') return { ...base, destination: tr.destination, arrivalAt: null, preLandingAt: null };
  return base;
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
//     extrasOff, extra: { wallet, walletAt, travel }, preLandingDoneFor }
//   failCount: failed reads in a row, shown in the panel so a broken status check is never silent.
//   mode 'unavailable': the key can't read the status (code 16); no more reads until reset()
//   (a new key saved, or Resume), and checking carries on as before, without travel detection.
//   extrasOff: the combined call (with extra selections) failed with code 16 or had no status;
//   reads ask for /v2/user/basic only until reset() or retryExtras().
//   extra: the wallet amount (and when it was read) from the last read that had it. Nothing
//   else from money is stored. travel: { destination, departedAt, arrivalAt } only (no method).
//   preLandingDoneFor: the arrivalAt of the flight whose landing heads-up check has run (a new
//   flight has another arrivalAt, so it resets by itself).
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
      const got = r.extra || {};
      const tr = got.travel && (r.status.state === 'Traveling' || r.status.state === 'Abroad') ? got.travel : null;
      const a = planAway(r.status, t, tr);
      const old = extra();
      const wallet = isNum(got.wallet) ? got.wallet : null;
      const next = {
        wallet: wallet !== null ? wallet : (isNum(old.wallet) ? old.wallet : null),
        walletAt: wallet !== null ? t : (isNum(old.walletAt) ? old.walletAt : null),
        travel: got.travel
          ? { destination: got.travel.destination, departedAt: got.travel.departedAt, arrivalAt: got.travel.arrivalAt }
          : null,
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

  // The landing heads-up check for the flight landing at arrivalAt has run (or is running).
  function markPreLanding(arrivalAt) {
    update({ preLandingDoneFor: arrivalAt });
  }

  return { get, canRead, away, read, reset, retryExtras, extra, markPreLanding };
}
