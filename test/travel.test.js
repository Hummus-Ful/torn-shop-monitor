import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseUserStatus, parseTravel, planAway, createTravelTracker, statusUrl, TRAVEL_KEY, AWAY_MIN_MS, LANDING_GRACE_MS, LANDING_LEAD_MS, DEST_TORN, RECHECK_MS } from '../src/travel.js';
import { FakeStorage, FakeClock } from './support/helpers.js';

const T0 = Date.UTC(2026, 10, 27, 12, 0, 0);
const MIN = 60000;
const body = (status) => ({ profile: { id: 4188435, name: 'Stray_Dog', level: 43, gender: 'Male', status } });
const OKAY = { description: 'Okay', details: null, state: 'Okay', color: 'green', until: null };

describe('parseUserStatus', () => {
  test('Okay, as in the documented example', () => {
    assert.deepEqual(parseUserStatus(body(OKAY)), { ok: true, status: { state: 'Okay', description: 'Okay', until: null }, extra: { wallet: null, travel: null } });
  });

  test('Traveling with until and plane type; only state, description and until are kept', () => {
    const r = parseUserStatus(body({ description: 'Traveling to Mexico', details: 'x', state: 'Traveling', color: 'blue', until: 1795000000, plane_image_type: 'private_jet' }));
    assert.deepEqual(r, { ok: true, status: { state: 'Traveling', description: 'Traveling to Mexico', until: 1795000000 }, extra: { wallet: null, travel: null } });
  });

  test('missing description falls back to the state; a non-number until is null', () => {
    const r = parseUserStatus(body({ state: 'Abroad', until: 'soon' }));
    assert.deepEqual(r.status, { state: 'Abroad', description: 'Abroad', until: null });
  });

  test('Torn error body', () => {
    assert.deepEqual(parseUserStatus({ error: { code: 16, error: 'Access level of this key is not high enough' } }), {
      ok: false, error: { code: 16, message: 'Access level of this key is not high enough' },
    });
    assert.equal(parseUserStatus({ error: { error: 'x' } }).error.code, null);
  });

  test('unexpected shapes are errors, never throws', () => {
    for (const j of [null, 'x', 5, {}, { profile: null }, { profile: {} }, { profile: { status: {} } }, { profile: { status: { state: '' } } }, { profile: { status: { state: 3 } } }]) {
      const r = parseUserStatus(j);
      assert.equal(r.ok, false, JSON.stringify(j));
      assert.equal(r.error.code, null);
    }
  });
});

describe('planAway', () => {
  test('Okay: no pause', () => {
    assert.equal(planAway({ state: 'Okay', description: 'Okay', until: null }, T0), null);
    assert.equal(planAway(null, T0), null);
  });

  test('until in the future (Unix seconds): pause until then', () => {
    const until = (T0 + 40 * MIN) / 1000;
    assert.deepEqual(planAway({ state: 'Traveling', description: 'Traveling to Japan', until }, T0), {
      state: 'Traveling', description: 'Traveling to Japan', until: T0 + 40 * MIN, resumeAt: T0 + 40 * MIN, recheckAt: null,
    });
  });

  test('hospital or jail longer than 30 min: same pause, plus a status recheck in 30 min', () => {
    for (const state of ['Hospital', 'Jail']) {
      const a = planAway({ state, description: 'In ' + state, until: (T0 + 4 * 60 * MIN) / 1000 }, T0);
      assert.equal(a.resumeAt, T0 + 4 * 60 * MIN, state + ': the pause still runs to the release time');
      assert.equal(a.recheckAt, T0 + RECHECK_MS, state);
    }
  });

  test('no recheck for a short stay (30 min or less), Federal, Abroad or Traveling', () => {
    const at = (state, minutes) => planAway({ state, description: state, until: (T0 + minutes * MIN) / 1000 }, T0).recheckAt;
    assert.equal(at('Hospital', 30), null);
    assert.equal(at('Hospital', 10), null);
    assert.equal(at('Jail', 20), null);
    assert.equal(planAway({ state: 'Hospital', description: 'x', until: null }, T0).recheckAt, null);
    for (const state of ['Federal', 'Abroad', 'Traveling']) assert.equal(at(state, 240), null, state);
  });

  test('until sooner than 5 min, past, 0 or null: at least 5 min', () => {
    for (const until of [(T0 + MIN) / 1000, (T0 - 10 * MIN) / 1000, 0, null, -5]) {
      assert.equal(planAway({ state: 'Hospital', description: 'In hospital', until }, T0).resumeAt, T0 + AWAY_MIN_MS, String(until));
    }
    assert.equal(planAway({ state: 'Abroad', description: 'In Mexico', until: 0 }, T0).until, null);
  });

  test('a small positive until is read as seconds from now', () => {
    const a = planAway({ state: 'Jail', description: 'In jail', until: 3600 }, T0);
    assert.equal(a.until, T0 + 3600 * 1000);
    assert.equal(a.resumeAt, T0 + 3600 * 1000);
  });

  test('every state other than Okay pauses', () => {
    for (const state of ['Abroad', 'Awoken', 'Dormant', 'Fallen', 'Federal', 'Hospital', 'Jail', 'Traveling', 'Something new', 'okay']) {
      assert.ok(planAway({ state, description: state, until: null }, T0), state);
    }
  });
});

