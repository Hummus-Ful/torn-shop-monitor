import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  esc, formatNumber, formatMoney, formatAgo, formatIn, updateWatchList, parseBoughtInput, parseWholeNumber,
  searchTokens, itemStatus, buildWatchGroups, buildAlertRows, buildStatus, buildToday,
  renderStatus, renderStatusPill, renderWatchList, renderToday, renderOptions, renderKey, renderPopup, STYLES, SNOOZE_LABEL,
  popupMode, renderPopupFab,
} from '../src/view.js';
import { SNOOZE_MS } from '../src/core.js';
import { ITEMS, CITY_MAP_URL } from '../src/catalog.js';

const T0 = Date.UTC(2026, 10, 27, 12, 0, 0);
const GLUE = '113:1318';
const snap = (items, fetchedAt = T0) => ({ fetchedAt, items });

describe('formatting', () => {
  test('escaping', () => {
    assert.equal(esc('<img src=x onerror="a()">&\''), '&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;&#39;');
    assert.equal(esc(null), '');
    assert.equal(esc(0), '0');
  });
  test('numbers and money', () => {
    assert.equal(formatNumber(1200), '1,200');
    assert.equal(formatNumber(45000000), '45,000,000');
    assert.equal(formatNumber(0), '0');
    assert.equal(formatNumber(-1500), '-1,500');
    assert.equal(formatNumber(NaN), '?');
    assert.equal(formatMoney(1200), '$1,200');
    assert.equal(formatMoney(null), '?');
  });
  test('ages', () => {
    assert.equal(formatAgo(12000), '12 s ago');
    assert.equal(formatAgo(185000), '3 min ago');
    assert.equal(formatAgo(3 * 3600000 + 12 * 60000), '3 h 12 min ago');
    assert.equal(formatIn(18000), 'in 18 s');
    assert.equal(formatIn(0), 'now');
    assert.equal(formatIn(-5), 'now');
  });
});

describe('watch list editing', () => {
  test('toggle on adds an entry, off keeps it disabled', () => {
    let wl = updateWatchList([], { type: 'toggle', key: GLUE, on: true });
    assert.deepEqual(wl, [{ itemId: 1318, shopId: 113, enabled: true, minStock: 1 }]);
    wl = updateWatchList(wl, { type: 'toggle', key: GLUE, on: false });
    assert.deepEqual(wl, [{ itemId: 1318, shopId: 113, enabled: false, minStock: 1 }]);
    assert.deepEqual(updateWatchList([], { type: 'toggle', key: GLUE, on: false }), []);
  });
  test('min stock accepts whole numbers only', () => {
    const wl = [{ itemId: 1318, shopId: 113, enabled: true, minStock: 1 }];
    assert.equal(updateWatchList(wl, { type: 'minStock', key: GLUE, value: '50' })[0].minStock, 50);
    for (const bad of ['0', '-3', '2.5', 'abc', '']) assert.equal(updateWatchList(wl, { type: 'minStock', key: GLUE, value: bad })[0].minStock, 1);
    assert.equal(wl[0].minStock, 1, 'input list not mutated');
  });
  test('remove and bad keys', () => {
    const wl = [{ itemId: 1318, shopId: 113, enabled: true }];
    assert.deepEqual(updateWatchList(wl, { type: 'remove', key: GLUE }), []);
    assert.deepEqual(updateWatchList(wl, { type: 'toggle', key: 'nonsense', on: true }), wl);
  });
  test('bought input: 0 to 100', () => {
    assert.equal(parseBoughtInput('61'), 61);
    assert.equal(parseBoughtInput(' 0 '), 0);
    assert.equal(parseBoughtInput('101'), null);
    assert.equal(parseBoughtInput('-1'), null);
    assert.equal(parseBoughtInput('1e2'), null);
    assert.equal(parseWholeNumber(undefined, 0, 5), null);
  });
});

describe('watch list picker', () => {
  test('search ignores odd spacing and case', () => {
    assert.deepEqual(searchTokens('Spray Paint : Black'), ['spray', 'paint', 'black']);
    const groups = buildWatchGroups({ items: ITEMS, watchList: [], snapshot: null, query: 'spray paint black' });
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].rows.map((r) => r.name), ['Spray Paint : Black']);
  });
  test('search matches the shop name too', () => {
    const groups = buildWatchGroups({ items: ITEMS, watchList: [], snapshot: null, query: 'print store' });
    assert.equal(groups.length, 1);
    assert.equal(groups[0].title, 'Print Store');
  });
  test('accented names are searchable', () => {
    const groups = buildWatchGroups({ items: ITEMS, watchList: [], snapshot: null, query: 'colé' });
    assert.equal(groups[0].rows[0].name, 'Papani Colé');
  });
  test('watched items come first, grouped shops follow in ID order without them', () => {
    const wl = [{ itemId: 1318, shopId: 113, enabled: true, minStock: 50 }];
    const groups = buildWatchGroups({ items: ITEMS, watchList: wl, snapshot: snap({ [GLUE]: { stock: 640, price: 16 } }), query: '' });
    assert.equal(groups[0].title, 'Watching');
    assert.deepEqual(groups[0].rows[0], {
      key: GLUE, itemId: 1318, shopId: 113, name: 'Glue', shopName: 'Print Store', price: 16, stock: 640,
      watched: true, enabled: true, minStock: 50, status: { code: 'in', label: 'in stock' },
      marketText: '', marketLoss: false, // no market values passed
    });
    const shopIds = groups.slice(1).map((g) => g.shopId);
    assert.deepEqual(shopIds, [...shopIds].sort((a, b) => a - b));
    assert.ok(!groups.find((g) => g.shopId === 113).rows.some((r) => r.key === GLUE));
    const total = groups.reduce((n, g) => n + g.rows.length, 0);
    assert.equal(total, 110);
  });
  test('a watched item unknown to the catalog still shows', () => {
    const groups = buildWatchGroups({ items: ITEMS, watchList: [{ itemId: 9999, shopId: 106, enabled: true }], snapshot: null, query: '' });
    assert.equal(groups[0].rows[0].name, 'Item 9999');
  });
  test('item status labels', () => {
    const s = snap({ a: { stock: 0, price: 1 }, b: { stock: 10, price: 1 }, c: { stock: 640, price: 1 } });
    assert.equal(itemStatus(null, null, 'a', 0).code, 'unknown');
    assert.equal(itemStatus(s, null, 'zzz', 0).label, 'not listed');
    assert.equal(itemStatus(s, null, 'a', 0).label, 'out of stock');
    assert.equal(itemStatus(s, { minStock: 50 }, 'b', 0).label, 'below min stock (50)');
    assert.equal(itemStatus(s, null, 'c', 100).label, 'in stock, daily limit reached');
    assert.equal(itemStatus(s, null, 'c', 99).label, 'in stock');
  });
});

