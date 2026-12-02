import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, readSettings, isExcludedPage, boot, countSnoozed, RECORDS_KEY, ALERT_KEY, SEEN_KEY } from '../src/main.js';
import { createPlatform } from '../src/platform.js';
import { createApiClient } from '../src/api.js';
import { LOCK_KEY } from '../src/leader.js';
import { buildWatchGroups } from '../src/view.js';
import { FakeStorage, FakeClock, loadFixture, withStock, shopBuy, keyInfoResponse, FAKE_KEY, FAKE_KEY_2 } from './support/helpers.js';

const GLUE = '113:1318';
const quietLog = { info() {}, warn() {}, error() {} };

// One browser: shared localStorage, shared GM storage, one fake Torn API.
function makeBrowser() {
  const world = {
    clock: new FakeClock(),
    localStorage: new FakeStorage(),
    gm: new Map(),
    notifications: [],
    calls: [],
    glue: 0,
    reply: null, // set to override the next responses
    logCalls: [], // purchase log calls are kept apart from stock checks
    buys: [], // fake activity log entries, newest first
    logReply: null, // set to override the next log responses
    statusCalls: [], // status (travel) calls are kept apart too
    status: { description: 'Okay', details: null, state: 'Okay', color: 'green', until: null },
    statusReply: null, // set to override the next status responses
    wallet: null, // money.wallet in combined status answers; null = no money part
    // The travel part of combined status answers (Torn's raw shape). Default: never flown.
    travel: { destination: 'Torn', method: null, departed_at: null, arrival_at: null, time_left: 0 },
    keyLevel: 'Full Access', // what the fake API lets the key read in the combined status call
    keyInfoCalls: [], // key info calls are kept apart too
    access: keyInfoResponse('Full Access'),
    keyInfoReply: null, // set to override the next key info responses
    marketCalls: [], // market value calls are kept apart too
    marketPrices: {}, // { [itemId]: market_price } in the fake /v2/torn/{ids}/items answers
    marketReply: null, // set to override the next market value responses
  };
  world.gm.set('apiKey', FAKE_KEY);
  world.gm.set('watchList', [{ itemId: 1318, shopId: 113, enabled: true, minStock: 1 }]);
  world.request = async (url, headers) => {
    // Combined status call: /v2/user?selections=basic,money,...
    if (url.startsWith('https://api.torn.com/v2/user?')) {
      world.statusCalls.push({ at: world.clock.now(), url, headers });
      if (world.statusReply) return world.statusReply();
      const selections = (new URL(url).searchParams.get('selections') || '').split(',');
      const canMoney = ['Limited Access', 'Full Access'].includes(world.keyLevel);
      const canTravel = world.keyLevel !== 'Public Only';
      if ((selections.includes('money') && !canMoney) || (selections.includes('travel') && !canTravel)) {
        return { status: 200, text: JSON.stringify({ error: { code: 16, error: 'Access level of this key is not high enough' } }) };
      }
      const body = { profile: { id: 1, name: 'Tester', level: 1, gender: 'Enby', status: world.status } };
      if (selections.includes('money') && world.wallet !== null) {
        body.money = { points: 5, wallet: world.wallet, company: 0, vault: 777, cayman_bank: 0, city_bank: null, faction: null, daily_networth: 1 };
      }
      if (selections.includes('travel') && world.travel) body.travel = world.travel;
      return { status: 200, text: JSON.stringify(body) };
    }
    if (url.includes('/v2/user/basic')) {
      world.statusCalls.push({ at: world.clock.now(), url, headers });
      if (world.statusReply) return world.statusReply();
      return { status: 200, text: JSON.stringify({ profile: { id: 1, name: 'Tester', level: 1, gender: 'Enby', status: world.status } }) };
    }
    if (url.includes('/v2/user/log')) {
      world.logCalls.push({ at: world.clock.now(), url, headers });
      if (world.logReply) return world.logReply();
      return { status: 200, text: JSON.stringify({ log: world.buys, _metadata: { links: { prev: null, next: null } } }) };
    }
    if (url.includes('/v2/key/info')) {
      world.keyInfoCalls.push({ at: world.clock.now(), url, headers });
      if (world.keyInfoReply) return world.keyInfoReply();
      return { status: 200, text: JSON.stringify(world.access) };
    }
    // Market values: /v2/torn/{ids}/items (before the cityshops default).
    const items = url.match(/^https:\/\/api\.torn\.com\/v2\/torn\/([\d,]+)\/items$/);
    if (items) {
      world.marketCalls.push({ at: world.clock.now(), url, headers });
      if (world.marketReply) return world.marketReply();
      const list = items[1].split(',').map(Number).map((id) => ({
        id, name: 'Item ' + id, is_tradable: true,
        value: { vendor: null, shops: [], buy_price: 1, sell_price: 1, market_price: world.marketPrices[id] || 0 },
      }));
      return { status: 200, text: JSON.stringify({ items: list }) };
    }
    world.calls.push({ at: world.clock.now(), url, headers });
    if (world.reply) return world.reply();
    return { status: 200, text: JSON.stringify(withStock(loadFixture(), 113, 1318, world.glue)) };
  };
  return world;
}

// One Torn tab in that browser.
function openTab(world, tabId) {
  const platform = createPlatform({
    window: {},
    localStorage: world.localStorage,
    sessionStorage: new FakeStorage(),
    GM_getValue: (k, d) => (world.gm.has(k) ? world.gm.get(k) : d),
    GM_setValue: (k, v) => world.gm.set(k, v),
    GM_xmlhttpRequest: () => {
      throw new Error('platform request must not be used: the fake API is injected');
    },
    GM_notification: (o) => world.notifications.push(o),
  });
  const api = createApiClient({ request: world.request, getKey: () => platform.key.get(), log: quietLog });
  const ui = { vms: [], sounds: 0, urls: [], panels: 0 };
  ui.render = (vm) => ui.vms.push(vm);
  ui.playSound = () => ui.sounds++;
  ui.openPanel = () => ui.panels++;
  ui.openUrl = (u) => ui.urls.push(u);
  ui.last = () => ui.vms[ui.vms.length - 1];
  const app = createApp({ platform, api, storage: world.localStorage, clock: world.clock, tabId, createUi: () => ui });
  return { app, ui, platform };
}