describe('travel tracker', () => {
  const setup = (...replies) => {
    const storage = new FakeStorage();
    const clock = new FakeClock(T0);
    const api = {
      calls: 0,
      async fetchStatus() {
        this.calls++;
        const r = replies.length > 1 ? replies.shift() : replies[0];
        if (r instanceof Error) throw r;
        return r;
      },
    };
    return { storage, clock, api, tr: createTravelTracker({ storage, api, clock }) };
  };
  const status = (state, until = null) => ({ ok: true, status: { state, description: state, until } });

  test('okay, then away, then okay again; state is shared through storage', async () => {
    const { tr, storage, clock, api } = setup(status('Okay'), status('Traveling', (T0 + 20 * MIN) / 1000), status('Okay'));
    assert.equal(await tr.read(), 'okay');
    assert.equal(tr.away(), null);
    assert.equal(await tr.read(), 'away');
    assert.equal(tr.away().resumeAt, T0 + 20 * MIN);
    const other = createTravelTracker({ storage, api, clock }); // another tab
    assert.equal(other.away().state, 'Traveling');
    assert.equal(await tr.read(), 'okay');
    assert.equal(other.away(), null);
    assert.equal(tr.get().failCount, 0);
    assert.equal(JSON.parse(storage.getItem(TRAVEL_KEY)).checkedAt, T0);
  });

  test('a failed read clears the pause (never holds checking back) and keeps the error', async () => {
    const { tr } = setup(status('Abroad'), new Error('offline'), { ok: false, error: { code: 17, message: 'Backend error' } });
    await tr.read();
    assert.ok(tr.away());
    assert.equal(await tr.read(), 'failed');
    assert.equal(tr.away(), null);
    assert.equal(tr.get().lastError.message, 'offline');
    assert.equal(await tr.read(), 'failed');
    assert.equal(tr.get().lastError.message, 'Backend error');
    assert.equal(tr.get().failCount, 2, 'failed reads in a row are counted');
    assert.equal(tr.canRead(), true);
  });

  test('code 16: unavailable until reset()', async () => {
    const { tr } = setup({ ok: false, error: { code: 16, message: 'Access level of this key is not high enough' } });
    assert.equal(await tr.read(), 'unavailable');
    assert.equal(tr.canRead(), false);
    assert.match(tr.get().reason, /access level is too low/);
    tr.reset();
    assert.equal(tr.canRead(), true);
    assert.equal(tr.get().reason, null);
  });

  test('reset() forgets a pause', async () => {
    const { tr } = setup(status('Hospital', (T0 + 60 * MIN) / 1000));
    await tr.read();
    tr.reset();
    assert.equal(tr.away(), null);
  });

  test('broken stored state counts as empty', () => {
    const { tr, storage } = setup(status('Okay'));
    storage.setItem(TRAVEL_KEY, '{oops');
    assert.deepEqual(tr.get(), {});
    assert.equal(tr.away(), null);
    storage.setItem(TRAVEL_KEY, JSON.stringify({ away: { state: 'Abroad' } })); // no resumeAt
    assert.equal(tr.away(), null);
  });
});

