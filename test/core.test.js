import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCityShops,
  computeAmounts,
  dayKey,
  dayStartMs,
  msUntilReset,
  currentCount,
  formatDuration,
  decideAlerts,
  snoozeRecord,
  dismissRecord,
  isMuted,
  keepUserHolds,
  isStale,
  hasActiveWatch,
  clampInterval,
  classifyError,
  backoffDelay,
  planNext,
  isValidKeyFormat,
  maskKey,
  maskSecrets,
  createLogger,
  recordCall,
  callsInLastMinute,
  SNOOZE_MS,
} from '../src/core.js';
import { loadFixture, withStock, withoutItem, FAKE_KEY } from './support/helpers.js';

const GLUE = { itemId: 1318, shopId: 113, enabled: true };
const BAT = { itemId: 2, shopId: 100, enabled: true }; // Baseball Bat, 555 in stock in the fixture
const T0 = Date.UTC(2026, 10, 27, 12, 0, 0);
// Fixture copy with Glue at a given stock (tests never rely on the fixture's own stock values).
const glueAt = (n) => withStock(loadFixture(), 113, 1318, n);

describe('parseCityShops', () => {
  test('parses the real fixture', () => {
    const data = loadFixture();
    const r = parseCityShops(data);
    assert.equal(r.ok, true);
    assert.equal(r.shops.length, 14);
    assert.equal(r.items.size, 110);
    assert.equal(r.skipped, 0);
    // Stock values come from the fixture, so the test holds when the fixture is refreshed.
    const raw = data.cityshops.find((s) => s.id === 113).items.find((i) => i.id === 1318);
    assert.deepEqual(r.items.get('113:1318'), {
      itemId: 1318, name: 'Glue', shopId: 113, shopName: 'Print Store', price: 15, stock: raw.stock.current, stockDefault: raw.stock.default,
    });
  });

  test('empty shops are kept as shops with no items', () => {
    const r = parseCityShops(loadFixture());
    for (const id of [106, 109, 112]) assert.ok(r.shops.some((s) => s.id === id));
    assert.ok(![...r.items.values()].some((i) => i.shopId === 106));
  });

  test('missing item is simply absent', () => {
    const r = parseCityShops(withoutItem(loadFixture(), 113, 1318));
    assert.equal(r.items.has('113:1318'), false);
    assert.equal(r.items.size, 109);
  });

  test('missing fields: bad items and shops are skipped, not thrown on', () => {
    const data = loadFixture();
    const print = data.cityshops.find((s) => s.id === 113);
    print.items.push({ id: 5000, name: 'No stock' });
    print.items.push({ name: 'No id', price: 1, stock: { current: 1 } });
    print.items.push(null);
    print.items.push({ id: 5001, stock: { current: 3 } }); // no name, no price: kept
    data.cityshops.push({ name: 'No id shop', items: [] });
    data.cityshops.push({ id: 120 }); // no name, no items
    const r = parseCityShops(data);
    assert.equal(r.ok, true);
    assert.equal(r.skipped, 4);
    assert.deepEqual(r.items.get('113:5001'), {
      itemId: 5001, name: 'Item 5001', shopId: 113, shopName: 'Print Store', price: null, stock: 3, stockDefault: null,
    });
    assert.ok(r.shops.some((s) => s.id === 120 && s.name === 'Shop 120'));
  });

  test('error body (HTTP 200) is reported before anything else', () => {
    const r = parseCityShops({ error: { code: 2, error: 'Incorrect key' }, cityshops: [] });
    assert.deepEqual(r, { ok: false, error: { code: 2, message: 'Incorrect key' } });
  });

  test('garbage input', () => {
    assert.equal(parseCityShops(null).ok, false);
    assert.equal(parseCityShops('x').ok, false);
    assert.equal(parseCityShops({}).ok, false);
    assert.equal(parseCityShops({}).error.code, null);
  });
});