describe('alert flow across tabs', () => {
  test('leader alerts once; every tab shows the popup; sound only in the leader', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    await a.app.start();
    await b.app.start();
    assert.equal(w.calls.length, 1);
    assert.equal(a.ui.last().popup.rows.length, 0);

    w.glue = 640;
    await w.clock.advance(30000);
    assert.equal(w.calls.length, 2);
    assert.equal(a.ui.sounds, 1);
    const pa = a.ui.last().popup;
    assert.equal(pa.rows.length, 1);
    assert.equal(pa.rows[0].stock, 640);
    assert.equal(pa.rows[0].canBuy, 100);

    b.app.refresh(); // what a storage event does in tab B
    assert.equal(b.ui.last().popup.rows.length, 1);
    assert.equal(b.ui.vms.filter((vm) => vm.alertIsNew).length, 1, 'new exactly once per alert');
    assert.equal(b.ui.last().alertIsNew, false);
    assert.equal(b.ui.sounds, 0);

    await w.clock.advance(60000); // still in stock: no new alert
    assert.equal(a.ui.sounds, 1);
    assert.equal(a.ui.last().popup.rows.length, 1);
  });

  test('dismiss in another tab closes it everywhere for the rest of the Torn day', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    w.glue = 640;
    await a.app.start();
    await b.app.start();
    assert.equal(a.ui.sounds, 1, 'already in stock when Torn opens: alerts by default');
    b.app.refresh();
    b.app.actions.dismiss(GLUE);
    assert.equal(b.ui.last().popup.rows.length, 0);
    a.app.refresh();
    assert.equal(a.ui.last().popup.rows.length, 0);
    await w.clock.advance(60000);
    assert.equal(a.ui.sounds, 1);
    w.glue = 0;
    await w.clock.advance(30000);
    w.glue = 12;
    await w.clock.advance(30000);
    assert.equal(a.ui.sounds, 1, 'sold out and back the same day: still quiet');
    assert.equal(a.ui.last().popup.rows.length, 0);
    // The clock starts at 12:00 TCT: 00:00 TCT is 12 h away, minus the 2 min used above.
    await w.clock.advance(12 * 60 * 60000 - 2 * 60000 - 1000);
    assert.equal(a.ui.sounds, 1, 'still quiet just before 00:00 TCT');
    await w.clock.advance(60000);
    assert.equal(a.ui.sounds, 2, 'alerts again after 00:00 TCT');
    assert.equal(a.ui.last().popup.rows[0].stock, 12);
  });

  test('dismiss all mutes every item in the popup for the day', async () => {
    const w = makeBrowser();
    w.glue = 5;
    const a = openTab(w, 'A');
    await a.app.start();
    a.app.actions.dismissAll();
    w.glue = 0;
    await w.clock.advance(30000);
    w.glue = 5;
    await w.clock.advance(30000);
    assert.equal(a.ui.sounds, 1);
    assert.equal(a.ui.last().popup.rows.length, 0);
  });

  test('snooze: back after 10 minutes if still in stock', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    w.glue = 640;
    await a.app.start();
    a.app.actions.snooze(GLUE);
    assert.equal(a.ui.last().popup.rows.length, 0);
    await w.clock.advance(9 * 60000);
    assert.equal(a.ui.sounds, 1);
    await w.clock.advance(60000);
    assert.equal(a.ui.sounds, 2);
    assert.equal(a.ui.last().popup.rows.length, 1);
  });

  test('status pill: OK, Snoozed while an item is snoozed (every tab), OK again after', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    w.glue = 640;
    await a.app.start();
    await b.app.start();
    assert.equal(a.ui.last().status.pill.code, 'ok');
    b.app.actions.snooze(GLUE);
    assert.equal(b.ui.last().status.pill.code, 'snoozed');
    await w.clock.advance(5000);
    assert.equal(a.ui.last().status.pill.code, 'snoozed');
    await w.clock.advance(10 * 60000);
    assert.equal(a.ui.last().status.pill.code, 'ok');
    assert.equal(b.ui.last().status.pill.code, 'ok');
  });

  test('countSnoozed: running snoozes of watched, switched-on items only', () => {
    const now = 1000;
    const records = { '1:1': { snoozeUntil: 2000 }, '1:2': { snoozeUntil: 500 }, '1:3': { snoozeUntil: 2000 }, '1:4': { snoozeUntil: 2000 } };
    const list = [
      { shopId: 1, itemId: 1, enabled: true },
      { shopId: 1, itemId: 2, enabled: true },
      { shopId: 1, itemId: 3, enabled: false },
    ];
    assert.equal(countSnoozed(records, list, now), 1);
    assert.equal(countSnoozed(null, list, now), 0);
  });

  test('dismiss all', async () => {
    const w = makeBrowser();
    w.gm.set('watchList', [
      { itemId: 1318, shopId: 113, enabled: true },
      { itemId: 2, shopId: 100, enabled: true },
    ]);
    w.glue = 5;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.last().popup.rows.length, 2);
    assert.ok(a.ui.last().popup.footer.includes('shared across all shops'));
    a.app.actions.dismissAll();
    assert.equal(a.ui.last().popup.rows.length, 0);
    assert.equal(w.localStorage.getItem(ALERT_KEY), null);
    await w.clock.advance(60000);
    assert.equal(a.ui.sounds, 1);
  });

  test('sold out removes the item from the popup', async () => {
    const w = makeBrowser();
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    w.glue = 0;
    await w.clock.advance(30000);
    assert.equal(a.ui.last().popup.rows.length, 0);
  });

  test('alertOnLoad off: items already in stock do not alert', async () => {
    const w = makeBrowser();
    w.gm.set('alertOnLoad', false);
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.sounds, 0);
  });

  test('sound off: popup without sound', async () => {
    const w = makeBrowser();
    w.gm.set('sound', false);
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.sounds, 0);
    assert.equal(a.ui.last().popup.rows.length, 1);
  });

  test('daily limit reached: no alert until the count allows it', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    const t0 = w.clock.now();
    w.buys = [shopBuy(t0 - 60000, 731, 100, 110)];
    w.glue = 640;
    await a.app.start();
    assert.equal(w.logCalls.length, 1, 'log read before the alert');
    assert.equal(a.ui.sounds, 0);
    assert.equal(a.ui.last().watch.bought, 100);
    await w.clock.advance(150000);
    assert.equal(w.logCalls.length, 1, 'limit reached: no more log reads');
    assert.equal(a.ui.sounds, 0);
    w.buys = [shopBuy(t0 - 60000, 731, 99, 110)]; // as if the log had said 99
    a.app.actions.setBought('99'); // set below 100 by hand: checking resumes
    await w.clock.advance(5000);
    assert.equal(a.ui.sounds, 1);
    assert.equal(a.ui.last().popup.rows[0].canBuy, 1);
  });

  test('manual count without the log: limit reached holds the alert', async () => {
    const w = makeBrowser();
    w.logReply = () => ({ status: 200, text: JSON.stringify({ error: { code: 16, error: 'Access level of this key is not high enough' } }) });
    const a = openTab(w, 'A');
    a.app.actions.setBought('100');
    w.glue = 640;
    await a.app.start();
    assert.equal(a.ui.sounds, 0);
    a.app.actions.adjustBought(-1);
    await w.clock.advance(30000);
    assert.equal(a.ui.sounds, 1);
    assert.equal(a.ui.last().popup.rows[0].canBuy, 1);
  });

});