describe('statusUrl', () => {
  test('basic only stays /v2/user/basic; extras go in one combined call, in a fixed order', () => {
    assert.equal(statusUrl([]), 'https://api.torn.com/v2/user/basic');
    assert.equal(statusUrl(undefined), 'https://api.torn.com/v2/user/basic');
    assert.equal(statusUrl(['money']), 'https://api.torn.com/v2/user?selections=basic,money');
    assert.equal(statusUrl(['travel', 'money', 'bogus']), 'https://api.torn.com/v2/user?selections=basic,money,travel');
    assert.equal(statusUrl(['bogus']), 'https://api.torn.com/v2/user/basic');
  });
});

describe('parseUserStatus: extras', () => {
  test('the wallet from money; nothing else from it', () => {
    const r = parseUserStatus({ ...body(OKAY), money: { wallet: 1234, vault: 9, points: 3 } });
    assert.deepEqual(r.status, { state: 'Okay', description: 'Okay', until: null });
    assert.deepEqual(r.extra, { wallet: 1234, travel: null });
  });
  test('no money, or no number in it: wallet null, not an error', () => {
    assert.equal(parseUserStatus(body(OKAY)).extra.wallet, null);
    assert.equal(parseUserStatus({ ...body(OKAY), money: { wallet: '5' } }).extra.wallet, null);
    assert.equal(parseUserStatus({ ...body(OKAY), money: null }).ok, true);
  });
});

describe('travel tracker: extra selections', () => {
  const CODE16 = { ok: false, error: { code: 16, kind: 'api', message: 'Access level of this key is not high enough' } };
  const NO_STATUS = { ok: false, error: { code: null, kind: 'invalid-response', message: 'Response has no profile status' } };
  const okay = (wallet = null) => ({ ok: true, status: { state: 'Okay', description: 'Okay', until: null }, extra: { wallet, travel: null } });
  const setup = (replies, extras = () => ['money']) => {
    const storage = new FakeStorage();
    const clock = new FakeClock(T0);
    const asked = [];
    let onCalls = 0;
    const api = {
      async fetchStatus(want) {
        asked.push(want);
        const r = replies.length > 1 ? replies.shift() : replies[0];
        return typeof r === 'function' ? r(want) : r;
      },
    };
    const tr = createTravelTracker({ storage, api, clock, extras, onCall: () => onCalls++ });
    return { tr, storage, clock, asked, onCalls: () => onCalls };
  };

  test('code 16 on the combined call: one retry without extras, then basic only until reset()', async () => {
    const { tr, asked, onCalls } = setup([CODE16, okay(), okay(), okay(1000)]);
    assert.equal(await tr.read(), 'okay');
    assert.deepEqual(asked, [['money'], []]);
    assert.equal(onCalls(), 1);
    assert.equal(tr.get().extrasOff, true);
    assert.equal(tr.get().mode, null, 'travel detection stays on');
    await tr.read();
    assert.deepEqual(asked[2], [], 'the next read asks without extras');
    assert.equal(onCalls(), 1);
    tr.reset();
    assert.equal(tr.get().extrasOff, false);
    await tr.read();
    assert.deepEqual(asked[3], ['money']);
    assert.equal(tr.extra().wallet, 1000);
  });

  test('combined call ok but without a status: same fallback', async () => {
    const { tr, asked, onCalls } = setup([NO_STATUS, okay()]);
    assert.equal(await tr.read(), 'okay');
    assert.deepEqual(asked, [['money'], []]);
    assert.equal(onCalls(), 1);
    assert.equal(tr.get().extrasOff, true);
    assert.equal(tr.get().failCount, 0);
  });

  test('retryExtras() asks for the extras again, keeping any pause', async () => {
    const { tr, asked } = setup([CODE16, okay(), okay(5)]);
    await tr.read();
    tr.retryExtras();
    assert.equal(tr.get().extrasOff, false);
    await tr.read();
    assert.deepEqual(asked[2], ['money']);
  });

  test('without extras code 16 is handled as before: no retry', async () => {
    const { tr, asked, onCalls } = setup([CODE16], () => []);
    assert.equal(await tr.read(), 'unavailable');
    assert.deepEqual(asked, [[]]);
    assert.equal(onCalls(), 0);
  });

  test('a network error on the combined call is a failed read, not a fallback', async () => {
    const { tr, asked } = setup([{ ok: false, error: { code: null, kind: 'network', message: 'offline' } }]);
    assert.equal(await tr.read(), 'failed');
    assert.equal(asked.length, 1);
    assert.notEqual(tr.get().extrasOff, true);
  });

  test('stores only the wallet amount and when it was read; keeps the last one when a read has none', async () => {
    const { tr, storage, clock } = setup([okay(1234), okay(null)]);
    await tr.read();
    assert.deepEqual(tr.extra(), { wallet: 1234, walletAt: T0, travel: null });
    await clock.advance(MIN);
    await tr.read();
    assert.deepEqual(tr.extra(), { wallet: 1234, walletAt: T0, travel: null });
    const dump = storage.dump();
    for (const s of ['vault', 'points', 'cayman', 'networth', 'TestKey']) assert.ok(!dump.includes(s), s);
  });
});