describe('alert popup', () => {
  test('Glue example: 640 in stock, $15, 20 bought', () => {
    const vm = buildAlertRows({
      alert: { id: 'x', keys: [GLUE] }, items: ITEMS, snapshot: snap({ [GLUE]: { stock: 640, price: 15 } }, T0 - 12000), bought: 20, now: T0,
    });
    assert.equal(vm.rows.length, 1);
    assert.deepEqual(vm.rows[0], {
      key: GLUE, name: 'Glue', shopName: 'Print Store', stock: 640, price: 15, canBuy: 80, totalCost: 1200, remaining: 80,
      walletLimited: false, affordable: null, fullCount: 80, walletShort: null, vaults: [],
      marketText: '', marketLoss: false, // no market values passed
      link:'https://www.torn.com/shops.php?step=printstore', linkLabel: 'Go to Print Store',
    });
    assert.equal(vm.checkedAgo, '12 s ago');
    assert.equal(vm.stale, false);
    assert.equal(vm.footer, null);
    const html = renderPopup(vm);
    for (const s of ['640', '$15', '80', '$1,200', '80 of 100', 'Go to Print Store', '12 s ago', 'In stock now']) assert.ok(html.includes(s), s);
  });
  test('several items: shared allowance footer, known shop link', () => {
    const vm = buildAlertRows({
      alert: { id: 'x', keys: [GLUE, '110:66'] }, items: ITEMS, snapshot: snap({ [GLUE]: { stock: 5, price: 15 } }), bought: 20, now: T0,
    });
    assert.equal(vm.footer, '80 left today, shared across all shops');
    assert.equal(vm.rows[1].link, 'https://www.torn.com/shops.php?step=pharmacy');
    assert.equal(vm.rows[1].canBuy, 0, 'not in snapshot: treated as 0 in stock');
  });
  test('stock older than 2 minutes is not shown as "in stock now"', () => {
    const vm = buildAlertRows({ alert: { id: 'x', keys: [GLUE] }, items: ITEMS, snapshot: snap({ [GLUE]: { stock: 5, price: 15 } }, T0 - 121000), now: T0 });
    assert.equal(vm.stale, true);
    const html = renderPopup(vm);
    assert.ok(!html.includes('In stock now'));
    assert.ok(html.includes('stock may have changed'));
  });
  test('no alert, no popup', () => {
    const vm = buildAlertRows({ alert: null, items: ITEMS, snapshot: null, now: T0 });
    assert.equal(renderPopup(vm), '');
  });
  test('names from the API are escaped in every view', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const items = [{ itemId: 1, shopId: 106, name: evil, shopName: evil, price: 1 }];
    const vm = buildAlertRows({ alert: { id: 'x', keys: ['106:1'] }, items, snapshot: snap({ '106:1': { stock: 1, price: 1 } }), now: T0 });
    const groups = buildWatchGroups({ items, watchList: [{ itemId: 1, shopId: 106, enabled: true }], snapshot: null, query: '' });
    for (const html of [renderPopup(vm), renderWatchList(groups)]) {
      assert.ok(!html.includes('<img'), html);
      assert.ok(html.includes('&lt;img'));
    }
    const st = renderStatus(buildStatus({ state: { status: evil, lastError: { at: T0, message: evil } }, now: T0, leader: true }));
    assert.ok(!st.includes('<img'));
  });
  test('popup buttons: shop link, snooze, dismiss, dismiss all', () => {
    const vm = buildAlertRows({ alert: { id: 'x', keys: [GLUE] }, items: ITEMS, snapshot: snap({ [GLUE]: { stock: 5, price: 15 } }), now: T0 });
    const html = renderPopup(vm);
    assert.ok(html.includes('href="https://www.torn.com/shops.php?step=printstore"'));
    const unknown = buildAlertRows({ alert: { id: 'y', keys: ['999:1'] }, items: ITEMS, snapshot: snap({ '999:1': { stock: 1, price: 1 } }), now: T0 });
    assert.equal(unknown.rows[0].link, CITY_MAP_URL);
    assert.ok(html.includes('data-action="shop" data-key="113:1318">Go to Print Store</a>'), 'shop link snoozes too');
    assert.ok(html.includes('data-action="snooze" data-key="113:1318">' + SNOOZE_LABEL + '</button>'));
    assert.equal(SNOOZE_LABEL, 'Snooze ' + SNOOZE_MS / 60000 + ' min');
    assert.ok(html.includes('data-action="dismiss" data-key="113:1318">Dismiss for the day</button>'));
    assert.ok(html.includes('aria-label="Dismiss all for the day"'));
    assert.ok(html.includes('data-action="dismiss-all"'));
  });
  test('a minimize button sits just before the dismiss-all \u00d7', () => {
    const vm = buildAlertRows({ alert: { id: 'x', keys: [GLUE] }, items: ITEMS, snapshot: snap({ [GLUE]: { stock: 5, price: 15 } }), now: T0 });
    const html = renderPopup(vm);
    const min = html.indexOf('data-action="minimize-popup"');
    assert.ok(min > 0);
    assert.ok(min < html.indexOf('data-action="dismiss-all"'));
    assert.ok(html.includes('aria-label="Minimize" title="Minimize">\u2013</button>'));
  });
});