describe('travel and status', () => {
  const MIN = 60000;
  const flying = (w, minutes) => ({
    description: 'Traveling to Mexico', details: null, state: 'Traveling', color: 'blue',
    until: Math.floor((w.clock.now() + minutes * MIN) / 1000), plane_image_type: 'airliner',
  });
  const OKAY = { description: 'Okay', details: null, state: 'Okay', color: 'green', until: null };
  const ABROAD = { description: 'In Mexico', details: null, state: 'Abroad', color: 'blue', until: 0 };

  test('the status is read before each check, with the key in the header only', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    await a.app.start();
    await w.clock.advance(60000);
    assert.equal(w.statusCalls.length, 3);
    assert.equal(w.calls.length, 3);
    for (const c of w.statusCalls) {
      // Full key with the wallet option on (the default): status, wallet and travel in one call.
      assert.equal(c.url, 'https://api.torn.com/v2/user?selections=basic,money,travel');
      assert.deepEqual(c.headers, { Authorization: 'ApiKey ' + FAKE_KEY });
    }
    assert.ok(!w.localStorage.dump().includes('Tester'), 'only the status is stored, not the name');
    assert.equal(a.ui.last().status.away, false);
  });

  test('flying: no shop checks or log reads until landing, then the held alert fires', async () => {
    const w = makeBrowser();
    w.status = flying(w, 20);
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.statusCalls.length, 1);
    assert.equal(w.calls.length, 0, 'no stock check while flying');
    assert.equal(w.logCalls.length, 0, 'no log read while flying');
    assert.equal(a.ui.last().status.rows[0][1], 'Not checking: Traveling to Mexico (shops need status Okay)');
    assert.equal(a.ui.last().status.away, true);
    await w.clock.advance(20 * MIN - 1000);
    assert.equal(w.statusCalls.length, 1, 'no calls at all during the flight');
    assert.equal(w.calls.length, 0);
    assert.equal(a.ui.sounds, 0);
    w.status = OKAY; // landed back in Torn
    await w.clock.advance(5000);
    assert.equal(w.statusCalls.length, 2);
    assert.equal(w.calls.length, 1);
    assert.equal(a.ui.sounds, 1);
    assert.equal(a.ui.last().status.away, false);
  });

  test('abroad (until 0): asks again every 5 minutes', async () => {
    const w = makeBrowser();
    w.status = ABROAD;
    const a = openTab(w, 'A');
    await a.app.start();
    await w.clock.advance(5 * MIN - 1000);
    assert.equal(w.statusCalls.length, 1);
    await w.clock.advance(5000);
    assert.equal(w.statusCalls.length, 2);
    await w.clock.advance(5 * MIN);
    assert.equal(w.statusCalls.length, 3);
    assert.equal(w.calls.length, 0);
  });

  test('a short until still pauses for at least 5 minutes; hospital and jail pause too', async () => {
    for (const state of ['Hospital', 'Jail', 'Federal']) {
      const w = makeBrowser();
      w.status = { description: 'In ' + state, details: null, state, color: 'red', until: Math.floor((w.clock.now() + MIN) / 1000) };
      const a = openTab(w, 'A');
      await a.app.start();
      w.status = OKAY;
      await w.clock.advance(5 * MIN - 1000);
      assert.equal(w.calls.length, 0, state);
      await w.clock.advance(5000);
      assert.equal(w.calls.length, 1, state);
    }
  });

  test('hospital or jail: status-only reads every 30 min; an early release resumes checks and alerts', async () => {
    for (const state of ['Hospital', 'Jail']) {
      const w = makeBrowser();
      w.glue = 640;
      w.status = { description: 'In ' + state, details: null, state, color: 'red', until: Math.floor((w.clock.now() + 4 * 60 * MIN) / 1000) };
      const a = openTab(w, 'A');
      await a.app.start();
      assert.equal(w.statusCalls.length, 1, state);
      await w.clock.advance(30 * MIN - 1000);
      assert.equal(w.statusCalls.length, 1, state + ': nothing before 30 min');
      await w.clock.advance(5000);
      assert.equal(w.statusCalls.length, 2, state + ': status recheck at 30 min');
      assert.equal(w.calls.length, 0, state + ': still inside, no shop check');
      assert.equal(w.logCalls.length, 0, state + ': still inside, no log read');
      assert.equal(a.ui.sounds, 0, state);
      assert.equal(a.ui.last().status.away, true, state);
      w.status = OKAY; // released early, at about 45 min
      await w.clock.advance(15 * MIN);
      assert.equal(w.calls.length, 0, state + ': the release is noticed at the next recheck, not before');
      await w.clock.advance(15 * MIN);
      assert.equal(w.statusCalls.length, 3, state);
      assert.equal(w.calls.length, 1, state + ': checks resume at the 60-min recheck');
      assert.equal(a.ui.sounds, 1, state + ': the held alert fires');
      assert.equal(a.ui.last().status.away, false, state);
    }
  });

  test('Federal jail: no 30-minute recheck', async () => {
    const w = makeBrowser();
    w.status = { description: 'In federal jail', details: null, state: 'Federal', color: 'red', until: Math.floor((w.clock.now() + 4 * 60 * MIN) / 1000) };
    const a = openTab(w, 'A');
    await a.app.start();
    await w.clock.advance(2 * 60 * MIN);
    assert.equal(w.statusCalls.length, 1);
    assert.equal(w.calls.length, 0);
  });

  test('taking off closes the open alert; it comes back after landing if still in stock', async () => {
    const w = makeBrowser();
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.sounds, 1);
    assert.equal(a.ui.last().popup.rows.length, 1);
    w.status = flying(w, 10);
    await w.clock.advance(30000);
    assert.equal(a.ui.last().popup.rows.length, 0, 'popup closed while flying');
    assert.equal(w.localStorage.getItem(ALERT_KEY), null);
    w.status = OKAY;
    await w.clock.advance(10 * MIN);
    assert.equal(a.ui.sounds, 2);
    assert.equal(a.ui.last().popup.rows.length, 1);
  });

  test('a dismissed item stays dismissed after the trip', async () => {
    const w = makeBrowser();
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    a.app.actions.dismiss(GLUE);
    w.status = flying(w, 10);
    await w.clock.advance(30000);
    w.status = OKAY;
    await w.clock.advance(10 * MIN);
    assert.equal(a.ui.sounds, 1);
  });

  test('the pause holds in every tab, also when another tab takes over', async () => {
    const w = makeBrowser();
    w.status = flying(w, 20);
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    await a.app.start();
    await b.app.start();
    a.app.stop(); // the leader closes: B takes over at its next tick
    await w.clock.advance(10 * MIN);
    assert.equal(w.statusCalls.length, 1);
    assert.equal(w.calls.length, 0);
    assert.equal(b.ui.last().status.away, true);
    assert.equal(b.ui.last().status.rows.find((r) => r[0] === 'This tab checks')[1], 'yes');
  });

  test('"I\'m back: check now" (Resume) asks again at once', async () => {
    const w = makeBrowser();
    w.status = flying(w, 60);
    const a = openTab(w, 'A');
    await a.app.start();
    w.status = OKAY;
    a.app.actions.resume();
    assert.equal(a.ui.last().status.away, false);
    await w.clock.advance(5000);
    assert.equal(w.statusCalls.length, 2);
    assert.equal(w.calls.length, 1);
  });

  test('a failed status read never holds checking back', async () => {
    const w = makeBrowser();
    w.statusReply = () => {
      throw new Error('offline');
    };
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.statusCalls.length, 1);
    assert.equal(w.calls.length, 1);
    assert.equal(a.ui.sounds, 1);
    // Unexpected shape: what /v2/user/travel returns (the 1.2 first build called it by mistake).
    w.statusReply = () => ({ status: 200, text: JSON.stringify({ travel: { destination: 'Mexico', method: 'standard', departed_at: 1, arrival_at: 2, time_left: 900 } }) });
    await w.clock.advance(30000);
    // The combined call had no status: one retry with /v2/user/basic (same odd answer here).
    assert.equal(w.statusCalls.length, 3);
    assert.equal(w.statusCalls[2].url, 'https://api.torn.com/v2/user/basic');
    assert.equal(w.calls.length, 2);
    assert.equal(a.ui.last().status.rows.find((r) => r[0] === 'Travel check')[1],
      'Failing (2 in a row): Response has no profile status. Checking carries on as if your status were Okay.');
    w.statusReply = null;
    await w.clock.advance(30000);
    assert.ok(!a.ui.last().status.rows.some((r) => r[0] === 'Travel check'), 'gone after a good read');
  });

  test('code 16 on the status: travel check off, stock checks go on, Resume tries again', async () => {
    const w = makeBrowser();
    w.statusReply = () => ({ status: 200, text: JSON.stringify({ error: { code: 16, error: 'Access level of this key is not high enough' } }) });
    const a = openTab(w, 'A');
    await a.app.start();
    await w.clock.advance(10 * MIN);
    // The combined call (status and wallet) got code 16, then the retry with /v2/user/basic too.
    assert.equal(w.statusCalls.length, 2, 'no more status calls');
    assert.equal(w.statusCalls[1].url, 'https://api.torn.com/v2/user/basic');
    assert.equal(w.calls.length, 21);
    assert.match(a.ui.last().status.rows.find((r) => r[0] === 'Travel check')[1], /^Off: your key.s access level is too low/);
    w.statusReply = null;
    a.app.actions.resume();
    await w.clock.advance(30000);
    assert.equal(w.statusCalls.length, 3);
    assert.equal(w.statusCalls[2].url, 'https://api.torn.com/v2/user?selections=basic,money,travel', 'Resume tries the extras again');
    assert.ok(!a.ui.last().status.rows.some((r) => r[0] === 'Travel check'));
  });
});

describe('system notification', () => {
  test('only when switched on, once, from the leader; click opens the shop', async () => {
    const w = makeBrowser();
    w.gm.set('notify', true);
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    await a.app.start();
    await b.app.start();
    w.glue = 640;
    await w.clock.advance(30000);
    assert.equal(w.notifications.length, 1);
    assert.equal(w.notifications[0].title, 'Torn shop: back in stock');
    assert.equal(w.notifications[0].text, 'Glue: 640 at Print Store');
    w.notifications[0].onclick();
    assert.deepEqual(a.ui.urls, ['https://www.torn.com/shops.php?step=printstore']);
  });

  test('off by default', async () => {
    const w = makeBrowser();
    w.glue = 640;
    await openTab(w, 'A').app.start();
    assert.equal(w.notifications.length, 0);
  });
});