// Taken live on 2026-12-01 during an airstrip flight home from China: status.until is empty
// while flying, the landing time is only in travel.arrival_at (Unix seconds).
const LIVE_STATUS = { description: 'Traveling from China to Torn', details: '', state: 'Traveling', color: 'blue', until: null, plane_image_type: 'light_aircraft' };
const LIVE_TRAVEL = { destination: 'Torn', method: 'Airstrip', departed_at: 1796115435, arrival_at: 1796124975, time_left: 2397 };
const LIVE_NOW = (LIVE_TRAVEL.arrival_at - LIVE_TRAVEL.time_left) * 1000;
const LIVE_ARRIVAL = 1796124975000;

describe('parseTravel', () => {
  test('the live sample: destination and times in ms; no method or time_left', () => {
    assert.deepEqual(parseTravel(LIVE_TRAVEL), { destination: 'Torn', departedAt: 1796115435000, arrivalAt: LIVE_ARRIVAL });
  });
  test('never flown: null times', () => {
    assert.deepEqual(parseTravel({ destination: 'Torn', method: null, departed_at: null, arrival_at: null, time_left: 0 }),
      { destination: 'Torn', departedAt: null, arrivalAt: null });
  });
  test('times that are not Unix seconds are null', () => {
    assert.deepEqual(parseTravel({ destination: 'Mexico', departed_at: 5, arrival_at: '1796124975' }),
      { destination: 'Mexico', departedAt: null, arrivalAt: null });
  });
  test('garbage is null, never throws', () => {
    for (const t of [null, undefined, 'x', 5, {}, { destination: '' }, { destination: 3 }, []]) assert.equal(parseTravel(t), null, JSON.stringify(t));
  });
  test('parseUserStatus keeps the parsed travel part', () => {
    const r = parseUserStatus({ ...body(LIVE_STATUS), travel: LIVE_TRAVEL });
    assert.deepEqual(r.status, { state: 'Traveling', description: 'Traveling from China to Torn', until: null });
    assert.deepEqual(r.extra.travel, { destination: 'Torn', departedAt: 1796115435000, arrivalAt: LIVE_ARRIVAL });
  });
});

