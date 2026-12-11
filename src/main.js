// Wires everything together.
//
// createApp() gets all its dependencies passed in (platform, API client, storage, clock, UI),
// so the whole flow can be tested in Node with fakes. boot() builds the real ones in the browser.
//
// Flow: the leader tab's poller checks the API -> onResult decides alerts -> the active alert
// and per-item records go to shared localStorage -> every tab renders the popup from there.
// Sound and the system notification come from the leader tab only, so they happen once.
// The leader also reads the purchase log every 2 min and right before an alert, so
// "You can buy now" uses a fresh count; the count is shown in every tab's Today section.
// Before each check the leader reads the user's status: when it isn't "Okay" (flying, abroad,
// hospital, jail, ...), checks and log reads pause, and an open alert goes back to "held".
// With a Minimal key or better the same call reads the flight's exact landing time: checking
// resumes 3 s after landing, with an optional heads-up stock check 60 s before landing in Torn.
// Once today's count reaches 100 (from the log or set by hand), checks and log reads pause
// until 00:00 TCT, or until the count is set below 100 by hand.
// The leader also reads the key's access level (once per key, then daily), so the log is never
// read with a key that can't read it, and the API key section says what the key can do.
// With the "Show market value" option on, the leader reads Torn's market value of the watched
// items once an hour (one call), shown in the watch list and the popup.
import {
  decideAlerts, snoozeRecord, dismissRecord, keepUserHolds, mergeCatalog, currentCount, dayKey, clampInterval,
  isValidKeyFormat, maskKey, maskSecrets, createLogger, itemKey, recordCall, DAILY_LIMIT, DEFAULT_INTERVAL_SEC,
} from './core.js';
import { catalogItems } from './catalog.js';
import { createPlatform } from './platform.js';
import { createApiClient } from './api.js';
import { createLeaderLock, createSharedState, createPoller, LOCK_STALE_MS } from './leader.js';
import { createPurchaseTracker } from './purchases.js';
import { createTravelTracker } from './travel.js';
import { createKeyInfoTracker, capabilities, describeAccess } from './keyinfo.js';
import { createMarketTracker } from './market.js';
import { buildStatus, buildToday, buildAlertRows, updateWatchList, parseBoughtInput, formatNumber, VAULT_LINKS } from './view.js';
import { createUi } from './ui.js';

export const RECORDS_KEY = 'tssm.records';
export const ALERT_KEY = 'tssm.alert';
// When a Torn page with the script last ran (any tab, leader or not). Written every 10 s and
// when leaving a page, so moving to another Torn page isn't mistaken for Torn being closed.
export const SEEN_KEY = 'tssm.seen';
export const SEEN_REFRESH_MS = 10 * 1000;
export const KEY_TEST_COOLDOWN_MS = 5000;

const validEntry = (e) => e && Number.isFinite(e.itemId) && Number.isFinite(e.shopId);

export function readSettings(S) {
  const wl = S.get('watchList', []);
  return {
    intervalSec: clampInterval(S.get('intervalSec', DEFAULT_INTERVAL_SEC)),
    paused: S.get('paused', false) === true,
    sound: S.get('sound', true) !== false,
    notify: S.get('notify', false) === true,
    alertOnLoad: S.get('alertOnLoad', true) !== false,
    useWallet: S.get('useWallet', true) !== false,
    showMarket: S.get('showMarket', true) !== false,
    landingHeadsUp: S.get('landingHeadsUp', true) !== false,
    // Vault buttons in the alert: off by default (see VAULT_LINKS). A 'vaultPI' value saved by
    // 1.4.0 is left in storage and not used.
    vaultCompany: S.get('vaultCompany', false) === true,
    watchList: Array.isArray(wl) ? wl.filter(validEntry) : [],
  };
}