describe('fresh start', () => {
  test('Torn was closed: old alert states are forgotten', () => {
    const w = makeBrowser();
    w.localStorage.setItem(RECORDS_KEY, JSON.stringify({ [GLUE]: { state: 'in', notified: true, snoozeUntil: 0 } }));
    w.localStorage.setItem(ALERT_KEY, JSON.stringify({ id: 'old', keys: [GLUE] }));
    w.localStorage.setItem(LOCK_KEY, JSON.stringify({ tabId: 'gone', time: w.clock.now() - 60000 }));
    openTab(w, 'A');
    assert.equal(w.localStorage.getItem(RECORDS_KEY), null);
    assert.equal(w.localStorage.getItem(ALERT_KEY), null);
  });

  test('Torn was closed: items dismissed today stay muted, older mutes go', async () => {
    const w = makeBrowser();
    w.localStorage.setItem(RECORDS_KEY, JSON.stringify({
      [GLUE]: { state: 'in', notified: true, snoozeUntil: 0, mutedDay: '2026-11-27' },
      '100:2': { state: 'in', notified: true, snoozeUntil: 0, mutedDay: '2026-11-26' },
    }));
    w.localStorage.setItem(LOCK_KEY, JSON.stringify({ tabId: 'gone', time: w.clock.now() - 60000 }));
    w.glue = 640;
    const a = openTab(w, 'A');
    assert.deepEqual(JSON.parse(w.localStorage.getItem(RECORDS_KEY)), { [GLUE]: { mutedDay: '2026-11-27' } });
    await a.app.start();
    assert.equal(a.ui.sounds, 0, 'Glue is in stock but was dismissed today');
    assert.equal(a.ui.last().popup.rows.length, 0);
  });

  test('Torn was closed: a snooze that has not run out is kept', async () => {
    const w = makeBrowser();
    w.glue = 640;
    const until = w.clock.now() + 5 * 60000;
    w.localStorage.setItem(RECORDS_KEY, JSON.stringify({ [GLUE]: { state: 'in', notified: false, snoozeUntil: until } }));
    w.localStorage.setItem(SEEN_KEY, String(w.clock.now() - 60000));
    const a = openTab(w, 'A');
    assert.deepEqual(JSON.parse(w.localStorage.getItem(RECORDS_KEY)), { [GLUE]: { snoozeUntil: until } });
    await a.app.start();
    assert.equal(a.ui.sounds, 0, 'still snoozed');
    await w.clock.advance(5 * 60000);
    assert.equal(a.ui.sounds, 1, 'snooze ran out, still in stock');
  });

  test('snooze survives moving to another Torn page (one tab)', async () => {
    const w = makeBrowser();
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.sounds, 1);
    a.app.actions.snooze(GLUE);
    await w.clock.advance(20000);
    a.app.stop(); // pagehide: the lock is released
    assert.equal(w.localStorage.getItem(LOCK_KEY), null);
    await w.clock.advance(2000);
    const a2 = openTab(w, 'A2'); // the next page loads
    await a2.app.start();
    await w.clock.advance(8 * 60000);
    assert.equal(a2.ui.sounds, 0, 'no alert while snoozed');
    assert.equal(a2.ui.last().popup.rows.length, 0);
    await w.clock.advance(2 * 60000);
    assert.equal(a2.ui.sounds, 1, 'back after 10 minutes if still in stock');
    assert.equal(a2.ui.last().popup.rows.length, 1);
  });

  test('snooze in one tab survives the leader tab moving to another page', async () => {
    const w = makeBrowser();
    w.glue = 640;
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    await a.app.start();
    await b.app.start();
    b.app.actions.snooze(GLUE);
    await w.clock.advance(10000);
    a.app.stop();
    const a2 = openTab(w, 'A2');
    await a2.app.start();
    await w.clock.advance(5 * 60000);
    assert.equal(a2.ui.sounds + b.ui.sounds, 0);
    assert.equal(b.ui.last().popup.rows.length, 0);
  });

  test('moving to another Torn page: an alert already shown stays, with no new sound', async () => {
    const w = makeBrowser();
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.sounds, 1);
    a.app.stop();
    const a2 = openTab(w, 'A2');
    await a2.app.start();
    await w.clock.advance(5 * 60000);
    assert.equal(a2.ui.sounds, 0);
    assert.equal(a2.ui.last().popup.rows.length, 1, 'the open alert is still shown');
  });

  test('the seen time is written while running and when leaving a page', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(Number(w.localStorage.getItem(SEEN_KEY)), w.clock.now());
    await w.clock.advance(30000);
    assert.ok(w.clock.now() - Number(w.localStorage.getItem(SEEN_KEY)) < 15000);
    await w.clock.advance(3000);
    a.app.stop();
    assert.equal(Number(w.localStorage.getItem(SEEN_KEY)), w.clock.now());
  });

  test('another Torn tab is open: states are kept', () => {
    const w = makeBrowser();
    const rec = JSON.stringify({ [GLUE]: { state: 'in', notified: true, snoozeUntil: 0 } });
    w.localStorage.setItem(RECORDS_KEY, rec);
    w.localStorage.setItem(LOCK_KEY, JSON.stringify({ tabId: 'other', time: w.clock.now() - 5000 }));
    openTab(w, 'A');
    assert.equal(w.localStorage.getItem(RECORDS_KEY), rec);
  });
});

describe('panel actions', () => {
  test('watch list: add, min stock, switch off, remove', () => {
    const w = makeBrowser();
    const { app, ui } = openTab(w, 'A');
    app.actions.toggleWatch('100:2', true);
    app.actions.setMinStock('100:2', '50');
    assert.deepEqual(w.gm.get('watchList')[1], { itemId: 2, shopId: 100, enabled: true, minStock: 50 });
    app.actions.toggleWatch(GLUE, false);
    assert.equal(w.gm.get('watchList')[0].enabled, false);
    app.actions.removeWatch(GLUE);
    assert.equal(w.gm.get('watchList').length, 1);
    assert.equal(ui.last().watch.watchList.length, 1);
  });

  test('all items off stops checking', async () => {
    const w = makeBrowser();
    const { app } = openTab(w, 'A');
    app.actions.toggleWatch(GLUE, false);
    await app.start();
    await w.clock.advance(120000);
    assert.equal(w.calls.length, 0);
  });

  test('bought today: + / - / set, clamped to 0-100, stored with the day', () => {
    const w = makeBrowser();
    const { app, ui } = openTab(w, 'A');
    app.actions.adjustBought(-1);
    assert.equal(ui.last().today.bought, 0);
    app.actions.adjustBought(1);
    app.actions.adjustBought(1);
    assert.equal(ui.last().today.bought, 2);
    assert.equal(app.actions.setBought('abc'), false);
    assert.equal(app.actions.setBought('61'), true);
    assert.deepEqual(w.gm.get('bought'), { day: '2026-11-27', bought: 61 });
    app.actions.adjustBought(100);
    assert.equal(ui.last().today.bought, 100);
  });

  test('bought count resets at 00:00 TCT', async () => {
    const w = makeBrowser();
    w.clock = new FakeClock(Date.UTC(2026, 10, 27, 23, 59, 50));
    const { app, ui } = openTab(w, 'A');
    app.actions.setBought('40');
    assert.equal(ui.last().today.bought, 40);
    await w.clock.advance(10000);
    app.refresh();
    assert.equal(ui.last().today.bought, 0);
  });

  test('options are validated', () => {
    const w = makeBrowser();
    const { app } = openTab(w, 'A');
    app.actions.setOption('intervalSec', '10');
    assert.equal(w.gm.get('intervalSec'), 30);
    app.actions.setOption('intervalSec', '9000');
    assert.equal(w.gm.get('intervalSec'), 300);
    app.actions.setOption('paused', true);
    app.actions.setOption('notify', 1);
    app.actions.setOption('unknown', true);
    assert.equal(w.gm.has('unknown'), false);
    const s = readSettings(createPlatform({ window: {}, GM_getValue: (k, d) => (w.gm.has(k) ? w.gm.get(k) : d), GM_setValue() {}, GM_xmlhttpRequest() {} }).settings);
    assert.equal(s.paused, true);
    assert.equal(s.notify, true);
  });

  test('broken stored settings fall back to defaults', () => {
    const w = makeBrowser();
    w.gm.set('watchList', 'nonsense');
    w.gm.set('intervalSec', 'x');
    const { ui } = openTab(w, 'A');
    ui.render = () => {};
    const s = readSettings({ get: (k, d) => (w.gm.has(k) ? w.gm.get(k) : d) });
    assert.deepEqual(s.watchList, []);
    assert.equal(s.intervalSec, 30);
  });

  test('a new item from the API is stored as an extra and shows in the picker', async () => {
    const w = makeBrowser();
    w.reply = () => {
      const d = loadFixture();
      d.cityshops.find((s) => s.id === 106).items.push({ id: 9001, name: 'New Gadget', price: 5, stock: { current: 1, default: 1 } });
      return { status: 200, text: JSON.stringify(d) };
    };
    const { app, ui } = openTab(w, 'A');
    await app.start();
    assert.equal(w.gm.get('extras').length, 1);
    assert.ok(ui.last().watch.items.some((i) => i.itemId === 9001));
  });
});