describe('minimized popup', () => {
  test('popupMode: nothing without items, else the popup or the floating button', () => {
    assert.equal(popupMode(0, false), 'none');
    assert.equal(popupMode(0, true), 'none');
    assert.equal(popupMode(2, false), 'popup');
    assert.equal(popupMode(2, true), 'fab');
  });
  test('renderPopupFab: empty for no items', () => {
    assert.equal(renderPopupFab(0), '');
  });
  test('renderPopupFab: restore button with the item count', () => {
    const one = renderPopupFab(1);
    assert.ok(one.includes('data-action="restore-popup"'));
    assert.ok(one.includes('aria-label="Show in-stock alert (1 item)"'));
    assert.ok(one.includes('<span class="tssm-fab-badge" aria-hidden="true">1</span>'));
    const three = renderPopupFab(3);
    assert.ok(three.includes('aria-label="Show in-stock alert (3 items)"'));
    assert.ok(three.includes('<span class="tssm-fab-badge" aria-hidden="true">3</span>'));
  });
});

describe('panel sections', () => {
  test('status rows', () => {
    const state = { status: 'ok', lastCheckAt: T0 - 12000, nextCheckAt: T0 + 18000, calls: [T0 - 70000, T0 - 30000, T0 - 1000] };
    const s = buildStatus({ state, now: T0, leader: true });
    assert.deepEqual(s.rows, [
      ['Status', 'OK'], ['Last check', '12 s ago'], ['Next check', 'in 18 s'], ['This tab checks', 'yes'], ['API calls, last 60 s', '2'],
    ]);
    const stopped = buildStatus({ state: { stopped: { reason: 'API key rejected', keyProblem: true }, nextCheckAt: null }, now: T0, leader: false });
    assert.equal(stopped.rows[0][1], 'Stopped: API key rejected');
    assert.equal(stopped.rows[2][1], '—');
    assert.equal(stopped.keyProblem, true);
    assert.ok(!renderStatus(stopped).includes('resume'), 'key problems need a new key, not Resume');
    assert.ok(renderStatus(buildStatus({ state: { stopped: { reason: 'Key owner is inactive', keyProblem: false } }, now: T0 })).includes('data-action="resume"'));
  });
  test('status while away: Torn\'s description, when it ends, an "I\'m back" button', () => {
    const away = { state: 'Traveling', description: 'Traveling to Mexico', until: T0 + 23 * 60000, resumeAt: T0 + 23 * 60000 };
    const s = buildStatus({ state: { status: 'away', nextCheckAt: away.resumeAt }, now: T0, leader: true, travel: { away } });
    assert.equal(s.rows[0][1], 'Not checking: Traveling to Mexico (shops need status Okay)');
    assert.equal(s.rows.find((r) => r[0] === 'Next check')[1], 'in 23 min');
    assert.deepEqual(s.rows.find((r) => r[0] === 'Your status'), ['Your status', 'Traveling, ends in 23 min']);
    assert.equal(s.away, true);
    assert.ok(renderStatus(s).includes('data-action="resume"'));
    const abroad = buildStatus({ state: { status: 'away' }, now: T0, travel: { away: { state: 'Abroad', description: 'In Mexico', until: null, resumeAt: T0 + 300000 } } });
    assert.deepEqual(abroad.rows.find((r) => r[0] === 'Your status'), ['Your status', 'Abroad']);
    // a stop wins over the pause
    const stopped = buildStatus({ state: { status: 'stopped', stopped: { reason: 'API key rejected', keyProblem: true } }, now: T0, travel: { away } });
    assert.equal(stopped.away, false);
    assert.ok(!stopped.rows.some((r) => r[0] === 'Your status'));
    assert.ok(!renderStatus(stopped).includes('resume'));
    // Okay: no extra rows, no button
    const okay = buildStatus({ state: { status: 'ok' }, now: T0, travel: { away: null } });
    assert.ok(!okay.rows.some((r) => r[0] === 'Your status' || r[0] === 'Travel check'));
    assert.ok(!renderStatus(okay).includes('resume'));
  });
  test('status: travel check off when the key cannot read the status', () => {
    const reason = 'your key’s access level is too low to read your status';
    const s = buildStatus({ state: { status: 'ok' }, now: T0, travel: { mode: 'unavailable', reason } });
    assert.deepEqual(s.rows.find((r) => r[0] === 'Travel check'), ['Travel check', 'Off: ' + reason + '. Alerts also show while flying or abroad.']);
  });
  test('status: failing status reads are shown, never silent', () => {
    const travel = { failCount: 3, lastError: { at: T0, message: 'Response has no profile status' } };
    const s = buildStatus({ state: { status: 'ok' }, now: T0, travel });
    assert.deepEqual(s.rows.find((r) => r[0] === 'Travel check'), [
      'Travel check', 'Failing (3 in a row): Response has no profile status. Checking carries on as if your status were Okay.',
    ]);
    assert.ok(!buildStatus({ state: { status: 'ok' }, now: T0, travel: { failCount: 0, lastError: null } }).rows.some((r) => r[0] === 'Travel check'));
  });
  test('status: where the script runs', () => {
    const last = (platform) => buildStatus({ state: {}, now: T0, platform }).rows.at(-1);
    assert.deepEqual(last('pda'), ['Running in', 'Torn PDA']);
    assert.deepEqual(last('gm'), ['Running in', 'Userscript manager (Tampermonkey or Violentmonkey)']);
    assert.deepEqual(last('none'), ['Running in', 'No userscript manager found: no requests are made']);
    for (const p of [undefined, 'other', 'toString']) {
      assert.ok(!buildStatus({ state: {}, now: T0, platform: p }).rows.some((r) => r[0] === 'Running in'));
    }
  });
  test('today: count, reset time', () => {
    const t = Date.UTC(2026, 10, 27, 20, 48);
    const today = buildToday({ day: '2026-11-27', bought: 20 }, t);
    assert.deepEqual(
      { bought: today.bought, limit: today.limit, remaining: today.remaining, resetIn: today.resetIn, source: today.source, buys: today.buys },
      { bought: 20, limit: 100, remaining: 80, resetIn: '3 h 12 min', source: 'pending', buys: [] },
    );
    assert.equal(buildToday({ day: '2026-11-26', bought: 20 }, t).bought, 0);
    const html = renderToday(buildToday({ day: '2026-11-27', bought: 20 }, t));
    assert.ok(html.includes('<strong>20</strong> of 100'));
    assert.ok(html.includes('Resets in 3 h 12 min'));
  });
  test('today: source of the count and the list of buys', () => {
    const t = Date.UTC(2026, 10, 27, 20, 48);
    const items = [{ itemId: 1318, name: 'Glue', shopId: 113, shopName: 'Print Store', price: 15 }];
    const log = { mode: 'log', day: '2026-11-27', readAt: t - 65000, buys: [{ area: 113, item: 1318, quantity: 20 }, { area: 999, item: 5, quantity: 1 }] };
    const fromLog = buildToday({ day: '2026-11-27', bought: 21 }, t, log, items);
    assert.equal(fromLog.source, 'log');
    assert.equal(fromLog.sourceText, 'From your activity log, read 1 min ago.');
    assert.deepEqual(fromLog.buys, [
      { shopName: 'Print Store', itemName: 'Glue', quantity: 20 },
      { shopName: 'Shop 999', itemName: 'Item 5', quantity: 1 },
    ]);
    const html = renderToday(fromLog);
    assert.ok(html.includes('<li>Print Store: 20 × Glue</li>'));
    assert.ok(html.includes('replaced at the next read'));
    assert.ok(!html.includes('retry-log'));

    const manual = buildToday({ day: '2026-11-27', bought: 21 }, t, { ...log, mode: 'manual', reason: 'your key’s access level is too low for the activity log' }, items);
    assert.equal(manual.source, 'manual');
    assert.deepEqual(manual.buys, [], 'an old list would not match a count kept by hand');
    assert.ok(renderToday(manual).includes('data-action="retry-log"'));
    assert.ok(renderToday(manual).includes('<p class="tssm-warn">Counted by hand:'), 'shown in red');
    assert.ok(!html.includes('tssm-warn'), 'not red when counted from the log');

    const failed = buildToday({ day: '2026-11-27', bought: 21 }, t, { ...log, lastError: { at: t - 5000, message: 'Timed out' } }, items);
    assert.equal(failed.lastError, 'Last log read failed: Timed out (5 s ago).');
    assert.equal(failed.buys.length, 2, 'the last good read still stands');

    const yesterday = buildToday({ day: '2026-11-26', bought: 50 }, t, { ...log, day: '2026-11-26', readAt: t - 86400000 }, items);
    assert.equal(yesterday.bought, 0);
    assert.equal(yesterday.sourceText, 'From your activity log; not read yet today.');
    assert.deepEqual(yesterday.buys, []);

    const xss = buildToday({ day: '2026-11-27', bought: 1 }, t, { ...log, buys: [{ area: 113, item: 1318, quantity: 1 }] }, [{ ...items[0], name: '<img src=x>' }]);
    assert.ok(!renderToday(xss).includes('<img'));
  });
  test('options reflect settings; notification switch only when available', () => {
    const o = { intervalSec: 45, sound: true, notify: false, alertOnLoad: true, paused: false, canNotify: false };
    const html = renderOptions(o);
    assert.ok(html.includes('value="45"'));
    assert.ok(!html.includes('data-name="notify"'));
    assert.ok(renderOptions({ ...o, canNotify: true }).includes('data-name="notify"'));
    assert.ok(html.includes('data-action="test-sound"'));
  });
  test('key section: masked key only, password field, PDA read-only', () => {
    const html = renderKey({ editable: true, masked: 'Test…', warning: null, message: null });
    assert.ok(html.includes('Test…'));
    assert.ok(html.includes('type="password"'));
    assert.ok(html.includes('autocomplete="off"'));
    assert.ok(!html.includes('value='), 'the key field is never pre-filled');
    const pda = renderKey({ editable: false, masked: '', warning: 'No API key set in Torn PDA' });
    assert.ok(!pda.includes('<input'));
    assert.ok(pda.includes('Torn PDA'));
  });
});