function readJson(storage, key) {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// Watched (and switched on) items whose snooze hasn't run out. Every tab re-renders at least
// every 5 s, so the count drops on its own when a snooze ends.
export function countSnoozed(records, watchList, now) {
  if (!records) return 0;
  let n = 0;
  for (const e of watchList) {
    const rec = records[itemKey(e.shopId, e.itemId)];
    if (e.enabled !== false && rec && rec.snoozeUntil > now) n++;
  }
  return n;
}

function writeJson(storage, key, value) {
  if (value === null || value === undefined) storage.removeItem(key);
  else storage.setItem(key, JSON.stringify(value));
}

// deps = { platform, api, storage (localStorage), clock, createUi(actions) -> ui, tabId?, catalog? }
// ui = { render(vm), playSound(), openPanel(), openUrl(url) }
export function createApp(deps) {
  const { platform, api, storage, clock } = deps;
  const catalog = deps.catalog || catalogItems();
  const S = platform.settings;
  const lock = createLeaderLock({ storage, now: () => clock.now(), tabId: deps.tabId });
  const shared = createSharedState(storage);
  let leader = false;
  let lastAlertId = null;
  let keyMessage = null;
  let lastKeyTestAt = -Infinity;

  // Torn was closed (no live lock, and no Torn page seen in the last 25 s): forget old alert
  // states, so items that came back in stock meanwhile alert on the first check. Moving to
  // another Torn page, or another tab being open, keeps them.
  // Snoozes and items dismissed for the day are kept either way, until they run out.
  const startedAt = clock.now();
  const recent = (t) => typeof t === 'number' && Number.isFinite(t) && startedAt - t <= LOCK_STALE_MS;
  const existing = lock.read();
  if (!recent(existing && existing.time) && !recent(Number(storage.getItem(SEEN_KEY)))) {
    const holds = keepUserHolds(readJson(storage, RECORDS_KEY), startedAt);
    if (Object.keys(holds).length) writeJson(storage, RECORDS_KEY, holds);
    else storage.removeItem(RECORDS_KEY);
    storage.removeItem(ALERT_KEY);
  }

  let lastSeenWrite = -Infinity;
  function markSeen(force) {
    const t = clock.now();
    if (!force && t - lastSeenWrite < SEEN_REFRESH_MS) return;
    lastSeenWrite = t;
    storage.setItem(SEEN_KEY, String(t));
  }

  const allItems = () => mergeCatalog(catalog, S.get('extras', []), null).items;
  const boughtToday = () => currentCount(S.get('bought', null), clock.now()).bought;

  function setBought(n, at = clock.now()) {
    const v = Math.min(DAILY_LIMIT, Math.max(0, Math.round(n)));
    S.set('bought', { day: dayKey(at), bought: v });
  }

  // Needs an API client that can read the key info; without one, every call is simply tried.
  const keyInfo = typeof api.fetchKeyInfo === 'function'
    ? createKeyInfoTracker({ settings: S, api, clock, getKey: () => platform.key.get() })
    : null;
  const keyCapabilities = () => (keyInfo ? keyInfo.capabilities() : capabilities(null));
  const logBlockedReason = () => (keyCapabilities().log
    ? null
    : 'your key is ' + keyInfo.get().type + '; the activity log needs a Full Access key');

  // Needs an API client that can read the log (the dev preview's fake one may not).
  const purchases = typeof api.fetchPurchaseLog === 'function'
    ? createPurchaseTracker({ storage, api, clock, setBought, logBlockedReason })
    : null;

  // The leader's key info read. When the log becomes allowed (the key's level was raised, or
  // the key changed outside the panel, as in Torn PDA), counting tries the log again.
  const leaderKeyInfo = keyInfo && {
    isDue: keyInfo.isDue,
    async read() {
      const before = keyInfo.last();
      const couldRead = capabilities(before).log;
      const r = await keyInfo.read();
      if (!couldRead && keyCapabilities().log && purchases) purchases.reset();
      // The key info changed: the extra status selections (wallet, travel) may work now.
      if (travel && JSON.stringify(before) !== JSON.stringify(keyInfo.last())) travel.retryExtras();
      return r;
    },
  };

  // The wallet is read with the status, in the same call, when the option is on and the key
  // can read money. The travel selection (exact landing time) too, whenever the key can read it.
  const wantWallet = () => readSettings(S).useWallet && keyCapabilities().money;
  const statusExtras = () => [...(wantWallet() ? ['money'] : []), ...(keyCapabilities().travel ? ['travel'] : [])];
  // Needs an API client that can read the status; without one, checking never pauses.
  const travel = typeof api.fetchStatus === 'function'
    ? createTravelTracker({
      storage, api, clock,
      extras: statusExtras,
      // A retry inside a status read (the combined call failed) is counted like any other call.
      onCall: () => shared.update({ calls: recordCall(shared.get().calls, clock.now()) }),
    })
    : null;
  // { amount, at } for the popup, or null (option off, key can't read money, or never read).
  const walletFrom = (extra) => (wantWallet() && extra && typeof extra.wallet === 'number'
    ? { amount: extra.wallet, at: extra.walletAt }
    : null);
  const isTravelling = () => !!(travel && travel.away());

  // Market values of the switched-on watched items, read hourly by the leader (see market.js).
  // Needs an API client that can read them; the dev preview's fake one may not.
  const market = typeof api.fetchItemValues === 'function'
    ? createMarketTracker({
      storage, api, clock,
      watchedIds: () => readSettings(S).watchList.filter((e) => e.enabled !== false).map((e) => e.itemId),
    })
    : null;
  // { [itemId]: { market, tradable } } for the views, or null when the option is off.
  const marketValues = (settings) => (settings.showMarket && market ? market.values() : null);

  function setAlertKeys(fn) {
    const alert = readJson(storage, ALERT_KEY);
    if (!alert) return;
    const keys = fn(alert.keys || []);
    writeJson(storage, ALERT_KEY, keys.length ? { ...alert, keys } : null);
  }

  function updateRecord(key, fn) {
    const records = readJson(storage, RECORDS_KEY) || {};
    records[key] = fn(records[key]);
    writeJson(storage, RECORDS_KEY, records);
  }

  // ---- Leader only: after each successful check ------------------------------
  // opts.preLanding = { arrivalAt }: the landing heads-up check, 60 s before landing in Torn.
  // Items alert as if the user were here (that is the point), and count as notified, so they
  // don't alert again on landing while still in stock.
  async function onResult(parsed, at, opts = {}) {
    const preLanding = opts && opts.preLanding ? opts.preLanding : null;
    const settings = readSettings(S);
    const oldExtras = S.get('extras', []);
    const merged = mergeCatalog(catalog, oldExtras, parsed);
    if (JSON.stringify(merged.extras) !== JSON.stringify(oldExtras)) S.set('extras', merged.extras);

    const travelling = preLanding ? false : isTravelling();
    const decide = () => decideAlerts({
      watchList: settings.watchList,
      parsed,
      records: readJson(storage, RECORDS_KEY) || {},
      now: at,
      bought: boughtToday(),
      travelling,
      alertOnLoad: settings.alertOnLoad,
    });
    let r = decide();
    // About to alert: make sure the count (and so "You can buy now") is fresh. Not for the
    // landing heads-up: nothing can be bought from the city shops during a flight, so the count
    // from before it is still right, and the heads-up stays one call.
    if (!preLanding && r.alerts.length && purchases && purchases.canRead() && !purchases.isFresh(clock.now())) {
      await poller.readLog();
      r = decide();
    }
    writeJson(storage, RECORDS_KEY, r.records);

    // Keep alerts still in stock, drop sold-out ones, add new ones.
    const alert = readJson(storage, ALERT_KEY);
    const old = alert && Array.isArray(alert.keys) ? alert.keys : [];
    const keep = old.filter((k) => r.records[k] && r.records[k].state === 'in' && r.records[k].notified);
    const fresh = r.alerts.map((a) => a.key).filter((k) => !keep.includes(k));
    if (fresh.length) {
      const next = { id: at + ':' + fresh.join(','), at, keys: keep.concat(fresh) };
      if (preLanding) next.preLandingAt = preLanding.arrivalAt;
      writeJson(storage, ALERT_KEY, next);
      if (settings.sound) ui.playSound();
      if (settings.notify && platform.notify) {
        const first = r.alerts.find((a) => a.key === fresh[0]);
        const text = r.alerts
          .filter((a) => fresh.includes(a.key))
          .map((a) => a.live.name + ': ' + formatNumber(a.live.stock) + ' at ' + a.live.shopName)
          .join('\n');
        const link = buildAlertRows({ alert: { keys: [first.key] }, items: allItems(), snapshot: null, now: at }).rows[0].link;
        const title = preLanding ? 'Torn shop: in stock, you land in Torn soon' : 'Torn shop: back in stock';
        platform.notify({ title, text, onClick: () => ui.openUrl(link) });
      }
    } else if (old.length !== keep.length) {
      writeJson(storage, ALERT_KEY, keep.length ? { ...alert, keys: keep } : null);
    }
    refresh();
  }

  // ---- Leader only: a status read says the user can't buy now ----------------
  // The open alert goes away and its items are re-armed (held), so they alert again after the
  // pause if they are still in stock. Dismissed items stay dismissed.
  function onAway() {
    const alert = readJson(storage, ALERT_KEY);
    const keys = alert && Array.isArray(alert.keys) ? alert.keys : [];
    if (keys.length) {
      const records = readJson(storage, RECORDS_KEY) || {};
      for (const k of keys) if (records[k]) records[k] = { ...records[k], notified: false };
      writeJson(storage, RECORDS_KEY, records);
      storage.removeItem(ALERT_KEY);
    }
    refresh();
  }

  // ---- Every tab --------------------------------------------------------------
  function keyView() {
    const k = platform.key.get();
    const error = keyInfo && keyInfo.lastError();
    return {
      access: keyInfo && k ? describeAccess(keyInfo.get()) : null,
      accessWarn: !keyCapabilities().log,
      accessError: error ? maskSecrets(error.message, k) : null,
      editable: platform.key.editable,
      masked: k ? maskKey(k) : '',
      warning: platform.key.warning,
      message: keyMessage ? keyMessage.text : null,
      messageOk: keyMessage ? keyMessage.ok : false,
    };
  }

  function refresh() {
    const now = clock.now();
    const settings = readSettings(S);
    const st = shared.get();
    const items = allItems();
    const today = buildToday(S.get('bought', null), now, purchases ? purchases.get() : null, items);
    const popup = buildAlertRows({
      alert: readJson(storage, ALERT_KEY), items, snapshot: st.snapshot || null, bought: today.bought, now,
      wallet: travel ? walletFrom(travel.extra()) : null,
      market: marketValues(settings),
      vaults: VAULT_LINKS.filter((v) => settings[v.name]).map((v) => v.name),
    });
    const alertIsNew = popup.rows.length > 0 && popup.id !== lastAlertId;
    if (popup.rows.length) lastAlertId = popup.id;
    const vm = {
      status: buildStatus({
        state: st, now, leader, travel: travel ? travel.get() : null, platform: platform.kind,
        snoozed: countSnoozed(readJson(storage, RECORDS_KEY), settings.watchList, now),
      }),
      today,
      options: { ...settings, canNotify: !!platform.notify, canReadMoney: keyCapabilities().money, canReadTravel: keyCapabilities().travel },
      key: keyView(),
      watch: { items, watchList: settings.watchList, snapshot: st.snapshot || null, bought: today.bought, market: marketValues(settings) },
      popup,
      alertIsNew,
    };
    ui.render(vm);
    return vm;
  }

  function setKeyMessage(text, ok, key) {
    keyMessage = { text: maskSecrets(text, key), ok };
    refresh();
  }

  const actions = {
    dismiss(key) {
      updateRecord(key, (rec) => dismissRecord(rec, clock.now()));
      setAlertKeys((keys) => keys.filter((k) => k !== key));
      refresh();
    },
    snooze(key) {
      updateRecord(key, (rec) => snoozeRecord(rec, clock.now()));
      setAlertKeys((keys) => keys.filter((k) => k !== key));
      refresh();
    },
    dismissAll() {
      const alert = readJson(storage, ALERT_KEY);
      for (const key of (alert && alert.keys) || []) updateRecord(key, (rec) => dismissRecord(rec, clock.now()));
      storage.removeItem(ALERT_KEY);
      refresh();
    },
    toggleWatch(key, on) {
      S.set('watchList', updateWatchList(readSettings(S).watchList, { type: 'toggle', key, on }));
      refresh();
    },
    setMinStock(key, value) {
      S.set('watchList', updateWatchList(readSettings(S).watchList, { type: 'minStock', key, value }));
      refresh();
    },
    removeWatch(key) {
      S.set('watchList', updateWatchList(readSettings(S).watchList, { type: 'remove', key }));
      refresh();
    },
    adjustBought(delta) {
      setBought(boughtToday() + delta);
      refresh();
      wakeAfterCountChange();
    },
    setBought(input) {
      const n = parseBoughtInput(input);
      if (n !== null) setBought(n);
      refresh();
      if (n !== null) wakeAfterCountChange();
      return n !== null;
    },
    retryLog() {
      if (purchases) purchases.reset();
      refresh();
    },
    setOption(name, value) {
      if (name === 'intervalSec') S.set('intervalSec', clampInterval(Number(value)));
      else if (['paused', 'sound', 'notify', 'alertOnLoad', 'useWallet', 'showMarket', 'landingHeadsUp', 'vaultCompany'].includes(name)) S.set(name, !!value);
      refresh();
    },
    async saveKey(input) {
      if (!platform.key.editable) return { ok: false };
      const k = String(input || '').trim();
      if (!isValidKeyFormat(k)) {
        setKeyMessage('A key is 16 letters and digits. Not saved.', false, k);
        return { ok: false, reason: 'format' };
      }
      const t = clock.now();
      if (t - lastKeyTestAt < KEY_TEST_COOLDOWN_MS) {
        setKeyMessage('Please wait a few seconds before trying again.', false, k);
        return { ok: false, reason: 'cooldown' };
      }
      lastKeyTestAt = t;
      setKeyMessage('Checking the key\u2026', true, k);
      const r = await api.testKey(k);
      if (r.ok) {
        platform.key.set(k);
        // The test call already answered what the key can do: no second call.
        if (keyInfo && r.info) keyInfo.remember(r.info, k, clock.now());
        poller.resume();
        if (purchases) purchases.reset();
        if (travel) travel.reset();
        if (market) market.reset();
        setKeyMessage('Key saved. Checking starts within a few seconds.', true, k);
      } else if (r.reason === 'rejected') {
        setKeyMessage('Torn rejected this key. It was not saved.', false, k);
      } else if (r.reason === 'unusable') {
        setKeyMessage('This key can\u2019t be used (' + r.error.message + '). It was not saved.', false, k);
      } else {
        setKeyMessage('Could not check the key (' + ((r.error && r.error.message) || 'error') + '). It was not saved.', false, k);
      }
      return r;
    },
    removeKey() {
      if (!platform.key.editable) return;
      platform.key.remove();
      keyMessage = { text: 'Key removed.', ok: true };
      refresh();
    },
    resume() {
      poller.resume();
      if (keyInfo) keyInfo.reset();
      if (purchases) purchases.reset();
      if (travel) travel.reset();
      if (market) market.reset();
      refresh();
    },
    refresh: () => refresh(),
  };

  const ui = deps.createUi(actions);

  const poller = createPoller({
    lock,
    shared,
    api,
    clock,
    getSettings: () => readSettings(S),
    hasKey: () => !!platform.key.get(),
    onResult,
    purchases,
    travel,
    onAway,
    keyInfo: leaderKeyInfo,
    market,
    // The stored count is per TCT day, so this turns false by itself at 00:00 TCT.
    limitReached: () => boughtToday() === DAILY_LIMIT,
    onStatus: (s) => {
      leader = s.leader;
      markSeen(false);
      refresh();
    },
  });

  let running = false;

  // Reaching 100, or going back below it, pauses or resumes checking: tick now, so the status
  // shows it at once instead of at the next heartbeat (up to 5 s later).
  function wakeAfterCountChange() {
    if (running) poller.tick();
  }

  return {
    actions,
    refresh,
    lock,
    poller,
    keyInfo, // the key info tracker, or null
    capabilities: keyCapabilities, // what the current key can read (see keyinfo.js)
    start: () => {
      running = true;
      return poller.start();
    },
    // Leaving the page: release the lock (another tab takes over at once) and note the time,
    // so the next Torn page knows Torn wasn't closed.
    stop: () => {
      running = false;
      poller.stop();
      markSeen(true);
    },
    // A page coming back from the background (phones pause it): one heartbeat now instead of
    // up to 5 s later. Takes over a stale lock and checks if due; never checks early.
    wake: () => (running ? poller.tick() : Promise.resolve(null)),
    openPanel: () => ui.openPanel(),
  };
}

// ---------------------------------------------------------------------------
// Browser entry point (called by the built userscript, milestone 6)

// Collects the GM_* functions the userscript manager granted. typeof is safe on missing names.
/* global GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_notification, GM_registerMenuCommand */
export function gmFromGlobals() {
  return {
    GM_xmlhttpRequest: typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : undefined,
    GM_getValue: typeof GM_getValue === 'function' ? GM_getValue : undefined,
    GM_setValue: typeof GM_setValue === 'function' ? GM_setValue : undefined,
    GM_notification: typeof GM_notification === 'function' ? GM_notification : undefined,
    GM_registerMenuCommand: typeof GM_registerMenuCommand === 'function' ? GM_registerMenuCommand : undefined,
  };
}

export const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id),
};