describe('planAway with travel', () => {
  const tr = parseTravel(LIVE_TRAVEL);

  test('flying home (live sample): until = landing, resume 3 s after, heads-up 60 s before', () => {
    const a = planAway(parseUserStatus(body(LIVE_STATUS)).status, LIVE_NOW, tr);
    assert.equal(a.until, LIVE_ARRIVAL);
    assert.equal(a.arrivalAt, LIVE_ARRIVAL);
    assert.equal(a.destination, DEST_TORN);
    assert.equal(a.resumeAt, LIVE_ARRIVAL + LANDING_GRACE_MS);
    assert.equal(a.preLandingAt, LIVE_ARRIVAL - LANDING_LEAD_MS);
    assert.equal(LANDING_GRACE_MS, 3000);
    assert.equal(LANDING_LEAD_MS, 60000);
  });

  test('landing in under 5 minutes: no 5-minute floor', () => {
    const a = planAway(LIVE_STATUS, LIVE_ARRIVAL - 2 * MIN, tr);
    assert.equal(a.resumeAt, LIVE_ARRIVAL + 3000);
    assert.equal(a.preLandingAt, LIVE_ARRIVAL - 60000);
  });

  test('landing in 30 s: no heads-up', () => {
    const a = planAway(LIVE_STATUS, LIVE_ARRIVAL - 30000, tr);
    assert.equal(a.preLandingAt, null);
    assert.equal(a.resumeAt, LIVE_ARRIVAL + 3000);
  });

  test('flying out: no reads until landing abroad, 5-minute floor kept, no heads-up', () => {
    const out = { destination: 'Mexico', departedAt: T0 - 5 * MIN, arrivalAt: T0 + 20 * MIN };
    const st = { state: 'Traveling', description: 'Traveling to Mexico', until: null };
    const a = planAway(st, T0, out);
    assert.equal(a.until, T0 + 20 * MIN);
    assert.equal(a.destination, 'Mexico');
    assert.equal(a.resumeAt, T0 + 20 * MIN + 3000);
    assert.equal(a.preLandingAt, null);
    const soon = planAway(st, T0, { ...out, arrivalAt: T0 + MIN });
    assert.equal(soon.resumeAt, T0 + AWAY_MIN_MS);
  });

  test('abroad: as before, with the destination for display', () => {
    const a = planAway({ state: 'Abroad', description: 'In Mexico', until: 0 }, T0, { destination: 'Mexico', departedAt: T0 - 30 * MIN, arrivalAt: T0 - 10 * MIN });
    assert.equal(a.destination, 'Mexico');
    assert.equal(a.resumeAt, T0 + AWAY_MIN_MS);
    assert.equal(a.until, null);
    assert.equal(a.preLandingAt, null);
  });

  test('without travel data, a landing time in the past, or Hospital: the result without travel', () => {
    const st = { state: 'Traveling', description: 'Traveling to Torn', until: null };
    const plain = { state: 'Traveling', description: 'Traveling to Torn', until: null, resumeAt: T0 + AWAY_MIN_MS, recheckAt: null };
    assert.deepEqual(planAway(st, T0), plain);
    assert.deepEqual(planAway(st, T0, null), plain);
    assert.deepEqual(planAway(st, T0, { destination: 'Torn', departedAt: null, arrivalAt: null }), plain);
    assert.deepEqual(planAway(st, T0, { destination: 'Torn', departedAt: T0 - MIN, arrivalAt: T0 - 1 }), plain);
    const h = { state: 'Hospital', description: 'In hospital', until: (T0 + 10 * MIN) / 1000 };
    assert.deepEqual(planAway(h, T0, tr), planAway(h, T0));
  });
});