describe('key section: access line', () => {
  const base = { editable: true, masked: 'Test\u2026', warning: null, message: null };
  const text = 'Public Only: stock alerts and travel pause. Purchase counting needs a Full Access key';

  test('shown below the saved key; red when the log is not allowed', () => {
    const ok = renderKey({ ...base, access: 'Full Access: stock alerts', accessWarn: false });
    assert.ok(ok.includes('<p class="tssm-muted">Access: Full Access: stock alerts</p>'));
    assert.ok(ok.indexOf('Saved key') < ok.indexOf('Access:'));
    assert.ok(renderKey({ ...base, access: text, accessWarn: true }).includes('<p class="tssm-warn">Access: ' + text + '</p>'));
    assert.ok(!renderKey(base).includes('Access:'));
  });

  test('shown in Torn PDA too', () => {
    const pda = renderKey({ ...base, editable: false, access: 'not checked yet' });
    assert.ok(pda.includes('<p class="tssm-muted">Access: not checked yet</p>'));
  });

  test('the type and the error are escaped', () => {
    const html = renderKey({ ...base, access: '<img src=x>', accessError: '<b>no</b>' });
    assert.ok(!html.includes('<img') && !html.includes('<b>'));
    assert.ok(html.includes('Last access check failed: &lt;b&gt;'));
  });
});