describe('API key', () => {
  const rejected = () => ({ status: 200, text: JSON.stringify({ error: { code: 2, error: 'Incorrect key' } }) });

  test('bad format: not saved, no call', async () => {
    const w = makeBrowser();
    const { app, ui } = openTab(w, 'A');
    const r = await app.actions.saveKey('abc');
    assert.equal(r.reason, 'format');
    assert.equal(w.calls.length, 0);
    assert.equal(w.gm.get('apiKey'), FAKE_KEY);
    assert.equal(ui.last().key.messageOk, false);
  });

  test('rejected key: not saved, one call only; cooldown blocks a quick retry', async () => {
    const w = makeBrowser();
    w.keyInfoReply = rejected;
    const { app, ui } = openTab(w, 'A');
    assert.equal((await app.actions.saveKey(FAKE_KEY_2)).reason, 'rejected');
    assert.equal(w.keyInfoCalls.length, 1);
    assert.equal(w.calls.length, 0);
    assert.equal(w.gm.get('apiKey'), FAKE_KEY);
    assert.equal(ui.last().key.message, 'Torn rejected this key. It was not saved.');
    assert.equal((await app.actions.saveKey(FAKE_KEY_2)).reason, 'cooldown');
    assert.equal(w.keyInfoCalls.length, 1);
  });

  test('good key: saved, stop cleared, checking resumes', async () => {
    const w = makeBrowser();
    w.reply = rejected;
    const { app, ui } = openTab(w, 'A');
    await app.start();
    assert.equal(ui.last().status.keyProblem, true);
    w.reply = null;
    const r = await app.actions.saveKey(' ' + FAKE_KEY_2 + ' ');
    assert.equal(r.ok, true);
    assert.equal(w.gm.get('apiKey'), FAKE_KEY_2);
    assert.equal(ui.last().key.masked, 'Othe…');
    await w.clock.advance(5000);
    assert.equal(w.calls.length, 2);
    assert.equal(w.calls[1].headers.Authorization, 'ApiKey ' + FAKE_KEY_2);
    assert.equal(w.keyInfoCalls.length, 2, 'the first tick and the key test: Save makes exactly one call');
    assert.equal(ui.last().status.stopped, false);
  });

  test('remove key: checking stops with "no API key"', async () => {
    const w = makeBrowser();
    const { app, ui } = openTab(w, 'A');
    app.actions.removeKey();
    assert.equal(w.gm.get('apiKey'), '');
    assert.equal(ui.last().key.masked, '');
    await app.start();
    assert.equal(w.calls.length, 0);
    assert.equal(ui.last().status.rows[0][1], 'Not checking: no API key');
  });

  test('the key never reaches localStorage or the view', async () => {
    const w = makeBrowser();
    w.gm.set('notify', true);
    w.glue = 640;
    const { app, ui } = openTab(w, 'A');
    await app.start();
    await app.actions.saveKey(FAKE_KEY_2);
    await w.clock.advance(60000);
    assert.ok(!w.localStorage.dump().includes(FAKE_KEY));
    assert.ok(!w.localStorage.dump().includes(FAKE_KEY_2));
    const views = JSON.stringify(ui.vms);
    assert.ok(!views.includes(FAKE_KEY));
    assert.ok(!views.includes(FAKE_KEY_2));
    assert.ok(!JSON.stringify(w.notifications).includes(FAKE_KEY));
  });
});

describe('purchase tracking', () => {
  const LEVEL_TOO_LOW = () => ({ status: 200, text: JSON.stringify({ error: { code: 16, error: 'Access level of this key is not high enough' } }) });

  test('the leader reads the log at start, then every 2 min; Today shows the count and the buys', async () => {
    const w = makeBrowser();
    const t0 = w.clock.now();
    w.buys = [
      shopBuy(t0 - 60000, 731, 40, 110),
      shopBuy(t0 - 120000, 1318, 20, 113),
      shopBuy(t0 - 86400000, 1318, 100, 113), // yesterday
    ];
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    await a.app.start();
    await b.app.start();
    assert.equal(w.logCalls.length, 1, 'only the leader reads the log');
    assert.equal(w.logCalls[0].url, 'https://api.torn.com/v2/user/log?log=4200&from=' + Date.UTC(2026, 10, 27) / 1000 + '&limit=100');
    assert.deepEqual(w.logCalls[0].headers, { Authorization: 'ApiKey ' + FAKE_KEY });
    b.app.refresh();
    const today = b.ui.last().today;
    assert.equal(today.bought, 60);
    assert.equal(today.source, 'log');
    assert.deepEqual(today.buys, [
      { shopName: 'Pharmacy', itemName: 'Empty Blood Bag', quantity: 40 },
      { shopName: 'Print Store', itemName: 'Glue', quantity: 20 },
    ]);
    // 5 since plan 05: the first check also makes the hourly market value read.
    assert.equal(a.ui.last().status.rows.find((r) => r[0] === 'API calls, last 60 s')[1], '5',
      'status, stock and log calls are counted, plus the daily key info and hourly market reads');

    await w.clock.advance(119000);
    assert.equal(w.logCalls.length, 1);
    await w.clock.advance(1000);
    assert.equal(w.logCalls.length, 2);
    await w.clock.advance(120000);
    assert.equal(w.logCalls.length, 3);
  });

  test('right before an alert, an older read is repeated so the amounts are right', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.logCalls.length, 1);
    await w.clock.advance(30000); // a check with nothing in stock: no extra read
    assert.equal(w.logCalls.length, 1);
    w.buys = [shopBuy(w.clock.now(), 1318, 30, 113)]; // bought on another device
    w.glue = 640;
    await w.clock.advance(30000); // the read is now 60 s old
    assert.equal(w.logCalls.length, 2, 'read again before the alert');
    assert.equal(a.ui.sounds, 1);
    assert.equal(a.ui.last().popup.rows[0].canBuy, 70);
  });

  test('a fresh read is not repeated before an alert', async () => {
    const w = makeBrowser();
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.sounds, 1);
    assert.equal(w.logCalls.length, 1, 'one read: before the first alert, none after it');
  });

  test('a manual change is replaced at the next read', async () => {
    const w = makeBrowser();
    w.buys = [shopBuy(w.clock.now() - 1000, 1318, 20, 113)];
    const a = openTab(w, 'A');
    await a.app.start();
    a.app.actions.adjustBought(5);
    assert.equal(a.ui.last().today.bought, 25);
    await w.clock.advance(120000);
    assert.equal(a.ui.last().today.bought, 20);
  });

  test('code 16: counting switches to manual, stock checks go on, "Try the log again" retries', async () => {
    const w = makeBrowser();
    w.logReply = LEVEL_TOO_LOW;
    const a = openTab(w, 'A');
    await a.app.start();
    const today = a.ui.last().today;
    assert.equal(today.source, 'manual');
    assert.match(today.sourceText, /^Counted by hand: your key.s access level is too low for the activity log\. A Full Access key is required\.$/);
    assert.deepEqual(today.buys, [], 'no list of buys while counting by hand');
    a.app.actions.setBought('7');
    await w.clock.advance(600000);
    assert.equal(w.logCalls.length, 1, 'no more log calls');
    assert.equal(w.calls.length, 21, 'stock checks carry on');
    assert.equal(a.ui.last().today.bought, 7);
    assert.equal(a.ui.last().status.stopped, false);

    w.logReply = null;
    a.app.actions.retryLog();
    await w.clock.advance(5000);
    assert.equal(w.logCalls.length, 2);
    assert.equal(a.ui.last().today.source, 'log');
    assert.equal(a.ui.last().today.bought, 0);
  });

  test('saving a new key retries the log too', async () => {
    const w = makeBrowser();
    w.logReply = LEVEL_TOO_LOW;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.last().today.source, 'manual');
    w.logReply = null;
    await a.app.actions.saveKey(FAKE_KEY_2);
    await w.clock.advance(5000);
    assert.equal(w.logCalls.length, 2);
    assert.equal(w.logCalls[1].headers.Authorization, 'ApiKey ' + FAKE_KEY_2);
    assert.equal(a.ui.last().today.source, 'log');
  });

  test('a failed read keeps the last count and says so', async () => {
    const w = makeBrowser();
    w.buys = [shopBuy(w.clock.now() - 1000, 1318, 20, 113)];
    const a = openTab(w, 'A');
    await a.app.start();
    w.logReply = () => {
      throw Object.assign(new Error('Timed out'), { kind: 'timeout' });
    };
    await w.clock.advance(120000);
    const today = a.ui.last().today;
    assert.equal(today.bought, 20);
    assert.equal(today.source, 'log');
    assert.match(today.lastError, /^Last log read failed: Timed out/);
  });

  test('no log reads while paused or stopped', async () => {
    const w = makeBrowser();
    w.gm.set('paused', true);
    const a = openTab(w, 'A');
    await a.app.start();
    await w.clock.advance(300000);
    assert.equal(w.logCalls.length, 0);
    assert.equal(a.ui.last().today.source, 'pending');

    const w2 = makeBrowser();
    w2.reply = () => ({ status: 200, text: JSON.stringify({ error: { code: 2, error: 'Incorrect key' } }) });
    const b = openTab(w2, 'A');
    await b.app.start();
    await w2.clock.advance(300000);
    assert.equal(w2.logCalls.length, 0, 'a rejected key stops the log too');
  });

  test('100 bought from the log: checks and log reads pause until 00:00 TCT', async () => {
    const w = makeBrowser();
    w.clock.t = Date.UTC(2026, 10, 27, 22, 0, 0);
    w.buys = [shopBuy(w.clock.now() - 1000, 1318, 100, 113)];
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    await a.app.start();
    await b.app.start();
    const checks = w.calls.length;
    const reads = w.logCalls.length;
    await w.clock.advance(5000);
    assert.equal(a.ui.last().today.bought, 100);
    await w.clock.advance(60 * 60 * 1000);
    assert.equal(w.calls.length, checks, 'no stock checks');
    assert.equal(w.logCalls.length, reads, 'no log reads');
    for (const tab of [a, b]) {
      const st = tab.ui.last().status;
      assert.equal(st.limitReached, true);
      assert.equal(st.rows[0][1], 'Paused: daily limit reached (100 of 100 bought). Resumes at 00:00 TCT');
      assert.equal(st.rows[2][1], 'after 00:00 TCT (in 59 min)');
    }

    await w.clock.advance(60 * 60 * 1000); // 00:00:05 on the 28th
    assert.ok(w.calls.length > checks, 'checks start again after the reset');
    assert.ok(w.logCalls.length > reads, 'log reads too');
    assert.equal(a.ui.last().status.limitReached, false);
    assert.equal(a.ui.last().today.bought, 0);
  });

  test('100 set by hand pauses at once; setting it below 100 resumes', async () => {
    const w = makeBrowser();
    w.logReply = LEVEL_TOO_LOW; // counting by hand
    const a = openTab(w, 'A');
    await a.app.start();
    a.app.actions.setBought('100');
    await Promise.resolve();
    assert.equal(a.ui.last().status.limitReached, true, 'status shows the pause without waiting for the next tick');
    const checks = w.calls.length;
    await w.clock.advance(300000);
    assert.equal(w.calls.length, checks);

    a.app.actions.adjustBought(-1); // starts a check at once (not awaited)
    await new Promise((r) => setImmediate(r)); // let that check finish
    assert.equal(a.ui.last().status.limitReached, false);
    assert.ok(w.calls.length > checks, 'checking resumed');
  });

  test('the count resets at 00:00 TCT and the new day starts from the log', async () => {
    const w = makeBrowser();
    w.clock.t = Date.UTC(2026, 10, 27, 23, 58, 0);
    w.buys = [shopBuy(w.clock.now() - 1000, 1318, 50, 113)];
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.last().today.bought, 50);
    await w.clock.advance(150000); // 00:00:30 on the 28th, one read after midnight
    const today = a.ui.last().today;
    assert.equal(today.bought, 0);
    assert.deepEqual(today.buys, []);
    assert.ok(w.logCalls[w.logCalls.length - 1].url.includes('from=' + Date.UTC(2026, 10, 28) / 1000));
  });
});