describe('computeAmounts', () => {
  test('Glue example from the plan: 640 in stock, 20 bought', () => {
    assert.deepEqual(computeAmounts({ stock: 640, price: 15, bought: 20 }), { remaining: 80, canBuy: 80, totalCost: 1200 });
  });
  test('stock 0', () => {
    assert.deepEqual(computeAmounts({ stock: 0, price: 15, bought: 0 }), { remaining: 100, canBuy: 0, totalCost: 0 });
  });
  test('100 already bought', () => {
    assert.deepEqual(computeAmounts({ stock: 500, price: 15, bought: 100 }), { remaining: 0, canBuy: 0, totalCost: 0 });
  });
  test('more than 100 bought never goes negative', () => {
    assert.equal(computeAmounts({ stock: 5, price: 1, bought: 130 }).remaining, 0);
  });
  test('stock above 100 is capped by the allowance', () => {
    assert.deepEqual(computeAmounts({ stock: 1000, price: 10, bought: 0 }), { remaining: 100, canBuy: 100, totalCost: 1000 });
  });
  test('stock below the allowance', () => {
    assert.equal(computeAmounts({ stock: 7, price: 10, bought: 50 }).canBuy, 7);
  });
  test('unknown price gives no total', () => {
    assert.equal(computeAmounts({ stock: 7, price: null, bought: 0 }).totalCost, null);
  });
});

describe('Torn day (UTC)', () => {
  test('day key just before and after midnight', () => {
    assert.equal(dayKey(Date.UTC(2026, 10, 27, 23, 59, 59, 999)), '2026-11-27');
    assert.equal(dayKey(Date.UTC(2026, 10, 28, 0, 0, 0, 0)), '2026-11-28');
  });
  test('month end', () => {
    assert.equal(dayKey(Date.UTC(2026, 10, 30, 23, 59, 59, 999)), '2026-11-30');
    assert.equal(dayKey(Date.UTC(2026, 11, 1, 0, 0, 0, 0)), '2026-12-01');
  });
  test('year end', () => {
    assert.equal(dayKey(Date.UTC(2026, 11, 31, 23, 59, 59, 999)), '2026-12-31');
    assert.equal(dayKey(Date.UTC(2027, 0, 1, 0, 0, 0, 0)), '2027-01-01');
  });
  test('day start and time until reset', () => {
    const t = Date.UTC(2026, 10, 27, 20, 48, 0);
    assert.equal(dayStartMs(t), Date.UTC(2026, 10, 27));
    assert.equal(msUntilReset(t), (3 * 60 + 12) * 60 * 1000);
    assert.equal(formatDuration(msUntilReset(t)), '3 h 12 min');
    assert.equal(msUntilReset(Date.UTC(2026, 10, 28)), 24 * 3600 * 1000);
    assert.equal(formatDuration(1), '1 min');
    assert.equal(formatDuration(0), '0 min');
  });
  test('count resets when the stored day is not today', () => {
    const stored = { day: '2026-11-27', bought: 61 };
    assert.deepEqual(currentCount(stored, Date.UTC(2026, 10, 27, 23, 59, 59, 999)), stored);
    assert.deepEqual(currentCount(stored, Date.UTC(2026, 10, 28, 0, 0, 0)), { day: '2026-11-28', bought: 0 });
    assert.deepEqual(currentCount({ day: '2026-12-31', bought: 5 }, Date.UTC(2027, 0, 1)), { day: '2027-01-01', bought: 0 });
    assert.deepEqual(currentCount(null, T0), { day: '2026-11-27', bought: 0 });
    assert.deepEqual(currentCount({ day: '2026-11-27', bought: 'x' }, T0), { day: '2026-11-27', bought: 0 });
    assert.deepEqual(currentCount({ day: '2026-11-27', bought: 250 }, T0), { day: '2026-11-27', bought: 100 });
  });
});

