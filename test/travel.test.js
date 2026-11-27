import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseUserStatus, planAway, createTravelTracker, TRAVEL_KEY, AWAY_MIN_MS } from '../src/travel.js';
import { FakeStorage, FakeClock } from './support/helpers.js';

const T0 = Date.UTC(2026, 10, 27, 12, 0, 0);
const MIN = 60000;
const body = (status) => ({ profile: { id: 4188435, name: 'Stray_Dog', level: 43, gender: 'Male', status } });
const OKAY = { description: 'Okay', details: null, state: 'Okay', color: 'green', until: null };

describe('parseUserStatus', () => {
  test('Okay, as in the documented example', () => {
    assert.deepEqual(parseUserStatus(body(OKAY)), { ok: true, status: { state: 'Okay', description: 'Okay', until: null } });
  });

  test('Traveling with until and plane type; only state, description and until are kept', () => {
    const r = parseUserStatus(body({ description: 'Traveling to Mexico', details: 'x', state: 'Traveling', color: 'blue', until: 1795000000, plane_image_type: 'private_jet' }));
    assert.deepEqual(r, { ok: true, status: { state: 'Traveling', description: 'Traveling to Mexico', until: 1795000000 } });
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
      state: 'Traveling', description: 'Traveling to Japan', until: T0 + 40 * MIN, resumeAt: T0 + 40 * MIN,
    });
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