describe('key access level', () => {
  const MIN = 60000;
  const DAY = 24 * 60 * MIN;
  const PUBLIC_REASON = 'Counted by hand: your key is Public Only; the activity log needs a Full Access key.';
  const failed = (code) => () => ({ status: 200, text: JSON.stringify({ error: { code, error: 'Simulated ' + code } }) });

  test('read once at the first leader tick, then once a day, with the key in the header only', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    await a.app.start();
    await b.app.start();
    assert.equal(w.keyInfoCalls.length, 1, 'only the leader reads it');
    assert.equal(w.keyInfoCalls[0].url, 'https://api.torn.com/v2/key/info');
    assert.deepEqual(w.keyInfoCalls[0].headers, { Authorization: 'ApiKey ' + FAKE_KEY });
    await w.clock.advance(10 * MIN);
    assert.equal(w.keyInfoCalls.length, 1);
    await w.clock.advance(DAY - 10 * MIN);
    assert.equal(w.keyInfoCalls.length, 2);
    b.app.refresh();
    assert.equal(b.ui.last().key.access, 'Full Access: stock alerts, travel pause and purchase counting');
    assert.equal(b.ui.last().key.accessWarn, false);
    assert.equal(b.ui.last().key.accessError, null);
    assert.ok(!w.localStorage.dump().includes(FAKE_KEY));
    assert.ok(!JSON.stringify([...w.gm.entries()].filter(([k]) => k !== 'apiKey')).includes(FAKE_KEY));
    assert.ok(!JSON.stringify(w.gm.get('keyInfo')).includes('1234567'), 'the player ID is not stored');
  });

  test('before the first read: "not checked yet"', () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    a.app.refresh();
    assert.equal(a.ui.last().key.access, 'not checked yet');
    assert.equal(a.ui.last().key.accessWarn, false);
    a.app.actions.removeKey();
    assert.equal(a.ui.last().key.access, null, 'no key, no Access line');
  });

  test('Public key: no log call at all, counted by hand with the reason, alerts still fire', async () => {
    const w = makeBrowser();
    w.access = keyInfoResponse('Public Only');
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.sounds, 1);
    // 4 since plan 05: status, stock, key info and the first market value read (Public keys can read it).
    assert.equal(a.ui.last().status.rows.find((r) => r[0] === 'API calls, last 60 s')[1], '4', 'a skipped log read is not counted');
    await w.clock.advance(10 * MIN);
    a.app.actions.retryLog();
    await w.clock.advance(5000);
    a.app.actions.resume();
    await w.clock.advance(5 * MIN);
    assert.equal(w.logCalls.length, 0);
    const vm = a.ui.last();
    assert.equal(vm.today.source, 'manual');
    assert.equal(vm.today.sourceText, PUBLIC_REASON);
    assert.equal(vm.today.lastError, null);
    assert.equal(vm.key.access, 'Public Only: stock alerts and travel pause. Purchase counting needs a Full Access key');
    assert.equal(vm.key.accessWarn, true);
    assert.deepEqual(a.app.capabilities(), { known: true, log: false, status: true, money: false, travel: false, items: true, timestamp: true });
  });

  test('saving a Full key reads the log again; saving makes one key info call and no extra one', async () => {
    const w = makeBrowser();
    w.access = keyInfoResponse('Public Only');
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(a.ui.last().today.source, 'manual');
    w.access = keyInfoResponse('Full Access');
    await a.app.actions.saveKey(FAKE_KEY_2);
    assert.equal(w.keyInfoCalls.length, 2);
    await w.clock.advance(5000);
    assert.equal(w.logCalls.length, 1);
    assert.equal(w.logCalls[0].headers.Authorization, 'ApiKey ' + FAKE_KEY_2);
    assert.equal(a.ui.last().today.source, 'log');
    await w.clock.advance(MIN);
    assert.equal(w.keyInfoCalls.length, 2);
  });

  test('saving a Public key over a Full one stops the log reads', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.logCalls.length, 1);
    w.access = keyInfoResponse('Public Only');
    await a.app.actions.saveKey(FAKE_KEY_2);
    await w.clock.advance(10 * MIN);
    assert.equal(w.logCalls.length, 1);
    assert.equal(a.ui.last().today.sourceText, PUBLIC_REASON);
  });

  test('the key level raised on Torn: the daily read sees it and the log is read', async () => {
    const w = makeBrowser();
    w.access = keyInfoResponse('Public Only');
    const a = openTab(w, 'A');
    await a.app.start();
    w.access = keyInfoResponse('Full Access');
    await w.clock.advance(DAY - MIN);
    assert.equal(w.logCalls.length, 0);
    await w.clock.advance(2 * MIN);
    assert.ok(w.logCalls.length >= 1);
    assert.equal(a.ui.last().today.source, 'log');
  });

  test('a key changed outside the panel (Torn PDA): read at once, then the log is tried', async () => {
    const w = makeBrowser();
    w.access = keyInfoResponse('Public Only');
    const a = openTab(w, 'A');
    await a.app.start();
    w.access = keyInfoResponse('Full Access');
    w.gm.set('apiKey', FAKE_KEY_2);
    await w.clock.advance(5000);
    assert.equal(w.keyInfoCalls.length, 2);
    assert.equal(w.logCalls.length, 1);
    assert.equal(a.ui.last().today.source, 'log');
  });

  test('a failed read never stops stock checks, is retried after 5 min and is shown', async () => {
    const w = makeBrowser();
    w.keyInfoReply = () => {
      throw new Error('offline');
    };
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.calls.length, 1);
    assert.equal(a.ui.sounds, 1);
    assert.equal(w.logCalls.length, 1, 'unknown: the log is tried');
    assert.equal(a.ui.last().key.access, 'not checked yet');
    assert.equal(a.ui.last().key.accessError, 'offline');
    await w.clock.advance(5 * MIN - 5000);
    assert.equal(w.keyInfoCalls.length, 1);
    assert.equal(w.calls.length, 10);
    w.keyInfoReply = null;
    await w.clock.advance(5000);
    assert.equal(w.keyInfoCalls.length, 2);
    assert.equal(a.ui.last().key.accessError, null);
  });

  test('a refused key at the daily read is not asked again before the stock check stops', async () => {
    const w = makeBrowser();
    w.gm.set('intervalSec', 300);
    const a = openTab(w, 'A');
    await a.app.start();
    await w.clock.advance(DAY - MIN);
    w.keyInfoReply = failed(2);
    w.reply = failed(2);
    await w.clock.advance(20 * MIN);
    assert.equal(w.keyInfoCalls.length, 2);
    assert.equal(a.ui.last().status.stopped, true);
  });

  test('none while paused, stopped or away', async () => {
    const w = makeBrowser();
    w.gm.set('paused', true);
    const a = openTab(w, 'A');
    await a.app.start();
    await w.clock.advance(10 * MIN);
    assert.equal(w.keyInfoCalls.length, 0);

    const w2 = makeBrowser();
    w2.reply = failed(2);
    const b = openTab(w2, 'A');
    await b.app.start();
    await w2.clock.advance(2 * DAY);
    assert.equal(w2.keyInfoCalls.length, 1, 'only the first tick, before the key was refused');

    const w3 = makeBrowser();
    const c = openTab(w3, 'A');
    await c.app.start();
    w3.status = { description: 'In Mexico', details: null, state: 'Abroad', color: 'blue', until: 0 };
    await w3.clock.advance(MIN);
    await w3.clock.advance(2 * DAY);
    assert.equal(w3.keyInfoCalls.length, 1);
  });
});

