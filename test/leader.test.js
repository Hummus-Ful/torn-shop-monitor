import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createLeaderLock,
  createSharedState,
  createPoller,
  randomTabId,
  LOCK_KEY,
  STATE_KEY,
  TICK_MS,
} from '../src/leader.js';
import { createApiClient } from '../src/api.js';
import { createTravelTracker } from '../src/travel.js';
import { FakeStorage, FakeClock, loadFixture, FAKE_KEY } from './support/helpers.js';

const quietLog = { info() {}, warn() {}, error() {} };
const WATCH = [{ itemId: 1318, shopId: 113, enabled: true }];

describe('leader lock', () => {
  const setup = () => {
    const storage = new FakeStorage();
    const clock = new FakeClock();
    const now = () => clock.now();
    const a = createLeaderLock({ storage, now, tabId: 'A' });
    const b = createLeaderLock({ storage, now, tabId: 'B' });
    return { storage, clock, a, b };
  };

  test('first tab takes the lock, second does not', () => {
    const { a, b, storage, clock } = setup();
    assert.equal(a.tick(), true);
    assert.equal(b.tick(), false);
    assert.deepEqual(JSON.parse(storage.getItem(LOCK_KEY)), { tabId: 'A', time: clock.now() });
    assert.equal(a.isLeader(), true);
    assert.equal(b.isLeader(), false);
  });

  test('leader refreshes the lock every 10 s, not more often', async () => {
    const { a, clock } = setup();
    const t0 = clock.now();
    a.tick();
    await clock.advance(5000);
    a.tick();
    assert.equal(a.read().time, t0);
    await clock.advance(5000);
    a.tick();
    assert.equal(a.read().time, t0 + 10000);
  });

  test('a lock older than 25 s is taken over; at exactly 25 s it is not', async () => {
    const { a, b, clock } = setup();
    a.tick(); // A then freezes
    await clock.advance(25000);
    assert.equal(b.tick(), false);
    await clock.advance(1);
    assert.equal(b.tick(), true);
    // A wakes up: B's lock is fresh, so A is no longer the leader
    assert.equal(a.tick(), false);
    assert.equal(a.isLeader(), false);
  });

  test('a lock kept fresh is never taken over', async () => {
    const { a, b, clock } = setup();
    for (let i = 0; i < 30; i++) {
      assert.equal(a.tick(), true);
      assert.equal(b.tick(), false);
      await clock.advance(5000);
    }
  });

  test('release lets another tab take over at once', () => {
    const { a, b } = setup();
    a.tick();
    b.release(); // not B's lock: no effect
    assert.equal(b.tick(), false);
    a.release();
    assert.equal(b.tick(), true);
  });

  test('a broken lock value counts as free', () => {
    const { b, storage } = setup();
    storage.setItem(LOCK_KEY, '{oops');
    assert.equal(b.tick(), true);
    storage.setItem(LOCK_KEY, JSON.stringify({ tabId: 'A' }));
    assert.equal(b.tick(), true);
  });

  test('random tab ids differ', () => {
    assert.notEqual(randomTabId(), randomTabId());
  });
});

// Builds one "tab": its own lock and poller over shared storage, a shared fake API.
function makeTab(id, world, overrides = {}) {
  const lock = createLeaderLock({ storage: world.storage, now: () => world.clock.now(), tabId: id });
  const shared = createSharedState(world.storage);
  const results = [];
  const statuses = [];
  const poller = createPoller({
    lock,
    shared,
    api: world.api,
    clock: world.clock,
    getSettings: () => world.settings,
    hasKey: () => !!world.key,
    onResult: (parsed, at) => results.push({ at, size: parsed.items.size }),
    onStatus: (s) => statuses.push(s),
    ...overrides,
  });
  return { id, lock, shared, poller, results, statuses };
}

function makeWorld(responder) {
  const world = {
    storage: new FakeStorage(),
    clock: new FakeClock(),
    settings: { intervalSec: 30, paused: false, watchList: WATCH },
    key: FAKE_KEY,
    calls: [],
  };
  // The real API client with a fake request function: no network anywhere.
  const request = async (url, headers) => {
    world.calls.push({ at: world.clock.now(), url, headers });
    return responder(world.calls.length, world);
  };
  world.api = createApiClient({ request, getKey: () => world.key, log: quietLog });
  return world;
}