describe('decideAlerts', () => {
  const run = (data, records, extra = {}) =>
    decideAlerts({ watchList: [GLUE], parsed: parseCityShops(data), records, now: T0, bought: 0, ...extra });

  test('out -> in fires once; in -> in does not', () => {
    let r = run(glueAt(0), {});
    assert.equal(r.alerts.length, 0);
    assert.equal(r.records['113:1318'].state, 'out');

    r = run(withStock(loadFixture(), 113, 1318, 640), r.records);
    assert.equal(r.alerts.length, 1);
    assert.equal(r.alerts[0].live.stock, 640);
    assert.deepEqual(r.alerts[0].amounts, { remaining: 100, canBuy: 100, totalCost: 1500 });

    r = run(withStock(loadFixture(), 113, 1318, 600), r.records);
    assert.equal(r.alerts.length, 0);
  });

  test('in -> out -> in fires again', () => {
    let r = run(withStock(loadFixture(), 113, 1318, 10), { '113:1318': { state: 'out', notified: false, snoozeUntil: 0 } });
    assert.equal(r.alerts.length, 1);
    r = run(glueAt(0), r.records);
    assert.equal(r.alerts.length, 0);
    r = run(withStock(loadFixture(), 113, 1318, 10), r.records);
    assert.equal(r.alerts.length, 1);
  });

  test('not listed -> in fires; missing item shows as notListed with no alert', () => {
    let r = run(withoutItem(loadFixture(), 113, 1318), {});
    assert.equal(r.records['113:1318'].state, 'notListed');
    assert.equal(r.alerts.length, 0);
    r = run(withStock(loadFixture(), 113, 1318, 3), r.records);
    assert.equal(r.alerts.length, 1);
  });

  test('minStock: below the threshold counts as out', () => {
    const watch = [{ ...GLUE, minStock: 50 }];
    const go = (n, rec) => decideAlerts({ watchList: watch, parsed: parseCityShops(withStock(loadFixture(), 113, 1318, n)), records: rec, now: T0 });
    let r = go(0, {});
    r = go(10, r.records);
    assert.equal(r.alerts.length, 0);
    assert.equal(r.records['113:1318'].state, 'out');
    r = go(50, r.records);
    assert.equal(r.alerts.length, 1);
  });

  test('first check after load alerts for items already in stock, unless switched off', () => {
    const data = loadFixture();
    assert.equal(decideAlerts({ watchList: [BAT], parsed: parseCityShops(data), records: {}, now: T0 }).alerts.length, 1);
    const off = decideAlerts({ watchList: [BAT], parsed: parseCityShops(data), records: {}, now: T0, alertOnLoad: false });
    assert.equal(off.alerts.length, 0);
    assert.equal(off.records['100:2'].notified, true);
    // ...but it still alerts after it sells out and comes back
    let r = decideAlerts({ watchList: [BAT], parsed: parseCityShops(withStock(loadFixture(), 100, 2, 0)), records: off.records, now: T0, alertOnLoad: false });
    r = decideAlerts({ watchList: [BAT], parsed: parseCityShops(data), records: r.records, now: T0, alertOnLoad: false });
    assert.equal(r.alerts.length, 1);
  });

  test('snooze silences for 10 min, then alerts again if still in stock', () => {
    const data = withStock(loadFixture(), 113, 1318, 100);
    let r = run(data, { '113:1318': { state: 'out', notified: false, snoozeUntil: 0 } });
    assert.equal(r.alerts.length, 1);
    const records = { '113:1318': snoozeRecord(r.records['113:1318'], T0) };
    r = run(data, records, { now: T0 + SNOOZE_MS - 1 });
    assert.equal(r.alerts.length, 0);
    assert.deepEqual(r.held, [{ key: '113:1318', reason: 'snoozed' }]);
    r = run(data, r.records, { now: T0 + SNOOZE_MS });
    assert.equal(r.alerts.length, 1);
  });

  test('dismiss: muted for the rest of the Torn day, even through sold out and back', () => {
    const data = withStock(loadFixture(), 113, 1318, 100);
    const rec = dismissRecord({ state: 'in', notified: false, snoozeUntil: T0 + 99999 }, T0);
    assert.equal(rec.mutedDay, '2026-11-27');
    assert.equal(rec.snoozeUntil, 0, 'replaces the snooze');
    let r = run(data, { '113:1318': rec });
    assert.equal(r.alerts.length, 0);
    assert.equal(r.held.length, 0);
    r = run(glueAt(0), r.records, { now: T0 + 60000 });
    r = run(data, r.records, { now: T0 + 120000 });
    assert.equal(r.alerts.length, 0, 'restock the same day stays quiet');
    r = run(withoutItem(loadFixture(), 113, 1318), r.records, { now: T0 + 180000 });
    r = run(data, r.records, { now: T0 + 240000 });
    assert.equal(r.alerts.length, 0, 'a missing reading does not re-arm it either');
    // last minute of the day: still muted
    const lastMinute = Date.UTC(2026, 10, 27, 23, 59, 30);
    r = run(data, r.records, { now: lastMinute });
    assert.equal(r.alerts.length, 0);
    assert.equal(r.records['113:1318'].mutedDay, '2026-11-27');
  });

  test('dismiss: alerts again after 00:00 TCT if still in stock', () => {
    const data = withStock(loadFixture(), 113, 1318, 100);
    let r = run(data, { '113:1318': dismissRecord({ state: 'in', notified: true, snoozeUntil: 0 }, T0) });
    assert.equal(r.alerts.length, 0);
    r = run(data, r.records, { now: Date.UTC(2026, 10, 28, 0, 0, 0) });
    assert.equal(r.alerts.length, 1);
    assert.equal(r.records['113:1318'].mutedDay, undefined, 'the mute is gone');
    r = run(data, r.records, { now: Date.UTC(2026, 10, 28, 0, 1, 0) });
    assert.equal(r.alerts.length, 0, 'and it alerts once, as usual');
  });

  test('isMuted and keepUserHolds', () => {
    const muted = dismissRecord({ state: 'in', notified: false, snoozeUntil: 0 }, T0);
    assert.equal(isMuted(muted, T0), true);
    assert.equal(isMuted(muted, Date.UTC(2026, 10, 28, 0, 0, 0)), false);
    assert.equal(isMuted(undefined, T0), false);
    const records = {
      a: muted,
      b: { state: 'in', notified: true, snoozeUntil: 0 },
      c: { ...muted, mutedDay: '2026-11-26' },
      d: snoozeRecord({ state: 'in', notified: true, snoozeUntil: 0 }, T0 - 60000),
      e: snoozeRecord({ state: 'in', notified: true, snoozeUntil: 0 }, T0 - SNOOZE_MS),
      f: null,
    };
    assert.deepEqual(keepUserHolds(records, T0), {
      a: { mutedDay: '2026-11-27' },
      d: { snoozeUntil: T0 - 60000 + SNOOZE_MS },
    });
    assert.deepEqual(keepUserHolds(null, T0), {});
  });

  test('a kept snooze still holds the alert, then lets it through', () => {
    const data = withStock(loadFixture(), 113, 1318, 640);
    const records = keepUserHolds({ '113:1318': snoozeRecord({ state: 'in', notified: true }, T0) }, T0 + 1000);
    let r = run(data, records, { now: T0 + 60000 });
    assert.equal(r.alerts.length, 0);
    assert.deepEqual(r.held, [{ key: '113:1318', reason: 'snoozed' }]);
    r = run(data, r.records, { now: T0 + SNOOZE_MS });
    assert.equal(r.alerts.length, 1);
  });

  test('daily limit reached: no alert, held as limitReached', () => {
    const data = withStock(loadFixture(), 113, 1318, 100);
    let r = run(data, {}, { bought: 100 });
    assert.equal(r.alerts.length, 0);
    assert.deepEqual(r.held, [{ key: '113:1318', reason: 'limitReached' }]);
    // new Torn day, count back to 0: it alerts if still in stock
    r = run(data, r.records, { bought: 0 });
    assert.equal(r.alerts.length, 1);
  });

  test('travelling holds the alert until the user is back', () => {
    const data = withStock(loadFixture(), 113, 1318, 100);
    let r = run(data, { '113:1318': { state: 'out', notified: false, snoozeUntil: 0 } }, { travelling: true });
    assert.equal(r.alerts.length, 0);
    assert.deepEqual(r.held, [{ key: '113:1318', reason: 'travelling' }]);
    r = run(data, r.records, { travelling: true });
    assert.equal(r.alerts.length, 0);
    r = run(data, r.records, { travelling: false });
    assert.equal(r.alerts.length, 1);
  });

  test('travelling, item sold out before return: no alert', () => {
    let r = run(withStock(loadFixture(), 113, 1318, 100), {}, { travelling: true });
    r = run(glueAt(0), r.records, { travelling: false });
    assert.equal(r.alerts.length, 0);
  });

  test('disabled entries are ignored but keep their record', () => {
    const rec = { '113:1318': { state: 'out', notified: false, snoozeUntil: 0 } };
    const r = decideAlerts({ watchList: [{ ...GLUE, enabled: false }], parsed: parseCityShops(withStock(loadFixture(), 113, 1318, 5)), records: rec, now: T0 });
    assert.equal(r.alerts.length, 0);
    assert.deepEqual(r.records, rec);
  });

  test('several items alert together, each with the full remaining allowance', () => {
    const data = withStock(loadFixture(), 113, 1318, 640);
    const r = decideAlerts({ watchList: [GLUE, BAT], parsed: parseCityShops(data), records: {}, now: T0, bought: 20 });
    assert.equal(r.alerts.length, 2);
    for (const a of r.alerts) assert.equal(a.amounts.canBuy, 80);
  });
});

