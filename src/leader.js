// One checking tab ("leader") and the polling loop.
//
// Every Torn tab runs a poller, but only the tab holding the lock calls the API.
// The leader writes {tabId, time} to localStorage every 10 s; a lock older than 25 s
// (tab closed or frozen) is taken over by the next tab that ticks.
//
// The schedule (next check, backoff, stop reason) and the latest stock snapshot are
// also kept in localStorage, so:
//   - every tab shows the same status,
//   - a tab that takes over carries on the schedule instead of checking at once,
//   - a stop for a rejected key holds in every tab (repeated invalid-key calls risk an IP ban).
// The API key is never written there.
import { planNext, hasActiveWatch, recordCall, pruneCalls, clampInterval } from './core.js';

export const LOCK_KEY = 'tssm.leader';
export const STATE_KEY = 'tssm.state';
export const REFRESH_MS = 10 * 1000;
export const LOCK_STALE_MS = 25 * 1000;
export const TICK_MS = 5 * 1000;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// Statuses written when the leader has a reason not to check (see idleReason).
const IDLE_STATUSES = ['paused', 'limitReached', 'idle', 'noKey'];

export function randomTabId(random = Math.random) {
  return 't' + Math.floor(random() * 1e12).toString(36) + Math.floor(random() * 1e12).toString(36);
}