const okResponse = () => ({ status: 200, text: JSON.stringify(loadFixture()) });
const errResponse = (code) => () => ({ status: 200, text: JSON.stringify({ error: { code, error: 'x' } }) });

describe('poller with key info', () => {
  // Due until it has been read once.
  function fakeKeyInfo() {
    const k = { reads: 0, isDue: () => k.reads === 0, read: async () => (k.reads++, 'read') };
    return k;
  }

  test('read once when due, counted in the calls, followed by the check in the same tick', async () => {
    const world = makeWorld(okResponse);
    const keyInfo = fakeKeyInfo();
    const a = makeTab('A', world, { keyInfo });
    const b = makeTab('B', world, { keyInfo });
    assert.equal(await a.poller.tick(), 'checked');
    await b.poller.tick();
    assert.equal(keyInfo.reads, 1);
    assert.equal(a.statuses.at(-1).callsLastMinute, 2);
    await a.poller.tick();
    assert.equal(keyInfo.reads, 1);
  });

  test('not read while idle, stopped or away', async () => {
    const cases = [
      ['paused', (world) => (world.settings = { ...world.settings, paused: true }), {}],
      ['stopped', (world) => createSharedState(world.storage).update({ stopped: { reason: 'x', keyProblem: true } }), {}],
      ['away', () => {}, { travel: { away: () => ({ resumeAt: 0 }), canRead: () => false } }],
    ];
    for (const [name, arrange, extra] of cases) {
      const world = makeWorld(okResponse);
      const keyInfo = fakeKeyInfo();
      arrange(world);
      await makeTab('A', world, { keyInfo, ...extra }).poller.tick();
      assert.equal(keyInfo.reads, 0, name);
    }
  });

  test('a slow read is not started twice, holds back the log and lets stock checks run', async () => {
    const world = makeWorld(okResponse);
    let finish;
    let reads = 0;
    let logReads = 0;
    const keyInfo = { isDue: () => true, read: () => (reads++, new Promise((r) => (finish = r))) };
    const purchases = { isDue: () => true, read: async () => (logReads++, 'read') };
    const a = makeTab('A', world, { keyInfo, purchases });
    const first = a.poller.tick();
    assert.equal(await a.poller.tick(), 'checked');
    assert.equal(reads, 1);
    assert.equal(logReads, 0);
    finish('read');
    await first;
    assert.equal(logReads, 1);
  });
});