describe('small helpers', () => {
  test('isStale: older than 2 minutes', () => {
    assert.equal(isStale(T0, T0 + 120000), false);
    assert.equal(isStale(T0, T0 + 120001), true);
    assert.equal(isStale(undefined, T0), true);
  });
  test('hasActiveWatch', () => {
    assert.equal(hasActiveWatch([]), false);
    assert.equal(hasActiveWatch([{ ...GLUE, enabled: false }]), false);
    assert.equal(hasActiveWatch([{ ...GLUE, enabled: false }, BAT]), true);
    assert.equal(hasActiveWatch(undefined), false);
  });
  test('clampInterval: 30 to 300 s', () => {
    assert.equal(clampInterval(10), 30);
    assert.equal(clampInterval(45), 45);
    assert.equal(clampInterval(1000), 300);
    assert.equal(clampInterval('x'), 30);
  });
  test('call counter keeps the last 60 s', () => {
    let calls = [];
    calls = recordCall(calls, T0);
    calls = recordCall(calls, T0 + 30000);
    assert.equal(callsInLastMinute(calls, T0 + 59999), 2);
    assert.equal(callsInLastMinute(calls, T0 + 60000), 1);
    calls = recordCall(calls, T0 + 89999);
    assert.deepEqual(calls, [T0 + 30000, T0 + 89999]);
    calls = recordCall(calls, T0 + 90000); // T0 + 30000 is now exactly 60 s old: dropped
    assert.deepEqual(calls, [T0 + 89999, T0 + 90000]);
  });
});

