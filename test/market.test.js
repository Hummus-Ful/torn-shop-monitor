import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  itemsUrl, parseItemValues, marketFigures, formatMarket, formatMarketShort, createMarketTracker,
  MARKET_KEY, MARKET_MAX_AGE_MS, MARKET_RETRY_MS,
} from '../src/market.js';
import { createApiClient } from '../src/api.js';
import { FakeStorage, FakeClock, readSource, FAKE_KEY } from './support/helpers.js';

const MIN = 60 * 1000;
const quietLog = { info() {}, warn() {}, error() {} };

// A /v2/torn/{ids}/items answer shaped like Torn's spec (TornItemsResponse), deprecated fields
// included, so the tests prove they are ignored.
function itemsResponse(prices, { untradable = [] } = {}) {
  return {
    items: Object.entries(prices).map(([id, market]) => ({
      id: Number(id),
      name: 'Item ' + id,
      description: 'A made-up item.',
      effect: null,
      requirement: null,
      image: 'https://www.torn.com/images/items/' + id + '/large.png',
      type: 'Supply Pack',
      sub_type: null,
      is_masked: false,
      is_tradable: !untradable.includes(Number(id)),
      is_found_in_city: true,
      value: {
        vendor: { country: 'Torn', name: 'Print Store' },
        shops: [{ country: 'Torn', shop: 'Print Store', buy_price: 15, sell_price: 7 }],
        buy_price: 999999,
        sell_price: 888888,
        market_price: market,
      },
      circulation: 123456,
      details: null,
    })),
  };
}