describe('styles', () => {
  test('every rule is scoped under #tssm-root, or under our own sidebar row (.tssm-nav)', () => {
    // At-rules (@media, @keyframes) and keyframe steps (0%, 100%) aren't selectors.
    const selectors = [...STYLES.matchAll(/([^{}]+)\{/g)].map((m) => m[1].trim())
      .filter((s) => !s.startsWith('@') && !/^\d+%$/.test(s));
    assert.ok(selectors.length > 20);
    for (const group of selectors) {
      for (const sel of group.split(',').map((s) => s.trim())) {
        assert.match(sel, /^((body\.dark-mode )?#tssm-root\b|\.tssm-nav )/, sel);
      }
    }
  });
  test('the minimized popup is a floating button fixed in the bottom-right corner', () => {
    assert.ok(STYLES.includes('#tssm-root .tssm-fab { position: fixed; right: 20px; bottom: 20px;'));
    assert.ok(STYLES.includes('width: 56px; height: 56px;'), 'at least a 44 px touch target');
    assert.ok(STYLES.includes('@keyframes tssm-pulse'), 'keyframe name is ours, so it cannot clash with Torn');
    assert.ok(STYLES.includes('@media (prefers-reduced-motion: reduce) { #tssm-root .tssm-fab-pulse { animation: none; } }'));
  });
  test('mobile layout under 600 px, 44 px touch targets', () => {
    assert.ok(STYLES.includes('@media (max-width: 600px)'));
    assert.ok(STYLES.includes('min-height: 44px'));
  });
  test('Midnight Cyan palette, dark in both Torn modes (no dark-mode override)', () => {
    assert.ok(STYLES.includes('--tssm-bg: #17243a'));
    assert.ok(STYLES.includes('--tssm-accent: #5fe3ff'));
    assert.ok(!STYLES.includes('body.dark-mode'));
  });
  test('panel is centred over a blurred backdrop', () => {
    assert.ok(STYLES.includes('backdrop-filter: blur(6px)'));
    assert.ok(STYLES.includes('transform: translate(-50%, -50%)'));
    assert.ok(STYLES.includes('transform: none'));
  });
  test('panel has a fixed size so it stays put; only the section area scrolls', () => {
    assert.ok(STYLES.includes('width: min(960px, calc(100vw - 32px)); height: min(600px, calc(100vh - 32px)); overflow: hidden;'));
    assert.ok(STYLES.includes('#tssm-root .tssm-main { flex: 1; min-width: 0; overflow-y: auto;'));
  });
  test('status pill: the script state, first match wins', () => {
    const pill = (state, extra = {}) => {
      const s = buildStatus({ state, now: 0, leader: true, travel: { mode: 'status', away: null }, ...extra });
      return [s.pill.code, s.pill.label];
    };
    const stoppedState = { status: 'API key rejected', stopped: { reason: 'API key rejected', keyProblem: true } };
    const traveling = { mode: 'status', away: { state: 'Traveling', description: 'Traveling to Mexico' } };
    assert.deepEqual(pill({ status: 'ok' }), ['ok', 'OK']);
    assert.deepEqual(pill({ status: 'checking' }), ['ok', 'OK'], 'a check in flight is still OK');
    assert.deepEqual(pill({ status: 'ok' }, { snoozed: 2 }), ['snoozed', 'Snoozed']);
    assert.deepEqual(pill({ status: 'checking' }, { snoozed: 1 }), ['snoozed', 'Snoozed']);
    assert.deepEqual(pill({ status: 'paused' }, { snoozed: 1 }), ['paused', 'Paused']);
    assert.deepEqual(pill({ status: 'limitReached' }), ['paused', 'Paused: daily limit']);
    assert.deepEqual(pill({ status: 'noKey' }), ['paused', 'Paused: no API key']);
    assert.deepEqual(pill({ status: 'idle' }), ['paused', 'Paused: nothing watched']);
    assert.deepEqual(pill({ status: 'away' }, { travel: traveling, snoozed: 1 }), ['paused', 'Paused: Traveling']);
    assert.deepEqual(pill({ status: 'ok' }, { travel: traveling }), ['paused', 'Paused: Traveling'], 'away before the next check notices');
    assert.deepEqual(pill({ status: 'noKey' }, { travel: traveling }), ['paused', 'Paused: no API key'], 'no key comes before away');
    assert.deepEqual(pill({ status: 'away' }), ['ok', 'OK'], 'away just ended');
    assert.deepEqual(pill({ status: 'Network error' }, { snoozed: 1 }), ['retrying', 'Retrying']);
    assert.deepEqual(pill({ status: 'Torn rate limit hit' }), ['retrying', 'Retrying']);
    assert.deepEqual(pill(stoppedState, { travel: traveling, snoozed: 1 }), ['stopped', 'Stopped']);
    assert.deepEqual(pill({}), ['starting', 'Starting']);
    assert.deepEqual(pill(null), ['starting', 'Starting']);
  });
  test('status pill HTML: class per state, the full status as tooltip', () => {
    const s = buildStatus({ state: { status: 'limitReached' }, now: 0, leader: true, travel: null });
    assert.equal(renderStatusPill(s), '<span class="tssm-pill tssm-pill-paused" title="' + s.rows[0][1] + '">Paused: daily limit</span>');
    const ok = buildStatus({ state: { status: 'ok' }, now: 0, leader: true, travel: null });
    assert.equal(renderStatusPill(ok), '<span class="tssm-pill tssm-pill-ok" title="OK">OK</span>');
    assert.equal(renderStatusPill(null), '<span class="tssm-pill tssm-pill-starting">Starting</span>');
    const snoozed = buildStatus({ state: { status: 'ok' }, now: 0, leader: true, travel: null, snoozed: 2 });
    assert.equal(renderStatusPill(snoozed), '<span class="tssm-pill tssm-pill-snoozed" title="OK, 2 snoozed">Snoozed</span>');
  });
  test('status pill colours: OK green, Snoozed/Paused/Retrying yellow, Stopped salmon', () => {
    assert.ok(STYLES.includes('--tssm-hold: #ffd166;'));
    assert.ok(STYLES.includes('#tssm-root .tssm-pill-ok { background: var(--tssm-ok);'));
    assert.ok(STYLES.includes('#tssm-root .tssm-pill-snoozed, #tssm-root .tssm-pill-paused, #tssm-root .tssm-pill-retrying { background: var(--tssm-hold);'));
    assert.ok(STYLES.includes('#tssm-root .tssm-pill-stopped { background: var(--tssm-warn);'));
  });
  test('status lists how many items are snoozed', () => {
    const one = buildStatus({ state: { status: 'ok' }, now: 0, snoozed: 1 });
    assert.ok(one.rows.some((r) => r[0] === 'Snoozed' && r[1] === '1 item'));
    assert.ok(buildStatus({ state: { status: 'ok' }, now: 0, snoozed: 3 }).rows.some((r) => r[1] === '3 items'));
    assert.ok(!buildStatus({ state: { status: 'ok' }, now: 0 }).rows.some((r) => r[0] === 'Snoozed'));
  });
  test('watch list items are laid out as a two-column tile grid', () => {
    assert.ok(STYLES.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'));
    const html = renderWatchList([{ id: 'shop-1', title: 'Shop', shopId: 1, rows: [{ key: '1:2', name: 'X', shopName: 'Shop', price: 1, stock: 1, watched: false, enabled: false, minStock: 1, status: { code: 'in', label: 'in stock' } }] }]);
    assert.ok(html.includes('<ul class="tssm-tiles">'));
  });
});

describe('alert popup: wallet', () => {
  const glueAlert = (wallet, extra = {}) => buildAlertRows({
    alert: { id: 'x', keys: [GLUE] }, items: ITEMS, snapshot: snap({ [GLUE]: { stock: 640, price: 15 } }), bought: 20, now: T0, wallet, ...extra,
  });

  // The amounts themselves are computeAmounts' job (core.test.js); here only what reaches the popup.
  test('wallet line and "(wallet)" when the wallet is the limit', () => {
    const vm = glueAlert({ amount: 1000, at: T0 - 30000 });
    assert.equal(vm.wallet, 1000);
    const html = renderPopup(vm);
    assert.ok(html.includes('<dt>You can buy now</dt><dd>66 (wallet)</dd>'), html);
    assert.ok(html.includes('<dt>Wallet</dt><dd class="tssm-warn">$1,000 \u00b7 add $200 for all 80</dd>'), html);
  });

  test('enough cash: wallet shown, no marker', () => {
    const html = renderPopup(glueAlert({ amount: 1234567, at: T0 }));
    assert.ok(html.includes('<dd>80</dd>'));
    assert.ok(!html.includes('(wallet)'));
    assert.ok(html.includes('<dt>Wallet</dt><dd class="tssm-ok">$1,234,567 \u00b7 enough for all 80</dd>'), html);
  });

  test('exactly enough is green; $1 short is red', () => {
    assert.ok(renderPopup(glueAlert({ amount: 1200, at: T0 })).includes('<dd class="tssm-ok">$1,200 \u00b7 enough for all 80</dd>'));
    assert.ok(renderPopup(glueAlert({ amount: 1199, at: T0 })).includes('<dd class="tssm-warn">$1,199 \u00b7 add $1 for all 80</dd>'));
  });

  test('stock below the allowance: "all" means all in stock', () => {
    const vm = buildAlertRows({
      alert: { id: 'x', keys: [GLUE] }, items: ITEMS, snapshot: snap({ [GLUE]: { stock: 5, price: 15 } }), bought: 20, now: T0, wallet: { amount: 100, at: T0 },
    });
    assert.ok(renderPopup(vm).includes('<dd class="tssm-ok">$100 \u00b7 enough for all 5</dd>'));
  });

  test('nothing to buy or no price: plain wallet amount, no colour', () => {
    const limit = buildAlertRows({
      alert: { id: 'x', keys: [GLUE] }, items: ITEMS, snapshot: snap({ [GLUE]: { stock: 640, price: 15 } }), bought: 100, now: T0, wallet: { amount: 100, at: T0 },
    });
    assert.ok(renderPopup(limit).includes('<dt>Wallet</dt><dd>$100</dd>'));
    const noPrice = buildAlertRows({
      alert: { id: 'x', keys: ['999:1'] }, items: ITEMS, snapshot: snap({ '999:1': { stock: 5 } }), bought: 0, now: T0, wallet: { amount: 100, at: T0 },
    });
    const html = renderPopup(noPrice);
    assert.ok(html.includes('<dt>Wallet</dt><dd>$100</dd>'), html);
    assert.ok(!html.includes('tssm-ok') && !html.includes('tssm-warn'));
  });

  test('several items: each row against the whole wallet', () => {
    const vm = buildAlertRows({
      alert: { id: 'x', keys: [GLUE, '110:66'] }, items: ITEMS,
      snapshot: snap({ [GLUE]: { stock: 640, price: 15 }, '110:66': { stock: 10, price: 200 } }), bought: 20, now: T0, wallet: { amount: 1500, at: T0 },
    });
    const html = renderPopup(vm);
    assert.ok(html.includes('<dd class="tssm-ok">$1,500 \u00b7 enough for all 80</dd>'), html);
    assert.ok(html.includes('<dd class="tssm-warn">$1,500 \u00b7 add $500 for all 10</dd>'), html);
  });

  test('not enough for one item', () => {
    const vm = glueAlert({ amount: 10, at: T0 });
    assert.equal(vm.rows[0].canBuy, 0);
    const html = renderPopup(vm);
    assert.ok(html.includes('<dd>0: not enough cash on hand</dd>'));
    assert.ok(html.includes('<dd class="tssm-warn">$10 \u00b7 add $1,190 for all 80</dd>'), html);
  });

  test('a wallet older than 5 minutes is ignored', () => {
    const vm = glueAlert({ amount: 10, at: T0 - 5 * 60000 - 1 });
    assert.equal(vm.wallet, null);
    assert.equal(vm.rows[0].canBuy, 80);
    assert.ok(!renderPopup(vm).includes('Wallet'));
    assert.equal(glueAlert({ amount: 10, at: T0 - 5 * 60000 }).wallet, 10, 'exactly 5 minutes is still fresh');
  });

  test('vault buttons: only the enabled ones, only when the wallet is short; a click copies the shortage', () => {
    const on = ['vaultCompany'];
    const short = glueAlert({ amount: 1000, at: T0 }, { vaults: on });
    assert.deepEqual(short.rows[0].vaults.map((v) => v.label), ['Company funds']);
    const html = renderPopup(short);
    assert.ok(html.includes('<a class="tssm-btn" href="https://www.torn.com/companies.php#/option=funds" data-action="vault" data-copy="200"'), html);
    assert.ok(html.includes('copies $200'));
    assert.ok(!html.includes('properties.php'), 'no PI vault button');
    assert.deepEqual(glueAlert({ amount: 1000, at: T0 }, { vaults: ['vaultPI'] }).rows[0].vaults, [], 'an old vaultPI name shows nothing');
    for (const vm of [
      glueAlert({ amount: 1200, at: T0 }, { vaults: on }), // enough cash
      glueAlert(null, { vaults: on }), // wallet unknown
      glueAlert({ amount: 1000, at: T0 }), // none enabled
    ]) {
      assert.deepEqual(vm.rows[0].vaults, []);
      assert.ok(!renderPopup(vm).includes('data-action="vault"'));
    }
  });

  test('no wallet: output identical to before', () => {
    const without = buildAlertRows({ alert: { id: 'x', keys: [GLUE] }, items: ITEMS, snapshot: snap({ [GLUE]: { stock: 640, price: 15 } }), bought: 20, now: T0 });
    const withNull = glueAlert(null);
    assert.equal(renderPopup(withNull), renderPopup(without));
    assert.ok(!renderPopup(without).includes('Wallet'));
    assert.equal(withNull.wallet, null);
  });
});

describe('options: wallet', () => {
  const o = { intervalSec: 45, sound: true, notify: false, alertOnLoad: true, paused: false, canNotify: false, useWallet: true };
  test('checkbox shown and checked; enabled when money can be read', () => {
    const html = renderOptions({ ...o, canReadMoney: true });
    assert.ok(/data-name="useWallet" checked>/.test(html));
    assert.ok(html.includes('Show how many you can afford (reads your wallet; needs a Limited key)'));
    assert.ok(!html.includes('disabled'));
    assert.ok(!html.includes('can\u2019t read money'));
    assert.ok(!/data-name="useWallet" checked/.test(renderOptions({ ...o, useWallet: false, canReadMoney: true })));
  });
  test('disabled with a note when the key can\u2019t read money', () => {
    const html = renderOptions({ ...o, canReadMoney: false });
    assert.ok(/data-name="useWallet" checked disabled>/.test(html));
    assert.ok(html.includes('Your key can\u2019t read money'));
  });
});

describe('market value', () => {
  const wl = [{ itemId: 1318, shopId: 113, enabled: true, minStock: 1 }];
  const glueSnap = snap({ [GLUE]: { stock: 640, price: 2500 }, '113:66': { stock: 5, price: 100 } });
  const watched = (market) => buildWatchGroups({ items: ITEMS, watchList: wl, snapshot: glueSnap, query: '', market });

  test('watched rows show the figures; other rows never do', () => {
    const groups = watched({ 1318: { market: 4950, tradable: true }, 66: { market: 9999, tradable: true } });
    const glue = groups[0].rows[0];
    assert.equal(glue.marketText, 'Market $4,950 · +$2,450 each');
    assert.equal(glue.marketLoss, false);
    for (const g of groups.slice(1)) for (const r of g.rows) assert.equal(r.marketText, '', r.key);
    const html = renderWatchList(groups);
    assert.ok(html.includes(' · <span class="tssm-market tssm-gain">Market $4,950 · +$2,450 each</span></span>'));
    assert.equal(html.split('tssm-market').length - 1, 1);
  });

  test('untradable, unknown, option off', () => {
    assert.equal(watched({ 1318: { market: null, tradable: false } })[0].rows[0].marketText, 'Not tradable');
    assert.ok(renderWatchList(watched({ 1318: { market: null, tradable: false } })).includes('<span class="tssm-market">Not tradable</span>'));
    assert.equal(watched({ 1318: { market: null, tradable: true } })[0].rows[0].marketText, '');
    assert.equal(watched({})[0].rows[0].marketText, '');
    assert.equal(watched(null)[0].rows[0].marketText, '');
    assert.ok(!renderWatchList(watched(null)).includes('tssm-market'));
  });

  test('a loss is marked tssm-loss; text is escaped', () => {
    const groups = watched({ 1318: { market: 1000, tradable: true } });
    assert.equal(groups[0].rows[0].marketLoss, true);
    assert.ok(renderWatchList(groups).includes('<span class="tssm-market tssm-loss">Market $1,000 · -$1,500 each</span>'));
    const evil = renderWatchList([{ id: 'watching', title: 'W', rows: [{ ...groups[0].rows[0], marketText: '<b>x</b>' }] }]);
    assert.ok(!evil.includes('<b>'));
    assert.ok(evil.includes('&lt;b&gt;x&lt;/b&gt;'));
  });

  test('popup: Market value line after Price each, only when known', () => {
    const alert = { id: 'x', keys: [GLUE] };
    const vm = buildAlertRows({ alert, items: ITEMS, snapshot: glueSnap, now: T0, market: { 1318: { market: 4950, tradable: true } } });
    const html = renderPopup(vm);
    assert.ok(html.includes('<dt>Price each</dt><dd>$2,500</dd><dt>Market value</dt><dd class="tssm-market tssm-gain">$4,950 (+$2,450 each)</dd>'), html);
    const loss = renderPopup(buildAlertRows({ alert, items: ITEMS, snapshot: glueSnap, now: T0, market: { 1318: { market: 2000, tradable: true } } }));
    assert.ok(loss.includes('<dd class="tssm-market tssm-loss">$2,000 (-$500 each)</dd>'));
    for (const market of [null, {}, { 1318: { market: null, tradable: true } }, { 1318: { market: 4950, tradable: false } }]) {
      assert.ok(!renderPopup(buildAlertRows({ alert, items: ITEMS, snapshot: glueSnap, now: T0, market })).includes('Market value'), JSON.stringify(market));
    }
  });

  test('option and colours', () => {
    assert.ok(renderOptions({ intervalSec: 30, showMarket: true }).includes('data-name="showMarket" checked>Show market value (one API call per hour)'));
    assert.ok(!renderOptions({ intervalSec: 30, showMarket: false }).includes('data-name="showMarket" checked'));
    assert.ok(STYLES.includes('.tssm-gain { color: var(--tssm-ok); }'));
    assert.ok(STYLES.includes('.tssm-loss { color: var(--tssm-warn); }'));
  });
});

describe('travel arrival in the panel and popup', () => {
  const NOW = Date.UTC(2026, 11, 1, 13, 1, 0);
  const status = (away) => buildStatus({ state: { status: 'away', nextCheckAt: away.resumeAt }, now: NOW, leader: true, travel: { away } });
  const yours = (s) => s.rows.find((r) => r[0] === 'Your status')[1];

  test('Your status: flying home or out with the landing time in TCT; abroad; hospital as before', () => {
    const home = { state: 'Traveling', description: 'Traveling from China to Torn', until: NOW + 4 * 60000, resumeAt: NOW + 4 * 60000 + 3000,
      destination: 'Torn', arrivalAt: Date.UTC(2026, 11, 1, 13, 5, 0), preLandingAt: NOW + 3 * 60000 };
    const s = status(home);
    assert.equal(yours(s), 'Traveling to Torn, lands 13:05 TCT (in 4 min)');
    assert.equal(s.pill.title, 'Traveling to Torn, lands 13:05 TCT (in 4 min)');
    assert.equal(s.rows[0][1], 'Not checking: Traveling from China to Torn (shops need status Okay)', 'Torn\'s own description');
    assert.equal(yours(status({ ...home, destination: 'Mexico' })), 'Traveling to Mexico, lands 13:05 TCT (in 4 min)');
    assert.equal(yours(status({ state: 'Abroad', description: 'In Mexico', until: null, resumeAt: NOW + 300000, destination: 'Mexico', arrivalAt: null, preLandingAt: null })), 'Abroad in Mexico');
    assert.equal(yours(status({ state: 'Hospital', description: 'In hospital', until: NOW + 120000, resumeAt: NOW + 300000 })), 'Hospital, ends in 2 min');
    assert.equal(yours(status({ state: 'Jail', description: 'In jail', until: NOW + 3 * 3600000, resumeAt: NOW + 3 * 3600000, recheckAt: NOW + 30 * 60000 })),
      'Jail, ends ' + formatIn(3 * 3600000) + ' (status recheck ' + formatIn(30 * 60000) + ' in case you are out early)');
    assert.equal(yours(status({ state: 'Traveling', description: 'Traveling to Torn', until: null, resumeAt: NOW + 300000 })), 'Traveling', 'no travel data (Public key)');
  });

  test('the destination is escaped', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const s = status({ state: 'Traveling', description: evil, until: null, resumeAt: NOW + 60000, destination: evil, arrivalAt: NOW + 60000, preLandingAt: null });
    for (const html of [renderStatus(s), renderStatusPill(s)]) assert.ok(!html.includes('<img'), html);
  });

  test('popup header: says when you land until you have landed', () => {
    const items = [{ itemId: 1318, name: 'Glue', shopId: 113, shopName: 'Print Store', price: 15 }];
    const snapshot = { fetchedAt: NOW, items: { '113:1318': { stock: 640, price: 15 } } };
    const alert = { id: 'x', at: NOW, keys: ['113:1318'], preLandingAt: NOW + 60000 };
    const before = buildAlertRows({ alert, items, snapshot, now: NOW });
    assert.equal(before.header, '(!) In stock: you land in Torn in 1 min');
    assert.ok(renderPopup(before).includes('<strong>(!) In stock: you land in Torn in 1 min</strong>'));
    assert.equal(buildAlertRows({ alert, items, snapshot, now: NOW + 61000 }).header, '(!) In stock');
    const plain = buildAlertRows({ alert: { ...alert, preLandingAt: undefined }, items, snapshot, now: NOW });
    assert.equal(plain.header, '(!) In stock');
    assert.ok(renderPopup(plain).includes('<strong>(!) In stock</strong>'));
  });

  test('heads-up option: on, off, and disabled with a note when the key can\'t read travel', () => {
    const label = 'Check the shops 1 minute before you land in Torn (one extra call per flight)';
    assert.ok(renderOptions({ intervalSec: 30, landingHeadsUp: true }).includes('data-name="landingHeadsUp" checked>' + label));
    assert.ok(!renderOptions({ intervalSec: 30, landingHeadsUp: false }).includes('data-name="landingHeadsUp" checked'));
    const blocked = renderOptions({ intervalSec: 30, landingHeadsUp: true, canReadTravel: false });
    assert.ok(blocked.includes('data-name="landingHeadsUp" checked disabled>'));
    assert.ok(blocked.includes('Needs a Minimal key or better'));
  });

  test('vault options: off unless set; disabled with a note while the wallet can\'t be read', () => {
    const off = renderOptions({ intervalSec: 30, useWallet: true });
    assert.ok(off.includes('data-name="vaultCompany">Company funds'), off);
    assert.ok(!off.includes('vaultPI') && !off.includes('Private Island'), 'no PI vault option');
    assert.ok(renderOptions({ intervalSec: 30, useWallet: true, vaultCompany: true }).includes('data-name="vaultCompany" checked>'));
    for (const o of [{ useWallet: false }, { useWallet: true, canReadMoney: false }]) {
      const html = renderOptions({ intervalSec: 30, vaultCompany: true, ...o });
      assert.ok(html.includes('data-name="vaultCompany" checked disabled>'), JSON.stringify(o));
      assert.ok(html.includes('Needs &quot;Show how many you can afford&quot; and a Limited key'), JSON.stringify(o));
    }
  });
});