describe('errors and backoff', () => {
  test('each code maps to the planned action', () => {
    for (const c of [1, 2]) assert.deepEqual(classifyError(c), { action: 'stop', reason: classifyError(c).reason, keyProblem: true });
    for (const c of [10, 13, 16, 18]) {
      assert.equal(classifyError(c).action, 'stop');
      assert.equal(classifyError(c).keyProblem, false);
    }
    assert.deepEqual(classifyError(5), { action: 'wait', delayMs: 60000, reason: 'Torn rate limit hit' });
    assert.deepEqual(classifyError(8), { action: 'wait', delayMs: 600000, reason: 'IP blocked by Torn' });
    assert.equal(classifyError(9).action, 'backoff');
    assert.equal(classifyError(17).action, 'backoff');
    assert.equal(classifyError(14).action, 'untilReset');
    assert.equal(classifyError(null).action, 'backoff');
    assert.deepEqual(classifyError(99), { action: 'backoff', reason: 'Unknown API error code 99', unknown: true });
    assert.equal(classifyError(2).reason, 'API key rejected');
  });

  test('backoff steps: 30 s, 60 s, 120 s, then every 5 min', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 20].map(backoffDelay), [30000, 60000, 120000, 300000, 300000, 300000]);
  });

  test('planNext: success resets backoff and uses the interval', () => {
    let s = { failCount: 0 };
    s = planNext(s, { ok: false, error: { code: null } }, T0, 30);
    assert.equal(s.delayMs, 30000);
    s = planNext(s, { ok: false, error: { code: 17 } }, T0, 30);
    assert.equal(s.delayMs, 60000);
    s = planNext(s, { ok: false }, T0, 30);
    assert.equal(s.delayMs, 120000);
    s = planNext(s, { ok: false }, T0, 30);
    assert.equal(s.delayMs, 300000);
    assert.equal(s.failCount, 4);
    s = planNext(s, { ok: true }, T0, 60);
    assert.deepEqual(s, { failCount: 0, delayMs: 60000, stopped: null, status: 'ok' });
  });

  test('planNext: a long interval is never shortened by backoff', () => {
    assert.equal(planNext({ failCount: 0 }, { ok: false }, T0, 200).delayMs, 200000);
  });

  test('planNext: key problems stop checks', () => {
    const s = planNext({ failCount: 2 }, { ok: false, error: { code: 2 } }, T0, 30);
    assert.equal(s.delayMs, null);
    assert.deepEqual(s.stopped, { reason: 'API key rejected', keyProblem: true });
  });

  test('planNext: rate limit waits 60 s without a backoff step; code 14 waits for 00:00 TCT', () => {
    const s = planNext({ failCount: 0 }, { ok: false, error: { code: 5 } }, T0, 30);
    assert.equal(s.delayMs, 60000);
    assert.equal(s.failCount, 0);
    assert.equal(planNext({ failCount: 0 }, { ok: false, error: { code: 14 } }, T0, 30).delayMs, 12 * 3600 * 1000);
    assert.equal(planNext({ failCount: 0 }, { ok: false, error: { code: 8 } }, T0, 30).delayMs, 600000);
  });
});