describe('waking up after the page was paused', () => {
  test('a stale leader (killed by the phone) is taken over and the check runs at once', async () => {
    const w = makeBrowser();
    const b = openTab(w, 'B');
    await b.app.start();
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.calls.length, 1);
    assert.equal(JSON.parse(w.localStorage.getItem(LOCK_KEY)).tabId, 'B');

    w.clock.t += 60000; // phone paused everything: no timers ran, B never released the lock
    assert.equal(await a.app.wake(), 'checked');
    assert.equal(w.calls.length, 2);
    assert.equal(JSON.parse(w.localStorage.getItem(LOCK_KEY)).tabId, 'A');
  });

  test('waking right after a check adds no call', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(await a.app.wake(), 'waiting');
    assert.equal(w.calls.length, 1);
  });

  test('waking a stopped page does nothing', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    await a.app.start();
    a.app.stop();
    w.clock.t += 60000;
    assert.equal(await a.app.wake(), null);
    assert.equal(w.calls.length, 1);
  });
});

test('the Status section says where the script runs', async () => {
  const w = makeBrowser();
  const a = openTab(w, 'A');
  await a.app.start();
  assert.deepEqual(a.ui.last().status.rows.at(-1), ['Running in', 'Userscript manager (Tampermonkey or Violentmonkey)']);
});

describe('excluded pages', () => {
  test('the attack page is excluded, whatever the parameter order', () => {
    assert.equal(isExcludedPage({ pathname: '/page.php', search: '?sid=attack&user2ID=123456' }), true);
    assert.equal(isExcludedPage({ pathname: '/page.php', search: '?user2ID=123456&sid=attack' }), true);
  });
  test('other pages are not', () => {
    assert.equal(isExcludedPage({ pathname: '/page.php', search: '?sid=travel' }), false);
    assert.equal(isExcludedPage({ pathname: '/page.php', search: '?sid=attackLog&ID=1' }), false);
    assert.equal(isExcludedPage({ pathname: '/profiles.php', search: '?XID=1&sid=attack' }), false);
    assert.equal(isExcludedPage({ pathname: '/index.php', search: '' }), false);
    assert.equal(isExcludedPage(undefined), false);
  });
  test('boot does nothing on the attack page', () => {
    const touched = [];
    const win = new Proxy({ location: { pathname: '/page.php', search: '?sid=attack&user2ID=1' } }, {
      get(t, k) {
        if (k in t) return t[k];
        touched.push(String(k));
        return undefined;
      },
    });
    assert.equal(boot(win, {}), null);
    assert.deepEqual(touched, [], 'nothing else on the page is used');
  });
});

describe('wallet in the alert', () => {
  const MIN = 60000;
  const callsRow = (tab) => tab.ui.last().status.rows.find((r) => r[0] === 'API calls, last 60 s')[1];

  test('Full key, option on: one combined status call; the popup caps by the wallet', async () => {
    const w = makeBrowser();
    w.wallet = 1000;
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.statusCalls.length, 1);
    assert.equal(w.statusCalls[0].url, 'https://api.torn.com/v2/user?selections=basic,money,travel');
    assert.equal(a.ui.sounds, 1);
    const popup = a.ui.last().popup;
    assert.equal(popup.wallet, 1000);
    assert.equal(popup.rows[0].canBuy, Math.min(640, 100, Math.floor(1000 / 15)));
    assert.equal(popup.rows[0].walletLimited, true);
    assert.equal(a.ui.last().options.canReadMoney, true);
    const dump = w.localStorage.dump() + JSON.stringify([...w.gm.entries()].filter(([k]) => k !== 'apiKey'));
    for (const s of ['vault', '777', 'points', FAKE_KEY]) assert.ok(!dump.includes(s), s);
  });

  test('the per-check call count is unchanged: the combined call replaces the basic one', async () => {
    const run = async (useWallet) => {
      const w = makeBrowser();
      w.wallet = 5000;
      w.gm.set('useWallet', useWallet);
      const a = openTab(w, 'A');
      await a.app.start();
      await w.clock.advance(MIN);
      return { w, calls: callsRow(a) };
    };
    const on = await run(true);
    const off = await run(false);
    assert.equal(on.calls, off.calls);
    assert.equal(on.w.statusCalls.length, off.w.statusCalls.length);
    assert.ok(off.w.statusCalls.every((c) => c.url === 'https://api.torn.com/v2/user?selections=basic,travel'), 'option off: no money');
    assert.ok(on.w.statusCalls.every((c) => c.url.endsWith('selections=basic,money,travel')));
  });

  test('Public key: /v2/user/basic, no money asked for, popup as before', async () => {
    const w = makeBrowser();
    w.access = keyInfoResponse('Public Only');
    w.keyLevel = 'Public Only';
    w.wallet = 1000;
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.ok(w.statusCalls.length >= 1);
    for (const c of w.statusCalls) assert.equal(c.url, 'https://api.torn.com/v2/user/basic');
    const popup = a.ui.last().popup;
    assert.equal(popup.wallet, null);
    assert.equal(popup.rows[0].canBuy, 100);
    assert.equal(a.ui.last().options.canReadMoney, false);
  });

  test('key info out of date, code 16 on money: one extra call, once; travel detection stays on', async () => {
    const w = makeBrowser();
    w.keyLevel = 'Minimal Access'; // the stored key info still says Full Access
    w.wallet = 1000;
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.deepEqual(w.statusCalls.map((c) => c.url), [
      'https://api.torn.com/v2/user?selections=basic,money,travel',
      'https://api.torn.com/v2/user/basic',
    ]);
    assert.equal(a.ui.last().popup.wallet, null);
    const baseline = makeBrowser();
    baseline.wallet = 1000;
    baseline.glue = 640;
    const b = openTab(baseline, 'B');
    await b.app.start();
    assert.equal(Number(callsRow(a)), Number(callsRow(b)) + 1, 'the retry is counted');
    await w.clock.advance(MIN);
    assert.equal(w.statusCalls.length, 4, 'basic only from now on: one call per check');
    assert.ok(w.statusCalls.slice(2).every((c) => c.url === 'https://api.torn.com/v2/user/basic'));
    assert.ok(!a.ui.last().status.rows.some((r) => r[0] === 'Travel check'));
  });

  test('option off: no money asked for, no wallet line', async () => {
    const w = makeBrowser();
    w.wallet = 1000;
    w.glue = 640;
    const a = openTab(w, 'A');
    a.app.actions.setOption('useWallet', false);
    await a.app.start();
    assert.equal(w.statusCalls[0].url, 'https://api.torn.com/v2/user?selections=basic,travel');
    assert.equal(a.ui.last().popup.wallet, null);
    assert.equal(a.ui.last().options.useWallet, false);
  });
});