describe('poller', () => {
  test('only the leader tab calls the API, once per 30 s', async () => {
    const world = makeWorld(okResponse);
    const tabs = [makeTab('A', world), makeTab('B', world), makeTab('C', world)];
    for (const t of tabs) await t.poller.start();
    await world.clock.advance(5 * 60 * 1000);
    // t=0 plus every 30 s for 5 min
    assert.equal(world.calls.length, 11);
    const gaps = world.calls.slice(1).map((c, i) => c.at - world.calls[i].at);
    assert.ok(gaps.every((g) => g === 30000), gaps.join(','));
    assert.equal(tabs[0].results.length, 11);
    assert.equal(tabs[1].results.length, 0);
    assert.equal(tabs[2].results.length, 0);
    // every tab sees the same shared status
    const last = (t) => t.statuses[t.statuses.length - 1];
    assert.equal(last(tabs[1]).lastCheckAt, last(tabs[0]).lastCheckAt);
    assert.equal(last(tabs[0]).leader, true);
    assert.equal(last(tabs[1]).leader, false);
    assert.equal(last(tabs[0]).callsLastMinute, 2);
  });

  test('when the leader closes, another tab carries on the schedule without a burst', async () => {
    const world = makeWorld(okResponse);
    const a = makeTab('A', world);
    const b = makeTab('B', world);
    await a.poller.start();
    await b.poller.start();
    await world.clock.advance(60 * 1000); // checks at 0, 30, 60
    assert.equal(world.calls.length, 3);
    a.poller.stop(); // tab closed: lock released
    await world.clock.advance(TICK_MS);
    assert.equal(world.calls.length, 3, 'B waits for the shared next check time');
    await world.clock.advance(30 * 1000 - TICK_MS);
    assert.equal(world.calls.length, 4);
    assert.equal(b.results.length, 1);
  });

  test('a frozen leader is replaced after 25 s', async () => {
    const world = makeWorld(okResponse);
    const a = makeTab('A', world);
    const b = makeTab('B', world);
    await a.poller.tick(); // A checks at t=0, then freezes (never ticks again)
    await b.poller.start();
    await world.clock.advance(60 * 1000);
    // B takes over after the lock is stale (> 25 s) and checks when due
    assert.ok(b.results.length >= 1);
    assert.equal(world.calls.length, 1 + b.results.length);
    assert.equal(JSON.parse(world.storage.getItem(LOCK_KEY)).tabId, 'B');
  });

  test('paused, empty watch list, all items off, or no key: no calls', async () => {
    const cases = [
      { paused: true },
      { watchList: [] },
      { watchList: [{ ...WATCH[0], enabled: false }] },
    ];
    for (const c of cases) {
      const world = makeWorld(okResponse);
      Object.assign(world.settings, c);
      const a = makeTab('A', world);
      await a.poller.start();
      await world.clock.advance(120000);
      assert.equal(world.calls.length, 0, JSON.stringify(c));
    }
    const world = makeWorld(okResponse);
    world.key = '';
    const a = makeTab('A', world);
    await a.poller.start();
    await world.clock.advance(120000);
    assert.equal(world.calls.length, 0);
    assert.equal(a.shared.get().status, 'noKey');
  });

  test('no key comes before every other idle reason', async () => {
    const cases = [{}, { paused: true }, { watchList: [] }, { watchList: [{ ...WATCH[0], enabled: false }] }];
    for (const c of cases) {
      const world = makeWorld(okResponse);
      Object.assign(world.settings, c);
      world.key = '';
      const a = makeTab('A', world);
      await a.poller.start();
      assert.equal(a.shared.get().status, 'noKey', JSON.stringify(c));
      assert.equal(world.calls.length, 0);
    }
  });

  test('unpausing resumes checks', async () => {
    const world = makeWorld(okResponse);
    world.settings.paused = true;
    const a = makeTab('A', world);
    await a.poller.start();
    await world.clock.advance(60000);
    assert.equal(a.shared.get().status, 'paused');
    world.settings.paused = false;
    await world.clock.advance(TICK_MS);
    assert.equal(world.calls.length, 1);
  });

  test('daily limit reached: no checks or log reads until it clears', async () => {
    const world = makeWorld(okResponse);
    let limit = true;
    let logReads = 0;
    const purchases = { isDue: () => true, read: async () => { logReads++; return 'read'; } };
    const a = makeTab('A', world, { limitReached: () => limit, purchases });
    await a.poller.start();
    await world.clock.advance(120000);
    assert.equal(world.calls.length, 0);
    assert.equal(logReads, 0);
    assert.equal(a.shared.get().status, 'limitReached');
    limit = false;
    await world.clock.advance(TICK_MS);
    assert.equal(world.calls.length, 1);
    assert.equal(logReads, 1);
  });

  test('when the limit clears before the next check is due, the status clears at once', async () => {
    const world = makeWorld(okResponse);
    let limit = false;
    const a = makeTab('A', world, { limitReached: () => limit });
    await a.poller.start(); // checks at t=0, next at 30 s
    limit = true;
    await a.poller.tick();
    assert.equal(a.shared.get().status, 'limitReached');
    limit = false;
    await a.poller.tick();
    assert.equal(a.shared.get().status, 'ok');
    assert.equal(world.calls.length, 1, 'no extra check: it waits for its time');
  });

  test('the user’s own Pause wins over the daily limit', async () => {
    const world = makeWorld(okResponse);
    world.settings.paused = true;
    const a = makeTab('A', world, { limitReached: () => true });
    await a.poller.start();
    assert.equal(a.shared.get().status, 'paused');
  });

  test('rejected key stops every tab until resume()', async () => {
    let reply = errResponse(2);
    const world = makeWorld(() => reply());
    const a = makeTab('A', world);
    const b = makeTab('B', world);
    await a.poller.start();
    await b.poller.start();
    assert.equal(world.calls.length, 1);
    assert.deepEqual(a.shared.get().stopped, { reason: 'API key rejected', keyProblem: true });
    a.poller.stop(); // B becomes leader: it must not retry the bad key
    await world.clock.advance(10 * 60 * 1000);
    assert.equal(world.calls.length, 1);
    assert.equal(b.statuses[b.statuses.length - 1].stopped.reason, 'API key rejected');

    reply = okResponse; // user saves a new key
    b.poller.resume();
    await world.clock.advance(TICK_MS);
    assert.equal(world.calls.length, 2);
    assert.equal(b.shared.get().stopped, null);
    assert.equal(b.results.length, 1);
  });

  test('network errors back off 30, 60, 120, 300 s; one success restores the interval', async () => {
    let failing = true;
    const world = makeWorld(() => {
      if (failing) throw new Error('offline');
      return okResponse();
    });
    world.settings.intervalSec = 30;
    const a = makeTab('A', world);
    await a.poller.start(); // fail 1 at t=0
    await world.clock.advance(30000); // fail 2
    await world.clock.advance(60000); // fail 3
    await world.clock.advance(120000); // fail 4
    await world.clock.advance(300000); // fail 5
    const t0 = world.calls[0].at;
    assert.deepEqual(world.calls.map((c) => (c.at - t0) / 1000), [0, 30, 90, 210, 510]);
    assert.equal(a.shared.get().failCount, 5);
    assert.equal(a.shared.get().lastError.kind, 'network');
    failing = false;
    await world.clock.advance(300000); // success at 810
    await world.clock.advance(30000); // back to 30 s
    assert.deepEqual(world.calls.slice(5).map((c) => (c.at - t0) / 1000), [810, 840]);
    assert.equal(a.shared.get().failCount, 0);
  });

  test('rate limit (code 5) waits 60 s', async () => {
    const world = makeWorld((n) => (n === 1 ? errResponse(5)() : okResponse()));
    const a = makeTab('A', world);
    await a.poller.start();
    await world.clock.advance(60000);
    assert.deepEqual(world.calls.map((c) => c.at - world.calls[0].at), [0, 60000]);
    assert.equal(a.shared.get().lastError.message, 'Torn rate limit hit');
  });

  test('interval setting is clamped to 30-300 s', async () => {
    const world = makeWorld(okResponse);
    world.settings.intervalSec = 5;
    const a = makeTab('A', world);
    await a.poller.start();
    await world.clock.advance(60000);
    assert.equal(world.calls.length, 3);
  });

  test('a slow request is never overlapped by a second check', async () => {
    let release;
    const world = makeWorld(() => new Promise((r) => (release = () => r(okResponse()))));
    world.settings.intervalSec = 30;
    const a = makeTab('A', world);
    const first = a.poller.tick(); // starts the request, does not resolve yet
    assert.equal(await a.poller.tick(), 'busy');
    release();
    assert.equal(await first, 'checked');
    assert.equal(world.calls.length, 1);
  });

  test('shared storage holds stock and status, never the key', async () => {
    const world = makeWorld(okResponse);
    const a = makeTab('A', world);
    await a.poller.start();
    const state = JSON.parse(world.storage.getItem(STATE_KEY));
    const raw = loadFixture().cityshops.find((s) => s.id === 113).items.find((i) => i.id === 1318);
    assert.deepEqual(state.snapshot.items['113:1318'], { stock: raw.stock.current, price: 15 });
    assert.equal(Object.keys(state.snapshot.items).length, 110);
    assert.ok(!world.storage.dump().includes(FAKE_KEY));
    assert.ok(!world.storage.dump().includes(FAKE_KEY.slice(0, 8)));
  });

  test('every request goes to the cityshops URL with the key in the header only', async () => {
    const world = makeWorld(okResponse);
    const a = makeTab('A', world);
    await a.poller.start();
    await world.clock.advance(60000);
    for (const c of world.calls) {
      assert.equal(c.url, 'https://api.torn.com/v2/torn/cityshops');
      assert.equal(c.headers.Authorization, 'ApiKey ' + FAKE_KEY);
    }
  });
});