// win: the page window. gm: GM_* functions (gmFromGlobals()). overrides: used by the dev preview.
// Pages the script stays off. The header's @exclude covers userscript managers; this check
// also covers loaders that ignore @exclude (Torn PDA). loc: { pathname, search }.
export function isExcludedPage(loc) {
  if (!loc || loc.pathname !== '/page.php') return false;
  return new URLSearchParams(loc.search || '').get('sid') === 'attack';
}

export function boot(win, gm, overrides = {}) {
  if (isExcludedPage(win.location)) return null; // attack page: never run there
  if (win.document.getElementById('tssm-root')) return null; // already running in this page
  const platform = overrides.platform || createPlatform({ window: win, localStorage: win.localStorage, sessionStorage: win.sessionStorage, ...gm });
  const log = createLogger(() => platform.key.get());
  const api = overrides.api || createApiClient({ request: platform.request, getKey: () => platform.key.get(), log });
  const app = createApp({
    platform,
    api,
    storage: win.localStorage,
    clock: overrides.clock || realClock,
    createUi: (actions) => createUi({ document: win.document, window: win, actions }),
  });
  win.addEventListener('storage', (e) => {
    // The "seen" heartbeat changes nothing on screen: no refresh for it.
    if (!e.key || (e.key.startsWith('tssm.') && e.key !== SEEN_KEY)) app.refresh();
  });
  // Leaving the page releases the lock so another tab takes over at once.
  // A page restored from the back/forward cache starts again.
  win.addEventListener('pagehide', () => app.stop());
  win.addEventListener('pageshow', (e) => {
    if (e.persisted) app.start();
  });
  // Phones pause background pages; when the page is visible again, catch up at once.
  win.document.addEventListener('visibilitychange', () => {
    if (!win.document.hidden) app.wake();
  });
  if (platform.registerMenu) platform.registerMenu('Open Shop Monitor', () => app.openPanel());
  app.start();
  return app;
}