describe('travel tracker: travel selection', () => {
  const CODE16 = { ok: false, error: { code: 16, kind: 'api', message: 'Access level of this key is not high enough' } };
  const NO_STATUS = { ok: false, error: { code: null, kind: 'invalid-response', message: 'Response has no profile status' } };
  const reply = (status, travel) => parseUserStatus({ ...body(status), ...(travel ? { travel } : {}) });
  const setup = (replies, now = LIVE_NOW) => {
    const storage = new FakeStorage();
    const clock = new FakeClock(now);
    const asked = [];
    let onCalls = 0;
    const api = {
      async fetchStatus(want) {
        asked.push(want);
        return replies.length > 1 ? replies.shift() : replies[0];
      },
    };
    const tr = createTravelTracker({ storage, api, clock, extras: () => ['travel'], onCall: () => onCalls++ });
    return { tr, storage, clock, asked, onCalls: () => onCalls };
  };

  test('flying home: the pause ends 3 s after landing; only destination and times are stored', async () => {
    const { tr, storage } = setup([reply(LIVE_STATUS, LIVE_TRAVEL)]);
    assert.equal(await tr.read(), 'away');
    assert.equal(tr.away().resumeAt, LIVE_ARRIVAL + 3000);
    assert.equal(tr.away().preLandingAt, LIVE_ARRIVAL - 60000);
    assert.deepEqual(tr.extra().travel, { destination: 'Torn', departedAt: 1796115435000, arrivalAt: LIVE_ARRIVAL });
    const dump = storage.dump();
    for (const s of ['Airstrip', 'method', 'time_left', '2397', 'TestKey']) assert.ok(!dump.includes(s), s);
  });

  test('Okay: the old flight in travel is not used for the pause', async () => {
    const { tr } = setup([reply(OKAY, LIVE_TRAVEL)]);
    assert.equal(await tr.read(), 'okay');
    assert.equal(tr.away(), null);
  });

  test('Hospital: travel is ignored', async () => {
    const h = { description: 'In hospital', details: '', state: 'Hospital', color: 'red', until: Math.floor(LIVE_NOW / 1000) + 600 };
    const { tr } = setup([reply(h, LIVE_TRAVEL)]);
    await tr.read();
    assert.equal(tr.away().destination, undefined);
    assert.equal(tr.away().resumeAt, LIVE_NOW + 600000);
  });

  test('code 16 on basic,travel: retry once without, onCall once, then basic only until reset()', async () => {
    const { tr, asked, onCalls } = setup([CODE16, reply(LIVE_STATUS), reply(LIVE_STATUS), reply(LIVE_STATUS, LIVE_TRAVEL)]);
    assert.equal(await tr.read(), 'away');
    assert.deepEqual(asked, [['travel'], []]);
    assert.equal(onCalls(), 1);
    assert.equal(tr.get().extrasOff, true);
    assert.equal(tr.away().resumeAt, LIVE_NOW + AWAY_MIN_MS, 'no travel data: the 5-minute re-check');
    await tr.read();
    assert.deepEqual(asked[2], []);
    tr.reset();
    assert.equal(tr.get().extrasOff, false);
    await tr.read();
    assert.deepEqual(asked[3], ['travel']);
    assert.equal(tr.away().arrivalAt, LIVE_ARRIVAL);
  });

  test('ok without a profile: same fallback', async () => {
    const { tr, asked, onCalls } = setup([NO_STATUS, reply(LIVE_STATUS)]);
    assert.equal(await tr.read(), 'away');
    assert.deepEqual(asked, [['travel'], []]);
    assert.equal(onCalls(), 1);
    assert.equal(tr.get().extrasOff, true);
  });

  test('markPreLanding() stores the flight whose heads-up ran', async () => {
    const { tr } = setup([reply(LIVE_STATUS, LIVE_TRAVEL)]);
    await tr.read();
    tr.markPreLanding(LIVE_ARRIVAL);
    assert.equal(tr.get().preLandingDoneFor, LIVE_ARRIVAL);
    await tr.read();
    assert.equal(tr.get().preLandingDoneFor, LIVE_ARRIVAL, 'kept across reads');
  });
});