describe('poller with market values', () => {
  // Due hourly; counts its reads and reports one call per read (two with `calls: 2`).
  function fakeMarket(world, calls = 1) {
    const m = {
      reads: [],
      isDue: (now) => !m.reads.length || now - m.reads.at(-1) >= 60 * 60 * 1000,
      read: async () => (m.reads.push(world.clock.now()), { result: 'read', calls }),
    };
    return m;
  }
  const marketWorld = (responder = okResponse) => {
    const world = makeWorld(responder);
    world.settings.showMarket = true;
    return world;
  };

  test('read after a successful stock check, then at most hourly, each request counted', async () => {
    const world = marketWorld();
    const market = fakeMarket(world, 2);
    const a = makeTab('A', world, { market });
    assert.equal(await a.poller.start(), 'checked');
    assert.deepEqual(market.reads, [world.clock.now()]);
    assert.equal(a.statuses.at(-1).callsLastMinute, 3, 'one stock check plus two market calls');
    await world.clock.advance(59 * 60 * 1000);
    assert.equal(market.reads.length, 1);
    await world.clock.advance(60 * 1000);
    assert.equal(market.reads.length, 2);
    assert.equal(market.reads[1] - market.reads[0], 60 * 60 * 1000);
  });

  test('not read while idle, paused, stopped, away, at the daily limit, or with the option off', async () => {
    const cases = [
      ['paused', (w) => (w.settings.paused = true), {}],
      ['nothing watched', (w) => (w.settings.watchList = []), {}],
      ['no key', (w) => (w.key = ''), {}],
      ['option off', (w) => (w.settings.showMarket = false), {}],
      ['stopped', (w) => createSharedState(w.storage).update({ stopped: { reason: 'x', keyProblem: true } }), {}],
      ['limit', () => {}, { limitReached: () => true }],
      ['away', () => {}, { travel: { away: () => ({ resumeAt: 0 }), canRead: () => false } }],
    ];
    for (const [name, arrange, extra] of cases) {
      const world = marketWorld();
      const market = fakeMarket(world);
      arrange(world);
      await makeTab('A', world, { market, ...extra }).poller.tick();
      assert.equal(market.reads.length, 0, name);
    }
  });

  test('a check that stops (rejected key) is not followed by a market read', async () => {
    const world = marketWorld(errResponse(2));
    const market = fakeMarket(world);
    assert.equal(await makeTab('A', world, { market }).poller.tick(), 'stopped');
    assert.equal(market.reads.length, 0);
  });

  test('a failed market read leaves the stock checks alone', async () => {
    const world = marketWorld();
    const market = { isDue: () => true, read: async () => { throw new Error('boom'); } };
    const a = makeTab('A', world, { market });
    assert.equal(await a.poller.start(), 'checked');
    await world.clock.advance(30000);
    assert.equal(world.calls.length, 2);
    assert.equal(a.shared.get().stopped, null);
    assert.equal(a.shared.get().failCount, 0);
  });

  test('followers never read', async () => {
    const world = marketWorld();
    const market = fakeMarket(world);
    await makeTab('A', world).poller.tick();
    await makeTab('B', world, { market }).poller.tick();
    assert.equal(market.reads.length, 0);
  });
});

