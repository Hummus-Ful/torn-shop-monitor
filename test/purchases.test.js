import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  logUrl, parsePurchaseLog, countToday, createPurchaseTracker,
  LOG_URL, LOG_INTERVAL_MS, PURCHASES_KEY,
} from '../src/purchases.js';
import { createApiClient } from '../src/api.js';
import { FakeStorage, FakeClock, loadLogFixture, shopBuy, FAKE_KEY } from './support/helpers.js';

const quietLog = { info() {}, warn() {}, error() {} };
const NOV27 = Date.UTC(2026, 10, 27);
const EVENING = Date.UTC(2026, 10, 27, 20, 0, 0); // after the newest fixture entry (15:00 UTC)
const ok = (json) => ({ status: 200, text: JSON.stringify(json) });
const tornError = (code) => ({ ok: false, error: { code, kind: 'api', message: 'Error ' + code } });

describe('log URL', () => {
  test('log type 4200, from 00:00 TCT today in seconds, limit 100, no key', () => {
    const url = logUrl(EVENING);
    assert.equal(url, LOG_URL + '?log=4200&from=' + NOV27 / 1000 + '&limit=100');
    assert.ok(url.startsWith('https://api.torn.com/v2/user/log?'));
    assert.ok(!url.includes('key'));
    assert.ok(!url.includes('cat='));
  });
  test('from is the same all day and moves at 00:00 UTC', () => {
    assert.equal(logUrl(NOV27), logUrl(NOV27 + 86399999));
    assert.notEqual(logUrl(NOV27 - 1), logUrl(NOV27));
  });
});

describe('parsePurchaseLog', () => {
  test('reads the real sample', () => {
    const r = parsePurchaseLog(loadLogFixture());
    assert.equal(r.ok, true);
    assert.equal(r.entries.length, 5);
    assert.equal(r.skipped, 0);
    assert.deepEqual(r.entries[0], { id: 'AnonLogEntry00000001', timestamp: 1795791600, item: 731, quantity: 100, area: 110 });
  });
  test('skips other log types and broken entries', () => {
    const json = loadLogFixture();
    json.log[1].details.id = 4201;
    delete json.log[2].data.quantity;
    json.log[3].timestamp = 'yesterday';
    json.log.push(null);
    const r = parsePurchaseLog(json);
    assert.equal(r.entries.length, 2);
    assert.equal(r.skipped, 4);
  });
  test('an empty log is fine', () => {
    assert.deepEqual(parsePurchaseLog({ log: [] }), { ok: true, entries: [], skipped: 0 });
  });
  test('Torn error bodies (HTTP 200) and bad shapes', () => {
    assert.deepEqual(parsePurchaseLog({ error: { code: 16, error: 'Access level of this key is not high enough' } }), {
      ok: false, error: { code: 16, message: 'Access level of this key is not high enough' },
    });
    assert.equal(parsePurchaseLog({ log: {} }).error.code, null);
    assert.equal(parsePurchaseLog(null).ok, false);
    assert.equal(parsePurchaseLog('text').ok, false);
  });
});

describe('countToday', () => {
  const entries = (list) => parsePurchaseLog({ log: list }).entries;

  test('real sample: only the buy from today counts', () => {
    const c = countToday(parsePurchaseLog(loadLogFixture()).entries, EVENING);
    assert.equal(c.day, '2026-11-27');
    assert.equal(c.bought, 100);
    assert.deepEqual(c.buys, [{ area: 110, item: 731, quantity: 100 }]);
  });
  test('adds quantities, not entries; groups by shop and item', () => {
    const c = countToday(entries([
      shopBuy(EVENING - 1000, 1318, 30, 113),
      shopBuy(EVENING - 2000, 1382, 1, 113),
      shopBuy(EVENING - 3000, 1318, 30, 113),
    ]), EVENING);
    assert.equal(c.bought, 61);
    assert.deepEqual(c.buys, [{ area: 113, item: 1318, quantity: 60 }, { area: 113, item: 1382, quantity: 1 }]);
  });
  test('entries before 00:00 TCT are ignored, even if Torn ignored `from`', () => {
    const c = countToday(entries([
      shopBuy(NOV27, 1318, 5, 113), // exactly 00:00:00 counts
      shopBuy(NOV27 - 1000, 1318, 50, 113), // 23:59:59 the day before
    ]), EVENING);
    assert.equal(c.bought, 5);
  });
  test('capped at 100, total kept', () => {
    const c = countToday(entries([shopBuy(EVENING - 1000, 1318, 80, 113), shopBuy(EVENING - 2000, 731, 70, 110)]), EVENING);
    assert.equal(c.bought, 100);
    assert.equal(c.total, 150);
  });
  test('nothing bought today', () => {
    assert.deepEqual(countToday([], EVENING), { day: '2026-11-27', bought: 0, total: 0, buys: [] });
  });
});

