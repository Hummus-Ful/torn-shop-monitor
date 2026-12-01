import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseKeyInfo, capabilities, describeAccess, createKeyInfoTracker,
  KEY_INFO_MAX_AGE_MS, KEY_INFO_RETRY_MIN_MS,
} from '../src/keyinfo.js';
import { keyTag } from '../src/core.js';
import { FakeClock, keyInfoResponse, FAKE_KEY, FAKE_KEY_2 } from './support/helpers.js';

const parsed = (type, extra) => parseKeyInfo(keyInfoResponse(type, extra)).info;

describe('parseKeyInfo', () => {
  test('reduces a full response; info.user is not copied', () => {
    const json = keyInfoResponse('Custom', {
      user: ['basic', 'log'],
      custom: true,
      available: [{ category_id: 1, log_ids: [4200, 4201] }, { category_id: 2, log_ids: [105, 'x'] }],
    });
    assert.deepEqual(parseKeyInfo(json), {
      ok: true,
      info: {
        type: 'Custom',
        level: 0,
        selections: { user: ['basic', 'log'], torn: ['cityshops', 'items', 'timestamp'], market: ['itemmarket'] },
        selectionsKnown: true,
        log: { custom: true, ids: [4200, 4201, 105] },
      },
    });
    const text = JSON.stringify(parseKeyInfo(json));
    assert.ok(!text.includes('1234567') && !text.includes('faction') && !text.includes('company'));
  });

  test('missing parts become unknown, never an exception', () => {
    assert.deepEqual(parseKeyInfo({ info: { access: {} } }).info, {
      type: 'Unknown',
      level: null,
      selections: { user: [], torn: [], market: [] },
      selectionsKnown: false,
      log: { custom: false, ids: [] },
    });
  });

  test('Torn errors keep their code; malformed responses have none', () => {
    assert.deepEqual(parseKeyInfo({ error: { code: 2, error: 'Incorrect key' } }), { ok: false, error: { code: 2, message: 'Incorrect key' } });
    for (const bad of [null, 'text', {}, { info: null }, { info: {} }, []]) {
      const r = parseKeyInfo(bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.equal(r.error.code, null);
    }
  });
});

describe('capabilities', () => {
  const byType = (type) => capabilities({ type, selectionsKnown: false });
  const caps = (log, status, money, travel, items, timestamp) => ({ known: true, log, status, money, travel, items, timestamp });

  test('without selection lists, the type decides', () => {
    assert.deepEqual(byType('Public Only'), caps(false, true, false, false, true, true));
    assert.deepEqual(byType('Minimal Access'), caps(false, true, false, true, true, true));
    assert.deepEqual(byType('Limited Access'), caps(false, true, true, true, true, true));
    assert.deepEqual(byType('Full Access'), caps(true, true, true, true, true, true));
    for (const type of ['Custom', 'Unknown', 'Something new', 'toString']) {
      assert.deepEqual(byType(type), caps(true, true, true, true, true, true), type);
    }
  });

  test('selection lists win over the type', () => {
    const c = capabilities(parsed('Full Access', { user: ['money'], torn: ['items'] }));
    assert.deepEqual(c, caps(false, false, true, false, true, false));
  });

  test('custom log permissions must include log type 4200', () => {
    const custom = (ids) => capabilities(parsed('Custom', { user: ['basic', 'log'], custom: true, available: [{ category_id: 1, log_ids: ids }] }));
    assert.equal(custom([4200]).log, true);
    assert.equal(custom([105]).log, false);
  });

  test('not read yet: everything is tried', () => {
    assert.deepEqual(capabilities(null), { known: false, log: true, status: true, money: true, travel: true, items: true, timestamp: true });
  });
});

describe('describeAccess', () => {
  test('exact wording', () => {
    assert.equal(describeAccess(parsed('Full Access')), 'Full Access: stock alerts, travel pause and purchase counting');
    assert.equal(describeAccess(parsed('Public Only')), 'Public Only: stock alerts and travel pause. Purchase counting needs a Full Access key');
    assert.equal(describeAccess(parsed('Custom', { user: ['money'] })), 'Custom: stock alerts. Purchase counting needs a Full Access key');
    assert.equal(describeAccess(null), 'not checked yet');
  });
});

describe('keyTag', () => {
  test('stable, 8 hex characters, different per key, never shows the key', () => {
    assert.equal(keyTag(FAKE_KEY), keyTag(FAKE_KEY));
    assert.match(keyTag(FAKE_KEY), /^[0-9a-f]{8}$/);
    assert.notEqual(keyTag(FAKE_KEY), keyTag(FAKE_KEY_2));
    assert.ok(!keyTag(FAKE_KEY).includes(FAKE_KEY));
    assert.ok(!keyTag(FAKE_KEY).includes(FAKE_KEY.slice(0, 4)));
    assert.equal(keyTag('a'), 'e40c292c', 'FNV-1a 32-bit');
  });
});

describe('tracker', () => {
  function setup() {
    const store = new Map();
    const writes = [];
    const world = { key: FAKE_KEY, reply: () => ({ ok: true, info: parsed('Public Only') }), calls: 0 };
    const clock = new FakeClock();
    const tracker = createKeyInfoTracker({
      settings: {
        get: (k, d) => (store.has(k) ? structuredClone(store.get(k)) : d),
        set: (k, v) => {
          writes.push(JSON.stringify([k, v]));
          store.set(k, structuredClone(v));
        },
      },
      api: {
        fetchKeyInfo: async () => {
          world.calls++;
          return world.reply();
        },
      },
      clock,
      getKey: () => world.key,
    });
    return { world, clock, tracker, store, writes };
  }
  const failure = (code, message = 'x') => () => ({ ok: false, error: { code, message } });

  test('due at start, again after 24 h, and at once for another key', async () => {
    const { world, clock, tracker } = setup();
    assert.equal(tracker.isDue(clock.now()), true);
    assert.equal(tracker.get(), null);
    assert.equal(tracker.capabilities().known, false);
    assert.equal(await tracker.read(), 'read');
    assert.equal(tracker.get().type, 'Public Only');
    assert.equal(tracker.capabilities().log, false);
    assert.equal(tracker.isDue(clock.now()), false);
    await clock.advance(KEY_INFO_MAX_AGE_MS - 1);
    assert.equal(tracker.isDue(clock.now()), false);
    await clock.advance(1);
    assert.equal(tracker.isDue(clock.now()), true);
    await tracker.read();
    world.key = FAKE_KEY_2;
    assert.equal(tracker.isDue(clock.now()), true);
    assert.equal(tracker.get(), null, 'the other key\'s info is not used');
    assert.equal(tracker.last().type, 'Public Only');
  });

  test('no key: never due', () => {
    const { world, clock, tracker } = setup();
    world.key = '';
    assert.equal(tracker.isDue(clock.now()), false);
  });

  test('a failed read waits at least 5 minutes and keeps the old info', async () => {
    const { world, clock, tracker } = setup();
    await tracker.read();
    await clock.advance(KEY_INFO_MAX_AGE_MS);
    world.reply = failure(null, 'Network error');
    assert.equal(await tracker.read(), 'failed');
    assert.equal(tracker.get().type, 'Public Only');
    assert.equal(tracker.lastError().message, 'Network error');
    await clock.advance(KEY_INFO_RETRY_MIN_MS - 1);
    assert.equal(tracker.isDue(clock.now()), false);
    await clock.advance(1);
    assert.equal(tracker.isDue(clock.now()), true);
    world.reply = () => {
      throw new Error('offline');
    };
    assert.equal(await tracker.read(), 'failed', 'an exception is a failed read');
  });

  test('a new key is not held back by the old key\'s wait', async () => {
    const { world, clock, tracker } = setup();
    world.reply = failure(null);
    await tracker.read();
    assert.equal(tracker.isDue(clock.now()), false);
    world.key = FAKE_KEY_2;
    assert.equal(tracker.isDue(clock.now()), true);
    assert.equal(tracker.lastError(), null);
  });

  test('reset: try again at once', async () => {
    const { world, clock, tracker } = setup();
    world.reply = failure(null);
    await tracker.read();
    tracker.reset();
    assert.equal(tracker.isDue(clock.now()), true);
  });

  test('code 1 or 2: rejected, no retry until reset or another key', async () => {
    for (const code of [1, 2]) {
      const { world, clock, tracker, store } = setup();
      world.reply = failure(code, 'Incorrect key');
      assert.equal(await tracker.read(), 'rejected');
      assert.equal(store.get('keyInfo').nextTryAt, null);
      assert.equal(store.get('keyInfo').info, null);
      assert.equal(tracker.lastError().message, 'Incorrect key');
      await clock.advance(2 * KEY_INFO_MAX_AGE_MS);
      assert.equal(tracker.isDue(clock.now()), false);
      tracker.reset();
      assert.equal(tracker.isDue(clock.now()), true);
    }
  });

  test('remember stores a result from elsewhere (the key test on Save)', () => {
    const { clock, tracker } = setup();
    tracker.remember(parsed('Full Access'), FAKE_KEY, clock.now());
    assert.equal(tracker.get().type, 'Full Access');
    assert.equal(tracker.isDue(clock.now()), false);
  });

  test('an answer that arrives after the key changed is dropped', async () => {
    const { world, tracker, writes } = setup();
    world.reply = () => {
      world.key = FAKE_KEY_2;
      return { ok: true, info: parsed('Full Access') };
    };
    assert.equal(await tracker.read(), 'failed');
    assert.equal(writes.length, 0);
  });

  test('nothing stored ever contains the key', async () => {
    const { world, clock, tracker, writes } = setup();
    await tracker.read();
    await clock.advance(KEY_INFO_MAX_AGE_MS);
    world.reply = failure(null, 'failed for ApiKey ' + FAKE_KEY);
    await tracker.read();
    world.reply = failure(2, 'bad key ' + FAKE_KEY);
    await tracker.read();
    tracker.reset();
    assert.ok(writes.length >= 4);
    for (const w of writes) assert.ok(!w.includes(FAKE_KEY), w);
  });
});