describe('items URL and parsing', () => {
  test('IDs are deduplicated, sorted and only positive whole numbers', () => {
    assert.equal(itemsUrl([1318, 3, 1318, -1, 'x']), 'https://api.torn.com/v2/torn/3,1318/items');
    assert.equal(itemsUrl([2.5, 0, 7]), 'https://api.torn.com/v2/torn/7/items');
  });

  test('reads market_price and is_tradable only; the deprecated prices are ignored', () => {
    const r = parseItemValues(itemsResponse({ 1318: 4950, 66: 0 }, { untradable: [66] }));
    assert.deepEqual(r, {
      ok: true,
      values: { 1318: { market: 4950, tradable: true }, 66: { market: null, tradable: false } },
    });
  });

  test('items without a numeric id are skipped; a missing value counts as no market value', () => {
    const r = parseItemValues({ items: [{ name: 'x' }, { id: '5' }, null, { id: 7, is_tradable: true }] });
    assert.deepEqual(r, { ok: true, values: { 7: { market: null, tradable: true } } });
  });

  test('Torn errors keep their code; malformed bodies have code null', () => {
    assert.deepEqual(parseItemValues({ error: { code: 2, error: 'Incorrect key' } }), { ok: false, error: { code: 2, message: 'Incorrect key' } });
    for (const bad of [null, 'x', [], { items: 'no' }, {}]) {
      const r = parseItemValues(bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(r.error.code, null);
    }
  });

  test('src/market.js never names the deprecated fields', () => {
    const code = readSource('src/market.js');
    for (const name of ['vendor', 'buy_price', 'sell_price']) assert.ok(!code.includes(name), name);
  });

  test('the API client sends the key in the header only', async () => {
    const calls = [];
    const api = createApiClient({
      request: async (url, headers) => {
        calls.push({ url, headers });
        return { status: 200, text: JSON.stringify(itemsResponse({ 3: 100, 1318: 4950 })) };
      },
      getKey: () => FAKE_KEY,
      log: quietLog,
    });
    const r = await api.fetchItemValues([1318, 3]);
    assert.equal(r.ok, true);
    assert.equal(r.values[1318].market, 4950);
    assert.deepEqual(calls, [{ url: 'https://api.torn.com/v2/torn/3,1318/items', headers: { Authorization: 'ApiKey ' + FAKE_KEY } }]);
    const noKey = createApiClient({ request: async () => assert.fail('no call without a key'), getKey: () => '', log: quietLog });
    assert.equal((await noKey.fetchItemValues([1])).error.kind, 'no-key');
  });
});

describe('figures and text', () => {
  test('gain', () => {
    const fig = marketFigures(2500, 4950);
    assert.deepEqual(fig, { market: 4950, diff: 2450, ratio: 1.98 });
    assert.equal(formatMarket(fig), 'Market $4,950 · +$2,450 each (x2.0)');
    assert.equal(formatMarketShort(fig), '$4,950 (+$2,450 each, x2.0)');
  });
  test('loss and zero', () => {
    assert.equal(formatMarket(marketFigures(1000, 700)), 'Market $700 · -$300 each (x0.7)');
    assert.equal(formatMarket(marketFigures(500, 500)), 'Market $500 · +$0 each (x1.0)');
  });
  test('missing values: no figures, no text', () => {
    for (const [p, m] of [[null, 100], [100, null], [0, 100], [100, 0], [-5, 100], [NaN, 100]]) {
      assert.equal(marketFigures(p, m), null, p + ',' + m);
    }
    assert.equal(formatMarket(null), '');
    assert.equal(formatMarketShort(null), '');
  });
  test('ASCII only apart from the middle dot, and a plain x for the ratio', () => {
    const text = formatMarket(marketFigures(15, 1234567));
    assert.equal(text, 'Market $1,234,567 · +$1,234,552 each (x82304.5)');
    assert.match(text.replace('·', ''), /^[\x20-\x7e]+$/);
  });
});

describe('market tracker', () => {
  function setup(initialIds = [1318]) {
    const storage = new FakeStorage();
    const clock = new FakeClock();
    const world = { ids: initialIds, calls: [], fail: null };
    const api = {
      async fetchItemValues(ids) {
        world.calls.push(ids);
        if (world.fail) return { ok: false, error: { code: world.fail, kind: 'api', message: 'Simulated error ' + world.fail } };
        const values = {};
        for (const id of ids) values[id] = { market: id * 10, tradable: true };
        return { ok: true, values };
      },
    };
    const tracker = createMarketTracker({ storage, api, clock, watchedIds: () => world.ids });
    return { storage, clock, world, tracker };
  }

  test('due at start; not after a read; due again after 60 min', async () => {
    const { clock, tracker, world } = setup();
    assert.equal(tracker.isDue(clock.now()), true);
    assert.deepEqual(await tracker.read(), { result: 'read', calls: 1 });
    assert.deepEqual(tracker.value(1318), { market: 13180, tradable: true });
    assert.equal(tracker.isDue(clock.now()), false);
    await clock.advance(MARKET_MAX_AGE_MS - 1);
    assert.equal(tracker.isDue(clock.now()), false);
    await clock.advance(1);
    assert.equal(tracker.isDue(clock.now()), true);
    assert.equal(world.calls.length, 1);
  });

  test('nothing watched: never due', () => {
    const { clock, tracker } = setup([]);
    assert.equal(tracker.isDue(clock.now()), false);
  });

  test('a newly watched item makes it due at once; one value serves the same item in two shops', async () => {
    const { clock, tracker, world } = setup([1318, 1318]);
    await tracker.read();
    assert.deepEqual(world.calls, [[1318]]);
    await clock.advance(MIN);
    world.ids = [1318, 66];
    assert.equal(tracker.isDue(clock.now()), true);
    await tracker.read();
    assert.deepEqual(world.calls[1], [66, 1318]);
    world.ids = [66];
    assert.equal(tracker.isDue(clock.now()), false, 'an unwatched item needs no read');
  });

  test('150 watched IDs: 2 calls of at most 100', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => i + 1);
    const { tracker, world } = setup(ids);
    assert.deepEqual(await tracker.read(), { result: 'read', calls: 2 });
    assert.deepEqual(world.calls.map((c) => c.length), [100, 50]);
    assert.equal(Object.keys(tracker.values()).length, 150);
  });

  test('a failure keeps the old values and waits 15 min; reset() ends the wait', async () => {
    const { clock, tracker, world, storage } = setup();
    await tracker.read();
    await clock.advance(MARKET_MAX_AGE_MS);
    world.fail = 17;
    assert.deepEqual(await tracker.read(), { result: 'failed', calls: 1 });
    assert.deepEqual(tracker.value(1318), { market: 13180, tradable: true });
    const s = JSON.parse(storage.getItem(MARKET_KEY));
    assert.equal(s.failCount, 1);
    assert.equal(s.lastError.code, 17);
    assert.equal(tracker.isDue(clock.now() + MARKET_RETRY_MS - 1), false);
    assert.equal(tracker.isDue(clock.now() + MARKET_RETRY_MS), true);
    tracker.reset();
    assert.equal(tracker.isDue(clock.now()), true);
  });

  test('a thrown error counts as a failure', async () => {
    const storage = new FakeStorage();
    const clock = new FakeClock();
    const api = { fetchItemValues: async () => { throw new Error('offline'); } };
    const tracker = createMarketTracker({ storage, api, clock, watchedIds: () => [1] });
    assert.deepEqual(await tracker.read(), { result: 'failed', calls: 1 });
    assert.equal(tracker.isDue(clock.now()), false);
  });

  test('stored state never contains the key', async () => {
    const storage = new FakeStorage();
    const clock = new FakeClock();
    const api = createApiClient({
      request: async () => ({ status: 200, text: JSON.stringify(itemsResponse({ 1318: 4950 })) }),
      getKey: () => FAKE_KEY,
      log: quietLog,
    });
    const tracker = createMarketTracker({ storage, api, clock, watchedIds: () => [1318] });
    await tracker.read();
    assert.deepEqual(tracker.value(1318), { market: 4950, tradable: true });
    assert.ok(!storage.dump().includes(FAKE_KEY));
    assert.ok(!storage.dump().includes(FAKE_KEY.slice(0, 8)));
  });
});