function readJson(storage, key) {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Leader lock

export function createLeaderLock({ storage, now, tabId, refreshMs = REFRESH_MS, staleMs = LOCK_STALE_MS }) {
  const id = tabId || randomTabId();

  function read() {
    const lock = readJson(storage, LOCK_KEY);
    return lock && typeof lock.tabId === 'string' && isNum(lock.time) ? lock : null;
  }

  function write(t) {
    storage.setItem(LOCK_KEY, JSON.stringify({ tabId: id, time: t }));
  }

  // Takes, refreshes or leaves the lock. Returns true when this tab is the leader.
  function tick() {
    const t = now();
    const lock = read();
    if (lock && lock.tabId === id) {
      if (t - lock.time >= refreshMs) write(t);
    } else if (!lock || t - lock.time > staleMs) {
      write(t);
    }
    // Read back: if two tabs wrote at the same moment, the last write wins for both.
    const after = read();
    return !!after && after.tabId === id;
  }

  function isLeader() {
    const lock = read();
    return !!lock && lock.tabId === id && now() - lock.time <= staleMs;
  }

  // Called when the tab closes, so another tab can take over at its next tick.
  function release() {
    const lock = read();
    if (lock && lock.tabId === id) storage.removeItem(LOCK_KEY);
  }

  return { tabId: id, tick, isLeader, release, read };
}

// ---------------------------------------------------------------------------
// Shared state (status + stock snapshot). Never holds the key.

export function createSharedState(storage) {
  return {
    get() {
      const s = readJson(storage, STATE_KEY);
      return s && typeof s === 'object' ? s : {};
    },
    update(patch) {
      const next = { ...this.get(), ...patch };
      storage.setItem(STATE_KEY, JSON.stringify(next));
      return next;
    },
  };
}

// Compact stock snapshot for other tabs: { '113:1318': { stock, price } }.
export function snapshotItems(parsed) {
  const out = {};
  for (const [k, it] of parsed.items) out[k] = { stock: it.stock, price: it.price };
  return out;
}

// ---------------------------------------------------------------------------
// Poller

// opts = {
//   lock, shared, api,                 // createLeaderLock, createSharedState, createApiClient
//   clock: { now, setInterval, clearInterval },
//   getSettings: () => ({ intervalSec, paused, watchList, showMarket, landingHeadsUp }),
//   hasKey: () => boolean,
//   onResult(parsed, fetchedAt, opts), // leader only, after a successful check; opts =
//                                      // { preLanding: { arrivalAt } } for the landing heads-up
//   onStatus(status),                  // every tick, every tab
//   purchases,                         // optional createPurchaseTracker: the leader reads the
//                                      // purchase log when it is due, while checking is active
//   travel,                            // optional createTravelTracker: before each shop check the
//                                      // leader reads the user's status; when it isn't "Okay",
//                                      // no shop checks or log reads until the pause ends
//   onAway(away),                      // leader only, when a status read starts a pause (not on
//                                      // the landing heads-up check)
//   keyInfo,                           // optional { isDue(now), read() }: the leader reads the
//                                      // key's access level when due, before the shop check;
//                                      // never while idle, stopped or away
//   market,                            // optional createMarketTracker: when settings.showMarket is
//                                      // on, the leader reads market values when due (hourly),
//                                      // after the stock check; never while idle, stopped or away
//   limitReached: () => boolean,       // optional: today's 100 items are bought (from the log
//                                      // or set by hand); no shop checks or log reads until it
//                                      // turns false (00:00 TCT, or the count set below 100)
// }
export function createPoller(opts) {
  const { lock, shared, api, clock, getSettings, hasKey } = opts;
  const onResult = opts.onResult || (() => {});
  const onStatus = opts.onStatus || (() => {});
  const onAway = opts.onAway || (() => {});
  const limitReached = opts.limitReached || (() => false);
  const purchases = opts.purchases || null;
  const travel = opts.travel || null;
  const keyInfo = opts.keyInfo || null;
  const market = opts.market || null;
  let inFlight = false;
  let marketInFlight = false;
  let keyInfoInFlight = false;
  let logInFlight = false;
  let timer = null;

  function idleReason(settings) {
    if (!hasKey()) return 'noKey'; // first: nothing else matters without a key
    if (settings.paused) return 'paused';
    if (limitReached()) return 'limitReached';
    if (!hasActiveWatch(settings.watchList)) return 'idle';
    return null;
  }

  // One heartbeat. Returns a short description of what happened (handy in tests).
  async function tick() {
    const leader = lock.tick();
    const t = clock.now();
    const settings = getSettings() || {};
    let st = shared.get();
    let did = 'follower';

    if (leader) {
      const idle = idleReason(settings);
      // The idle reason just ended (unpaused, count set below 100, new TCT day): don't keep
      // showing it until the next check, which may be up to an interval away.
      if (!idle && IDLE_STATUSES.includes(st.status)) st = shared.update({ status: 'ok' });
      if (keyInfo && !idle && !st.stopped && !(travel && travel.away()) && !keyInfoInFlight && keyInfo.isDue(clock.now())) {
        await readKeyInfo();
        st = shared.get();
      }
      if (idle) {
        if (st.status !== idle) st = shared.update({ status: idle });
        did = idle;
      } else if (st.stopped) {
        did = 'stopped';
      } else if (inFlight) {
        did = 'busy';
      } else if (isNum(st.nextCheckAt) && clock.now() < st.nextCheckAt) {
        did = 'waiting';
      } else {
        did = await check(settings);
        st = shared.get();
      }
      const away = travel && travel.away();
      if (purchases && !idle && !st.stopped && !away && !logInFlight && purchases.isDue(clock.now())) {
        await readLog();
        st = shared.get();
      }
      if (market && settings.showMarket && !idle && !st.stopped && !(travel && travel.away()) && !marketInFlight && market.isDue(clock.now())) {
        await readMarket();
        st = shared.get();
      }
    }
    onStatus({
      leader,
      tabId: lock.tabId,
      status: st.status || null,
      stopped: st.stopped || null,
      lastCheckAt: st.lastCheckAt || null,
      nextCheckAt: st.nextCheckAt || null,
      lastError: st.lastError || null,
      callsLastMinute: pruneCalls(st.calls, clock.now()).length,
    });
    return did;
  }

  async function check(settings) {
    inFlight = true;
    try {
      let preLanding = null;
      let resumeAt = null;
      if (travel && travel.canRead()) {
        shared.update({ calls: recordCall(shared.get().calls, clock.now()) });
        const planned = travel.away(); // the pause planned by the previous read
        const r = await travel.read();
        const away = travel.away();
        if (r === 'away' && away) {
          // Flying home with the exact landing time: one stock check 60 s before landing (option
          // landingHeadsUp, once per flight), so an item in stock alerts as you land. At that
          // read the new plan has no preLandingAt any more (it is not in the future): the one
          // planned for the same flight by the previous read counts.
          const headsUpAt = isNum(away.preLandingAt)
            ? away.preLandingAt
            : planned && isNum(planned.preLandingAt) && isNum(away.arrivalAt) && planned.arrivalAt === away.arrivalAt
              ? planned.preLandingAt
              : null;
          const headsUpDue = settings.landingHeadsUp !== false && headsUpAt !== null &&
            travel.get().preLandingDoneFor !== away.arrivalAt;
          if (!headsUpDue || clock.now() < headsUpAt) {
            // Not "Okay": no shop check now; the next one waits for the end of the pause (or
            // for the heads-up check). In hospital or jail the status is read again at recheckAt
            // (30 min) in case of an early release; that read starts shop checks only if Okay.
            const wake = isNum(away.recheckAt) ? Math.min(away.recheckAt, away.resumeAt) : away.resumeAt;
            shared.update({ status: 'away', nextCheckAt: headsUpDue ? headsUpAt : wake });
            await onAway(away);
            return 'away';
          }
          // The heads-up check: no onAway here (it would clear the alert this check may show).
          travel.markPreLanding(away.arrivalAt);
          preLanding = { arrivalAt: away.arrivalAt };
          resumeAt = away.resumeAt;
        }
      }
      const start = clock.now();
      shared.update({ calls: recordCall(shared.get().calls, start), status: 'checking' });
      let result;
      try {
        result = await api.fetchCityShops();
      } catch (e) {
        result = { ok: false, error: { code: null, kind: 'network', message: e && e.message ? e.message : 'Check failed' } };
      }
      const t = clock.now();
      const prev = shared.get();
      const plan = planNext({ failCount: prev.failCount || 0 }, result, t, clampInterval(settings.intervalSec));
      const patch = {
        lastCheckAt: t,
        nextCheckAt: plan.delayMs === null ? null : t + plan.delayMs,
        failCount: plan.failCount,
        stopped: plan.stopped,
        status: plan.stopped ? 'stopped' : plan.status,
      };
      if (result.ok) {
        patch.snapshot = { fetchedAt: t, items: snapshotItems(result.parsed) };
        patch.lastError = prev.lastError || null;
      } else {
        patch.lastError = { at: t, code: result.error.code, kind: result.error.kind || null, message: plan.status };
      }
      if (preLanding && !plan.stopped) {
        // Still in the air: whatever the result, the next read is 3 s after landing.
        patch.nextCheckAt = resumeAt;
        patch.status = 'away';
      }
      shared.update(patch);
      if (result.ok) {
        if (preLanding) await onResult(result.parsed, t, { preLanding });
        else await onResult(result.parsed, t);
      }
      if (preLanding) return result.ok ? 'preLanding' : plan.stopped ? 'stopped' : 'failed';
      return result.ok ? 'checked' : plan.stopped ? 'stopped' : 'failed';
    } finally {
      inFlight = false;
    }
  }

  // One key info read, counted in the calls of the last 60 s. A failure changes nothing else.
  async function readKeyInfo() {
    keyInfoInFlight = true;
    try {
      shared.update({ calls: recordCall(shared.get().calls, clock.now()) });
      await keyInfo.read();
    } finally {
      keyInfoInFlight = false;
    }
  }

  // One purchase log read, counted in the calls of the last 60 s. Also used right before an alert.
  // Waits while the key info is being read: that answer says whether the log may be read at all.
  async function readLog() {
    if (!purchases || logInFlight || keyInfoInFlight) return null;
    logInFlight = true;
    try {
      // A key known not to allow the log makes no call: the tracker only switches to manual.
      if (!(purchases.blockedReason && purchases.blockedReason())) {
        shared.update({ calls: recordCall(shared.get().calls, clock.now()) });
      }
      return await purchases.read();
    } finally {
      logInFlight = false;
    }
  }

  // One market value read (normally one call; one per 100 watched items), each call counted in
  // the calls of the last 60 s. A failure changes nothing else: stock checks carry on.
  async function readMarket() {
    marketInFlight = true;
    try {
      let r;
      try {
        r = await market.read();
      } catch {
        r = null;
      }
      const n = r && isNum(r.calls) ? r.calls : 0;
      if (n > 0) {
        let calls = shared.get().calls;
        for (let i = 0; i < n; i++) calls = recordCall(calls, clock.now());
        shared.update({ calls });
      }
      return r;
    } finally {
      marketInFlight = false;
    }
  }

  // After the user saves a new key or presses Resume: clear the stop and check soon.
  function resume() {
    shared.update({ stopped: null, failCount: 0, nextCheckAt: null, status: null });
  }

  function start() {
    if (timer !== null) return;
    timer = clock.setInterval(tick, TICK_MS);
    return tick();
  }

  function stop() {
    if (timer !== null) clock.clearInterval(timer);
    timer = null;
    lock.release();
  }

  return { tick, resume, start, stop, readLog };
}