describe('market value', () => {
  const HOUR = 60 * 60000;
  const glueRow = (tab) => {
    const vm = tab.ui.last();
    return buildWatchGroups({ ...vm.watch, query: '' })[0].rows[0];
  };

  test('watching Glue: one market call at the first check, none for the next hour; popup and watch list show it', async () => {
    const w = makeBrowser();
    w.marketPrices = { 1318: 45 };
    w.glue = 640;
    const a = openTab(w, 'A');
    const b = openTab(w, 'B');
    await a.app.start();
    await b.app.start();
    assert.equal(w.marketCalls.length, 1, 'only the leader reads it');
    assert.equal(w.marketCalls[0].url, 'https://api.torn.com/v2/torn/1318/items');
    assert.deepEqual(w.marketCalls[0].headers, { Authorization: 'ApiKey ' + FAKE_KEY });
    assert.equal(a.ui.last().popup.rows[0].marketText, '$45 (+$30 each)');
    b.app.refresh(); // what a storage event on tssm.market does in tab B
    assert.equal(glueRow(b).marketText, 'Market $45 · +$30 each');
    assert.ok(!w.localStorage.dump().includes(FAKE_KEY));

    await w.clock.advance(HOUR - 1000);
    assert.equal(w.marketCalls.length, 1, 'none for the next hour');
    assert.ok(w.calls.length > 100, 'stock checks carry on');
    await w.clock.advance(30000);
    assert.equal(w.marketCalls.length, 2);
  });

  test('a newly watched item is read at the next check', async () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.marketCalls.length, 1);
    a.app.actions.toggleWatch('110:66', true);
    await w.clock.advance(30000);
    assert.equal(w.marketCalls.length, 2);
    assert.equal(w.marketCalls[1].url, 'https://api.torn.com/v2/torn/66,1318/items');
  });

  test('a failed read waits 15 min and never stops the stock checks', async () => {
    const w = makeBrowser();
    w.marketReply = () => ({ status: 200, text: JSON.stringify({ error: { code: 17, error: 'Backend error' } }) });
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.marketCalls.length, 1);
    await w.clock.advance(14 * 60000);
    assert.equal(w.marketCalls.length, 1);
    assert.equal(a.ui.last().status.stopped, false);
    w.marketReply = null;
    await w.clock.advance(60000);
    assert.equal(w.marketCalls.length, 2);
    assert.equal(w.calls.length, 31, 'stock checks every 30 s throughout');
  });

  test('option off: zero market calls, nothing shown', async () => {
    const w = makeBrowser();
    w.marketPrices = { 1318: 45 };
    w.glue = 640;
    const a = openTab(w, 'A');
    a.app.actions.setOption('showMarket', false);
    assert.equal(a.ui.last().options.showMarket, false);
    await a.app.start();
    await w.clock.advance(2 * HOUR);
    assert.equal(w.marketCalls.length, 0);
    assert.equal(a.ui.last().popup.rows[0].marketText, '');
    assert.equal(a.ui.last().watch.market, null);
    assert.equal(glueRow(a).marketText, '');
  });
});

describe('travel arrival', () => {
  const MIN = 60000;
  const OKAY = { description: 'Okay', details: null, state: 'Okay', color: 'green', until: null };
  // The live shape (2026-12-01): status.until empty while flying; the landing time only in travel.
  const flyingHome = { description: 'Traveling from China to Torn', details: '', state: 'Traveling', color: 'blue', until: null, plane_image_type: 'light_aircraft' };
  const flightHome = (w, minutes) => {
    const arrival = Math.floor((w.clock.now() + minutes * MIN) / 1000);
    return { destination: 'Torn', method: 'Airstrip', departed_at: arrival - 9540, arrival_at: arrival, time_left: minutes * 60 };
  };
  const callsRow = (tab) => tab.ui.last().status.rows.find((r) => r[0] === 'API calls, last 60 s')[1];

  test('Glue in stock on the way home: heads-up popup 60 s before landing, no second alert after', async () => {
    const w = makeBrowser();
    w.status = flyingHome;
    w.travel = flightHome(w, 10);
    const T = w.travel.arrival_at * 1000;
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    assert.equal(w.statusCalls[0].url, 'https://api.torn.com/v2/user?selections=basic,money,travel');
    assert.equal(w.calls.length, 0);
    assert.match(a.ui.last().status.rows.find((r) => r[0] === 'Your status')[1], /^Traveling to Torn, lands \d\d:\d\d TCT \(in 10 min\)$/);

    await w.clock.advance(T - MIN - w.clock.now() - 1000);
    assert.equal(w.statusCalls.length, 1, 'no calls during the flight');
    assert.equal(a.ui.sounds, 0);
    await w.clock.advance(5000);
    assert.equal(w.statusCalls.length, 2);
    assert.equal(w.calls.length, 1, 'one stock check before landing');
    assert.equal(w.logCalls.length, 0, 'no log read: nothing can be bought in the air');
    assert.equal(callsRow(a), '2');
    assert.equal(a.ui.sounds, 1);
    const popup = a.ui.last().popup;
    assert.equal(popup.rows.length, 1);
    assert.equal(popup.header, '(!) In stock: you land in Torn in 1 min');
    assert.equal(JSON.parse(w.localStorage.getItem(ALERT_KEY)).preLandingAt, T);

    w.status = OKAY; // landed
    await w.clock.advance(T + 3000 - w.clock.now() + 5000);
    assert.equal(w.statusCalls.length, 3, 'read again 3 s after landing');
    assert.equal(w.calls.length, 2);
    assert.equal(a.ui.sounds, 1, 'no second alert for the same item');
    assert.equal(a.ui.last().popup.rows.length, 1, 'the popup stays');
    assert.equal(a.ui.last().popup.header, '(!) In stock');
    assert.equal(a.ui.last().status.away, false);
  });

  test('option off: no stock call before landing; checking resumes 3 s after landing', async () => {
    const w = makeBrowser();
    w.gm.set('landingHeadsUp', false);
    w.status = flyingHome;
    w.travel = flightHome(w, 10);
    const T = w.travel.arrival_at * 1000;
    w.glue = 640;
    const a = openTab(w, 'A');
    await a.app.start();
    await w.clock.advance(T - w.clock.now());
    assert.equal(w.calls.length, 0);
    assert.equal(w.statusCalls.length, 1);
    w.status = OKAY;
    await w.clock.advance(5000);
    assert.equal(w.statusCalls.length, 2);
    assert.equal(w.calls.length, 1);
    assert.equal(a.ui.sounds, 1);
    assert.equal(a.ui.last().popup.header, '(!) In stock');
  });

  test('flying out: no calls until landing abroad', async () => {
    const w = makeBrowser();
    w.status = { description: 'Traveling to Mexico', details: '', state: 'Traveling', color: 'blue', until: null };
    const arrival = Math.floor((w.clock.now() + 20 * MIN) / 1000);
    w.travel = { destination: 'Mexico', method: 'Standard', departed_at: arrival - 1560, arrival_at: arrival, time_left: 1200 };
    const a = openTab(w, 'A');
    await a.app.start();
    assert.match(a.ui.last().status.rows.find((r) => r[0] === 'Your status')[1], /^Traveling to Mexico, lands /);
    await w.clock.advance(20 * MIN);
    assert.equal(w.statusCalls.length, 1);
    w.status = { description: 'In Mexico', details: null, state: 'Abroad', color: 'blue', until: 0 };
    await w.clock.advance(5000);
    assert.equal(w.statusCalls.length, 2);
    assert.equal(a.ui.last().status.rows.find((r) => r[0] === 'Your status')[1], 'Abroad in Mexico');
    assert.equal(w.calls.length, 0);
  });

  test('Public key: /v2/user/basic, a flight is re-read every 5 minutes, as before', async () => {
    const w = makeBrowser();
    w.access = keyInfoResponse('Public Only');
    w.keyLevel = 'Public Only';
    w.status = flyingHome;
    w.travel = flightHome(w, 12);
    const a = openTab(w, 'A');
    await a.app.start();
    await w.clock.advance(10 * MIN);
    assert.equal(w.statusCalls.length, 3);
    for (const c of w.statusCalls) assert.equal(c.url, 'https://api.torn.com/v2/user/basic');
    assert.equal(w.calls.length, 0);
    assert.equal(a.ui.last().status.rows.find((r) => r[0] === 'Your status')[1], 'Traveling');
    assert.equal(a.ui.last().options.canReadTravel, false);
  });

  test('a key that can\'t read travel (code 16 on basic,travel): one retry, then basic only', async () => {
    const w = makeBrowser();
    w.keyLevel = 'Public Only'; // the stored key info still says Full Access
    w.gm.set('useWallet', false);
    const a = openTab(w, 'A');
    await a.app.start();
    assert.deepEqual(w.statusCalls.map((c) => c.url), [
      'https://api.torn.com/v2/user?selections=basic,travel',
      'https://api.torn.com/v2/user/basic',
    ]);
    await w.clock.advance(MIN);
    assert.ok(w.statusCalls.slice(2).every((c) => c.url === 'https://api.torn.com/v2/user/basic'));
    assert.equal(w.calls.length, 3, 'stock checks go on');
  });

  test('landingHeadsUp is an option, on by default', () => {
    const w = makeBrowser();
    const a = openTab(w, 'A');
    a.app.refresh();
    assert.equal(a.ui.last().options.landingHeadsUp, true);
    a.app.actions.setOption('landingHeadsUp', false);
    assert.equal(a.ui.last().options.landingHeadsUp, false);
    assert.equal(w.gm.get('landingHeadsUp'), false);
  });
});