describe('key handling', () => {
  test('format check: 16 letters and digits', () => {
    assert.equal(isValidKeyFormat(FAKE_KEY), true);
    assert.equal(isValidKeyFormat('short'), false);
    assert.equal(isValidKeyFormat('TestKey00000000!'), false);
    assert.equal(isValidKeyFormat('TestKey0000000012'), false);
    assert.equal(isValidKeyFormat(undefined), false);
  });

  test('masking shows only the first 4 characters', () => {
    assert.equal(maskKey(FAKE_KEY), 'Test…');
    assert.equal(maskSecrets('key=' + FAKE_KEY + ' and ' + FAKE_KEY, FAKE_KEY), 'key=Test… and Test…');
    assert.equal(maskSecrets('nothing here', ''), 'nothing here');
  });

  test('logger never writes the key', () => {
    const lines = [];
    const sink = { log: (s) => lines.push(s), warn: (s) => lines.push(s), error: (s) => lines.push(s) };
    const log = createLogger(() => FAKE_KEY, sink);
    log.info('Authorization: ApiKey ' + FAKE_KEY);
    log.warn({ headers: { Authorization: 'ApiKey ' + FAKE_KEY } });
    log.error(new Error('bad key ' + FAKE_KEY));
    assert.equal(lines.length, 3);
    for (const l of lines) {
      assert.ok(!l.includes(FAKE_KEY), l);
      assert.ok(l.includes('Test…'), l);
    }
  });
});

