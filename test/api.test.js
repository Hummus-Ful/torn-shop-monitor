import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient, CITYSHOPS_URL } from '../src/api.js';
import { parseKeyInfo } from '../src/keyinfo.js';
import { logUrl } from '../src/purchases.js';
import { RequestError } from '../src/platform.js';
import { loadFixture, loadLogFixture, keyInfoResponse, FAKE_KEY, FAKE_KEY_2 } from './support/helpers.js';

// Fake request function: records calls, answers with the given responses in order.
function fakeRequest(...responses) {
  const calls = [];
  const fn = async (url, headers) => {
    calls.push({ url, headers });
    const r = responses.length > 1 ? responses.shift() : responses[0];
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r() : r;
  };
  fn.calls = calls;
  return fn;
}

const ok = (json) => ({ status: 200, text: JSON.stringify(json) });
const quietLog = { info() {}, warn() {}, error() {} };
const client = (request, key = FAKE_KEY) => createApiClient({ request, getKey: () => key, log: quietLog });
const EVENING = Date.UTC(2026, 10, 27, 20, 0, 0);
const status = { description: 'Traveling to Mexico', details: null, state: 'Traveling', color: 'blue', until: 1795000000, plane_image_type: 'airliner' };

// Every endpoint goes through the same request path; each entry is one endpoint with a good
// answer, what it should return, and a body of the wrong shape.
const ENDPOINTS = [
  {
    name: 'fetchCityShops',
    call: (api) => api.fetchCityShops(),
    url: CITYSHOPS_URL,
    good: () => loadFixture(),
    check: (r) => assert.equal(r.parsed.items.size, 110),
    odd: { something: 'else' },
  },
  {
    name: 'fetchPurchaseLog',
    call: (api) => api.fetchPurchaseLog(EVENING),
    url: logUrl(EVENING),
    good: () => loadLogFixture(),
    check: (r) => assert.equal(r.entries.length, 5),
    odd: { log: {} },
  },
  {
    name: 'fetchStatus',
    call: (api) => api.fetchStatus(),
    url: 'https://api.torn.com/v2/user/basic',
    good: () => ({ profile: { id: 1, name: 'x', level: 1, gender: 'Male', status } }),
    check: (r) => assert.deepEqual(r, { ok: true, status: { state: 'Traveling', description: 'Traveling to Mexico', until: 1795000000 }, extra: { wallet: null, travel: null } }),
    odd: { profile: {} },
  },
  {
    name: 'fetchKeyInfo',
    call: (api) => api.fetchKeyInfo(),
    url: 'https://api.torn.com/v2/key/info',
    good: () => keyInfoResponse('Full Access'),
    check: (r) => assert.equal(r.info.type, 'Full Access'),
    odd: { something: 'else' },
  },
  {
    name: 'fetchItemValues',
    call: (api) => api.fetchItemValues([1318, 3]),
    url: 'https://api.torn.com/v2/torn/3,1318/items',
    good: () => ({ items: [{ id: 3, is_tradable: true, value: { market_price: 100 } }, { id: 1318, is_tradable: true, value: { market_price: 4950 } }] }),
    check: (r) => assert.equal(r.values[1318].market, 4950),
    odd: { items: 'no' },
  },
];