describe('poller: landing heads-up', () => {
  const MIN = 60000;
  // A flight home landing at T (status.until empty, as on Torn), read through the real tracker.
  function setup({ headsUp = true } = {}) {
    const world = makeWorld(okResponse);
    world.settings = { ...world.settings, landingHeadsUp: headsUp };
    const T = world.clock.now() + 10 * MIN;
    const flight = { destination: 'Torn', departedAt: T - 30 * MIN, arrivalAt: T };
    const flying = { ok: true, status: { state: 'Traveling', description: 'Traveling to Torn', until: null }, extra: { wallet: null, travel: flight } };
    const okay = { ok: true, status: { state: 'Okay', description: 'Okay', until: null }, extra: { wallet: null, travel: flight } };
    const status = { calls: [], reply: flying };
    const statusApi = {
      async fetchStatus(want) {
        status.calls.push({ at: world.clock.now(), want });
        return status.reply;
      },
    };
    const travel = createTravelTracker({ storage: world.storage, api: statusApi, clock: world.clock, extras: () => ['travel'] });
    const opts = [];
    let aways = 0;
    const tab = (id) => makeTab(id, world, {
      travel,
      onAway: () => aways++,
      onResult: (parsed, at, o) => opts.push({ at, o }),
    });
    return { world, T, status, okay, travel, opts, aways: () => aways, tab };
  }

  test('one stock check 60 s before landing, then the next read 3 s after landing', async () => {
    const s = setup();
    const a = s.tab('A');
    assert.equal(await a.poller.tick(), 'away');
    assert.equal(a.shared.get().nextCheckAt, s.T - MIN, 'waits for the heads-up');
    assert.equal(s.aways(), 1);
    assert.equal(s.world.calls.length, 0);

    await s.world.clock.advance(s.T - MIN - s.world.clock.now() - 1000);
    assert.equal(await a.poller.tick(), 'waiting');
    await s.world.clock.advance(1000);
    assert.equal(await a.poller.tick(), 'preLanding');
    assert.equal(s.status.calls.length, 2, 'one status call');
    assert.equal(s.world.calls.length, 1, 'one stock call');
    assert.equal(a.statuses.at(-1).callsLastMinute, 2);
    assert.deepEqual(s.opts.map((x) => x.o), [{ preLanding: { arrivalAt: s.T } }]);
    assert.equal(s.aways(), 1, 'no onAway on the heads-up path');
    assert.equal(a.shared.get().nextCheckAt, s.T + 3000);
    assert.equal(a.shared.get().status, 'away');

    await s.world.clock.advance(s.T + 3000 - s.world.clock.now() - 1);
    assert.equal(await a.poller.tick(), 'waiting');
    s.status.reply = s.okay;
    await s.world.clock.advance(1);
    assert.equal(await a.poller.tick(), 'checked');
    assert.equal(s.status.calls.length, 3);
    assert.equal(s.world.calls.length, 2);
    assert.equal(s.opts.at(-1).o, undefined, 'a normal check after landing');
  });

  test('option off: no stock call before landing; next read 3 s after landing', async () => {
    const s = setup({ headsUp: false });
    const a = s.tab('A');
    await a.poller.tick();
    assert.equal(a.shared.get().nextCheckAt, s.T + 3000);
    await s.world.clock.advance(s.T - s.world.clock.now());
    await a.poller.tick();
    assert.equal(s.world.calls.length, 0);
    assert.equal(s.status.calls.length, 1, 'no calls during the flight');
  });

  test('one heads-up per flight, also when another tab takes over', async () => {
    const s = setup();
    const a = s.tab('A');
    await a.poller.tick();
    await s.world.clock.advance(s.T - MIN - s.world.clock.now());
    assert.equal(await a.poller.tick(), 'preLanding');
    assert.equal(s.travel.get().preLandingDoneFor, s.T);
    a.poller.stop(); // the leader closes
    const b = s.tab('B');
    // Pretend B's schedule was reset (e.g. a Resume) while still in the air before landing.
    b.shared.update({ nextCheckAt: null });
    assert.equal(await b.poller.tick(), 'away');
    assert.equal(s.world.calls.length, 1, 'no second heads-up');
    assert.equal(b.shared.get().nextCheckAt, s.T + 3000);
  });

  test('a failed heads-up check still waits for landing', async () => {
    const s = setup();
    s.world.api = { fetchCityShops: async () => ({ ok: false, error: { code: null, kind: 'network', message: 'offline' } }) };
    const a = s.tab('A');
    await a.poller.tick();
    await s.world.clock.advance(s.T - MIN - s.world.clock.now());
    assert.equal(await a.poller.tick(), 'failed');
    assert.equal(a.shared.get().nextCheckAt, s.T + 3000);
    assert.equal(a.shared.get().lastError.kind, 'network');
    assert.equal(s.opts.length, 0);
  });
});