describe('purchase tracker', () => {
  function setup(results) {
    const clock = new FakeClock(EVENING);
    const storage = new FakeStorage();
    const set = [];
    const calls = [];
    const api = {
      async fetchPurchaseLog(now) {
        calls.push(now);
        const r = results.length > 1 ? results.shift() : results[0];
        if (r instanceof Error) throw r;
        return r;
      },
    };
    const tracker = createPurchaseTracker({ storage, api, clock, setBought: (n, at) => set.push([n, at]) });
    return { clock, storage, set, calls, tracker };
  }
  const logOk = (...list) => ({ ok: true, entries: parsePurchaseLog({ log: list }).entries });

  test('a good read sets the count and waits 2 min', async () => {
    const s = setup([logOk(shopBuy(EVENING - 60000, 1318, 20, 113))]);
    assert.equal(s.tracker.isDue(EVENING), true, 'due at once on a fresh start');
    assert.equal(await s.tracker.read(), 'read');
    assert.deepEqual(s.set, [[20, EVENING]]);
    const st = s.tracker.get();
    assert.equal(st.mode, 'log');
    assert.equal(st.readAt, EVENING);
    assert.equal(st.nextAt, EVENING + LOG_INTERVAL_MS);
    assert.deepEqual(st.buys, [{ area: 113, item: 1318, quantity: 20 }]);
    assert.equal(s.tracker.isDue(EVENING + LOG_INTERVAL_MS - 1), false);
    assert.equal(s.tracker.isDue(EVENING + LOG_INTERVAL_MS), true);
    assert.equal(s.tracker.isFresh(EVENING + 30000), true);
    assert.equal(s.tracker.isFresh(EVENING + 30001), false);
  });
  test('a read from yesterday is not fresh', async () => {
    const s = setup([logOk()]);
    s.clock.t = NOV27 - 10000;
    await s.tracker.read();
    assert.equal(s.tracker.isFresh(NOV27 + 1000), false);
  });
  test('code 16: switches to manual, no more reads until reset', async () => {
    const s = setup([tornError(16)]);
    assert.equal(await s.tracker.read(), 'manual');
    assert.deepEqual(s.set, []);
    const st = s.tracker.get();
    assert.equal(st.mode, 'manual');
    assert.match(st.reason, /access level is too low for the activity log\. A Full Access key is required$/);
    assert.equal(s.tracker.canRead(), false);
    assert.equal(s.tracker.isDue(EVENING + 3600000), false);
    s.tracker.reset();
    assert.equal(s.tracker.canRead(), true);
    assert.equal(s.tracker.isDue(EVENING), true);
    assert.equal(s.tracker.get().mode, null);
  });
  test('other key problems also switch to manual', async () => {
    const s = setup([tornError(2)]);
    assert.equal(await s.tracker.read(), 'manual');
    assert.equal(s.tracker.get().reason, 'API key rejected');
  });
  test('a failed read keeps the last count and backs off', async () => {
    const s = setup([logOk(shopBuy(EVENING - 1000, 1318, 20, 113)), new Error('offline')]);
    await s.tracker.read();
    const delays = [];
    for (let i = 0; i < 4; i++) {
      s.clock.t += 1000;
      assert.equal(await s.tracker.read(), 'failed');
      delays.push(s.tracker.get().nextAt - s.clock.t);
    }
    assert.deepEqual(s.set.length, 1, 'count only set by the good read');
    assert.deepEqual(delays, [120000, 120000, 120000, 300000], 'backoff, never more often than every 2 min');
    const st = s.tracker.get();
    assert.equal(st.mode, 'log', 'still counting from the log');
    assert.equal(st.readAt, EVENING);
    assert.equal(st.lastError.message, 'offline');
  });
  test('rate limit waits; daily read limit waits until 00:00 TCT', async () => {
    const s = setup([tornError(5), tornError(14)]);
    await s.tracker.read();
    assert.equal(s.tracker.get().nextAt, EVENING + 120000);
    await s.tracker.read();
    assert.equal(s.tracker.get().nextAt, NOV27 + 86400000);
  });
  test('state lives in shared storage, never the key', async () => {
    const s = setup([logOk(shopBuy(EVENING - 1000, 1318, 20, 113))]);
    await s.tracker.read();
    const raw = s.storage.getItem(PURCHASES_KEY);
    assert.ok(raw);
    assert.ok(!raw.includes(FAKE_KEY));
  });
});

describe('fetchPurchaseLog', () => {
  function fakeRequest(response) {
    const calls = [];
    const fn = async (url, headers) => {
      calls.push({ url, headers });
      return response;
    };
    fn.calls = calls;
    return fn;
  }

  test('one call to the log URL, key only in the Authorization header', async () => {
    const request = fakeRequest(ok(loadLogFixture()));
    const api = createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog });
    const r = await api.fetchPurchaseLog(EVENING);
    assert.equal(r.ok, true);
    assert.equal(r.entries.length, 5);
    assert.equal(request.calls.length, 1);
    assert.equal(request.calls[0].url, logUrl(EVENING));
    assert.ok(!request.calls[0].url.includes(FAKE_KEY));
    assert.deepEqual(request.calls[0].headers, { Authorization: 'ApiKey ' + FAKE_KEY });
  });
  test('no key: no request', async () => {
    const request = fakeRequest(ok(loadLogFixture()));
    const r = await createApiClient({ request, getKey: () => '', log: quietLog }).fetchPurchaseLog(EVENING);
    assert.equal(r.error.kind, 'no-key');
    assert.equal(request.calls.length, 0);
  });
  test('Torn error codes come back as api errors', async () => {
    const request = fakeRequest(ok({ error: { code: 16, error: 'Access level of this key is not high enough' } }));
    const r = await createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog }).fetchPurchaseLog(EVENING);
    assert.deepEqual(r, { ok: false, error: { code: 16, message: 'Access level of this key is not high enough', kind: 'api' } });
  });
  test('invalid JSON', async () => {
    const request = fakeRequest({ status: 502, text: '<html>Bad gateway</html>' });
    const r = await createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog }).fetchPurchaseLog(EVENING);
    assert.equal(r.error.kind, 'invalid-json');
  });
});