describe('every endpoint', () => {
  test('one call to its URL, the key only in the Authorization header', async () => {
    for (const e of ENDPOINTS) {
      const request = fakeRequest(ok(e.good()));
      const r = await e.call(client(request));
      assert.equal(r.ok, true, e.name);
      e.check(r);
      assert.deepEqual(request.calls, [{ url: e.url, headers: { Authorization: 'ApiKey ' + FAKE_KEY } }], e.name);
      assert.ok(!request.calls[0].url.includes(FAKE_KEY), e.name);
    }
  });

  test('no key: no request at all', async () => {
    for (const e of ENDPOINTS) {
      const request = fakeRequest(ok(e.good()));
      const r = await e.call(client(request, ''));
      assert.deepEqual(r, { ok: false, error: { code: 1, kind: 'no-key', message: 'No API key set' } }, e.name);
      assert.equal(request.calls.length, 0, e.name);
    }
  });

  test('a Torn error (HTTP 200) keeps its code; network, timeout, invalid JSON and odd shapes have none', async () => {
    for (const e of ENDPOINTS) {
      const torn = await e.call(client(fakeRequest(ok({ error: { code: 2, error: 'Incorrect key' } }))));
      assert.deepEqual(torn, { ok: false, error: { code: 2, message: 'Incorrect key', kind: 'api' } }, e.name);
      const cases = [
        [new RequestError('Network error', 'network'), 'network'],
        [new RequestError('Request timed out', 'timeout'), 'timeout'],
        [new Error('plain'), 'network'],
        [{ status: 502, text: '<html>Bad gateway</html>' }, 'invalid-json'],
        [ok(e.odd), 'invalid-response'],
      ];
      for (const [resp, kind] of cases) {
        const r = await e.call(client(fakeRequest(resp)));
        assert.equal(r.ok, false, e.name + ' ' + kind);
        assert.equal(r.error.code, null, e.name + ' ' + kind);
        assert.equal(r.error.kind, kind, e.name + ' ' + kind);
      }
    }
  });
});

describe('fetchCityShops', () => {
  test('uses the current key on every call', async () => {
    let key = FAKE_KEY;
    const request = fakeRequest(ok(loadFixture()));
    const api = createApiClient({ request, getKey: () => key, log: quietLog });
    await api.fetchCityShops();
    key = FAKE_KEY_2;
    await api.fetchCityShops();
    assert.equal(request.calls[1].headers.Authorization, 'ApiKey ' + FAKE_KEY_2);
  });
});

describe('fetchStatus', () => {
  test('with extras: one combined call; only the wallet comes back from money', async () => {
    const request = fakeRequest(ok({ profile: { id: 1, name: 'x', level: 1, gender: 'Male', status }, money: { points: 3, wallet: 1234, vault: 9, cayman_bank: 5 } }));
    const r = await client(request).fetchStatus(['money']);
    assert.deepEqual(r.extra, { wallet: 1234, travel: null });
    assert.deepEqual(request.calls, [{ url: 'https://api.torn.com/v2/user?selections=basic,money', headers: { Authorization: 'ApiKey ' + FAKE_KEY } }]);
  });
});

describe('testKey', () => {
  test('bad format: no call is made', async () => {
    const request = fakeRequest(ok(loadFixture()));
    assert.deepEqual(await client(request, '').testKey('too-short'), { ok: false, reason: 'format' });
    assert.equal(request.calls.length, 0);
  });

  test('good key: exactly one key info call with the candidate key, which returns the info', async () => {
    const request = fakeRequest(ok(keyInfoResponse('Public Only')));
    assert.deepEqual(await client(request).testKey(FAKE_KEY_2), { ok: true, info: parseKeyInfo(keyInfoResponse('Public Only')).info });
    assert.deepEqual(request.calls, [{ url: 'https://api.torn.com/v2/key/info', headers: { Authorization: 'ApiKey ' + FAKE_KEY_2 } }]);
  });

  test('code 2 means rejected; 16 means unusable; others are errors', async () => {
    const run = async (code) => client(fakeRequest(ok({ error: { code, error: 'x' } })), '').testKey(FAKE_KEY);
    assert.equal((await run(2)).reason, 'rejected');
    assert.equal((await run(16)).reason, 'unusable');
    assert.equal((await run(5)).reason, 'error');
    const net = await client(fakeRequest(new RequestError('down', 'network')), '').testKey(FAKE_KEY);
    assert.equal(net.reason, 'error');
  });
});

test('no-network guard is active in tests', () => {
  assert.throws(() => fetch('https://api.torn.com/'), /blocked in tests/);
});