describe('computeAmounts with the wallet', () => {
  test('the wallet limits how many you can buy', () => {
    assert.deepEqual(computeAmounts({ stock: 640, price: 15, bought: 20, wallet: 1000 }),
      { remaining: 80, canBuy: 66, totalCost: 990, walletLimited: true, affordable: 66, fullCount: 80, fullCost: 1200, walletShort: 200 });
  });
  test('walletShort: what to add to buy everything stock and allowance allow', () => {
    assert.equal(computeAmounts({ stock: 640, price: 15, bought: 20, wallet: 1200 }).walletShort, 0, 'exactly enough');
    assert.equal(computeAmounts({ stock: 640, price: 15, bought: 20, wallet: 1199 }).walletShort, 1, '$1 short');
    assert.equal(computeAmounts({ stock: 640, price: 15, bought: 20, wallet: 0 }).walletShort, 1200);
    assert.equal(computeAmounts({ stock: 640, price: 15, bought: 20, wallet: 250000 }).walletShort, 0);
    // Stock below the allowance: only the stock counts, not the whole allowance.
    const few = computeAmounts({ stock: 5, price: 15, bought: 20, wallet: 100 });
    assert.equal(few.fullCount, 5);
    assert.equal(few.fullCost, 75);
    assert.equal(few.walletShort, 0);
    const none = computeAmounts({ stock: 0, price: 15, bought: 0, wallet: 100 });
    assert.equal(none.fullCount, 0);
    assert.equal(none.walletShort, 0);
    assert.equal(computeAmounts({ stock: 640, price: 15, bought: 100, wallet: 0 }).fullCount, 0, '100 of 100 bought');
    assert.equal(computeAmounts({ stock: 7, price: null, bought: 0, wallet: 3 }).walletShort, null, 'no price');
  });
  test('enough cash: stock and allowance decide, walletLimited false', () => {
    const r = computeAmounts({ stock: 640, price: 15, bought: 20, wallet: 250000 });
    assert.equal(r.canBuy, 80);
    assert.equal(r.walletLimited, false);
    assert.equal(r.affordable, 16666);
    // Exactly enough is not limited by the wallet either.
    assert.equal(computeAmounts({ stock: 640, price: 15, bought: 20, wallet: 1200 }).walletLimited, false);
  });
  test('wallet below one item: nothing to buy', () => {
    const r = computeAmounts({ stock: 640, price: 15, bought: 0, wallet: 14 });
    assert.equal(r.canBuy, 0);
    assert.equal(r.affordable, 0);
    assert.equal(r.totalCost, 0);
    assert.equal(r.walletLimited, true);
  });
  test('wallet 0 with no stock is not called wallet-limited', () => {
    const r = computeAmounts({ stock: 0, price: 15, bought: 0, wallet: 0 });
    assert.equal(r.canBuy, 0);
    assert.equal(r.walletLimited, false);
  });
  test('price unknown: the wallet is ignored', () => {
    const r = computeAmounts({ stock: 7, price: null, bought: 0, wallet: 3 });
    assert.equal(r.canBuy, 7);
    assert.equal(r.affordable, null);
    assert.equal(r.walletLimited, false);
    assert.equal(r.totalCost, null);
  });
  test('no wallet: exactly the result without one', () => {
    for (const wallet of [null, undefined, NaN, 'x']) {
      assert.deepEqual(computeAmounts({ stock: 640, price: 15, bought: 20, wallet }), computeAmounts({ stock: 640, price: 15, bought: 20 }));
    }
  });
  test('never negative', () => {
    const r = computeAmounts({ stock: 5, price: 10, bought: 130, wallet: -50 });
    assert.equal(r.canBuy, 0);
    assert.equal(r.affordable, null);
  });
});
