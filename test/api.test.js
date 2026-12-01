import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient, CITYSHOPS_URL } from '../src/api.js';
import { parseKeyInfo } from '../src/keyinfo.js';
import { RequestError } from '../src/platform.js';
import { loadFixture, keyInfoResponse, FAKE_KEY, FAKE_KEY_2 } from './support/helpers.js';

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

describe('fetchCityShops', () => {
  test('sends the key only in the Authorization header', async () => {
    const request = fakeRequest(ok(loadFixture()));
    const api = createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog });
    const r = await api.fetchCityShops();
    assert.equal(r.ok, true);
    assert.equal(r.parsed.items.size, 110);
    assert.equal(request.calls.length, 1);
    assert.equal(request.calls[0].url, CITYSHOPS_URL);
    assert.ok(!request.calls[0].url.includes(FAKE_KEY));
    assert.deepEqual(request.calls[0].headers, { Authorization: 'ApiKey ' + FAKE_KEY });
  });

  test('uses the current key on every call', async () => {
    let key = FAKE_KEY;
    const request = fakeRequest(ok(loadFixture()));
    const api = createApiClient({ request, getKey: () => key, log: quietLog });
    await api.fetchCityShops();
    key = FAKE_KEY_2;
    await api.fetchCityShops();
    assert.equal(request.calls[1].headers.Authorization, 'ApiKey ' + FAKE_KEY_2);
  });

  test('no key: no request at all', async () => {
    const request = fakeRequest(ok(loadFixture()));
    const r = await createApiClient({ request, getKey: () => '', log: quietLog }).fetchCityShops();
    assert.deepEqual(r, { ok: false, error: { code: 1, kind: 'no-key', message: 'No API key set' } });
    assert.equal(request.calls.length, 0);
  });

  test('Torn error with HTTP 200 is returned with its code', async () => {
    const request = fakeRequest(ok({ error: { code: 2, error: 'Incorrect key' } }));
    const r = await createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog }).fetchCityShops();
    assert.deepEqual(r, { ok: false, error: { code: 2, message: 'Incorrect key', kind: 'api' } });
  });

  test('network error, timeout, invalid JSON and odd shapes have no code', async () => {
    const cases = [
      [new RequestError('Network error', 'network'), 'network'],
      [new RequestError('Request timed out', 'timeout'), 'timeout'],
      [new Error('plain'), 'network'],
      [{ status: 502, text: '<html>Bad gateway</html>' }, 'invalid-json'],
      [ok({ something: 'else' }), 'invalid-response'],
    ];
    for (const [resp, kind] of cases) {
      const r = await createApiClient({ request: fakeRequest(resp), getKey: () => FAKE_KEY, log: quietLog }).fetchCityShops();
      assert.equal(r.ok, false);
      assert.equal(r.error.code, null);
      assert.equal(r.error.kind, kind);
    }
  });

  test('log lines never contain the key', async () => {
    const lines = [];
    const sink = { log: (s) => lines.push(s), warn: (s) => lines.push(s), error: (s) => lines.push(s) };
    const { createLogger } = await import('../src/core.js');
    const request = fakeRequest(new RequestError('failed for ApiKey ' + FAKE_KEY, 'network'));
    await createApiClient({ request, getKey: () => FAKE_KEY, log: createLogger(() => FAKE_KEY, sink) }).fetchCityShops();
    assert.ok(lines.length > 0);
    for (const l of lines) assert.ok(!l.includes(FAKE_KEY), l);
  });
});

describe('testKey', () => {
  test('bad format: no call is made', async () => {
    const request = fakeRequest(ok(loadFixture()));
    const api = createApiClient({ request, getKey: () => '', log: quietLog });
    assert.deepEqual(await api.testKey('too-short'), { ok: false, reason: 'format' });
    assert.equal(request.calls.length, 0);
  });

  test('good key: exactly one key info call with the candidate key, which returns the info', async () => {
    const request = fakeRequest(ok(keyInfoResponse('Public Only')));
    const api = createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog });
    assert.deepEqual(await api.testKey(FAKE_KEY_2), { ok: true, info: parseKeyInfo(keyInfoResponse('Public Only')).info });
    assert.deepEqual(request.calls, [{ url: 'https://api.torn.com/v2/key/info', headers: { Authorization: 'ApiKey ' + FAKE_KEY_2 } }]);
  });

  test('code 2 means rejected; 16 means unusable; others are errors', async () => {
    const run = async (code) =>
      createApiClient({ request: fakeRequest(ok({ error: { code, error: 'x' } })), getKey: () => '', log: quietLog }).testKey(FAKE_KEY);
    assert.equal((await run(2)).reason, 'rejected');
    assert.equal((await run(16)).reason, 'unusable');
    assert.equal((await run(5)).reason, 'error');
    const net = await createApiClient({ request: fakeRequest(new RequestError('down', 'network')), getKey: () => '', log: quietLog }).testKey(FAKE_KEY);
    assert.equal(net.reason, 'error');
  });
});

describe('fetchStatus', () => {
  const status = { description: 'Traveling to Mexico', details: null, state: 'Traveling', color: 'blue', until: 1795000000, plane_image_type: 'airliner' };

  test('calls /v2/user/basic with the key only in the Authorization header', async () => {
    const request = fakeRequest(ok({ profile: { id: 1, name: 'x', level: 1, gender: 'Male', status } }));
    const api = createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog });
    const r = await api.fetchStatus();
    assert.deepEqual(r, { ok: true, status: { state: 'Traveling', description: 'Traveling to Mexico', until: 1795000000 }, extra: { wallet: null, travel: null } });
    assert.deepEqual(request.calls, [{ url: 'https://api.torn.com/v2/user/basic', headers: { Authorization: 'ApiKey ' + FAKE_KEY } }]);
  });

  test('with extras: one combined call; only the wallet comes back from money', async () => {
    const request = fakeRequest(ok({ profile: { id: 1, name: 'x', level: 1, gender: 'Male', status }, money: { points: 3, wallet: 1234, vault: 9, cayman_bank: 5 } }));
    const api = createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog });
    const r = await api.fetchStatus(['money']);
    assert.deepEqual(r.extra, { wallet: 1234, travel: null });
    assert.deepEqual(request.calls, [{ url: 'https://api.torn.com/v2/user?selections=basic,money', headers: { Authorization: 'ApiKey ' + FAKE_KEY } }]);
  });

  test('no key: no request at all', async () => {
    const request = fakeRequest(ok({}));
    const api = createApiClient({ request, getKey: () => '', log: quietLog });
    assert.equal((await api.fetchStatus()).error.kind, 'no-key');
    assert.equal(request.calls.length, 0);
  });

  test('Torn error, odd shape and network error', async () => {
    const request = fakeRequest(
      ok({ error: { code: 16, error: 'Access level of this key is not high enough' } }),
      ok({ profile: {} }),
      new RequestError('Network error', 'network'),
    );
    const api = createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog });
    assert.deepEqual((await api.fetchStatus()).error, { code: 16, message: 'Access level of this key is not high enough', kind: 'api' });
    assert.equal((await api.fetchStatus()).error.kind, 'invalid-response');
    assert.equal((await api.fetchStatus()).error.kind, 'network');
  });
});

describe('fetchKeyInfo', () => {
  test('calls /v2/key/info with the key only in the Authorization header', async () => {
    const request = fakeRequest(ok(keyInfoResponse('Full Access')));
    const r = await createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog }).fetchKeyInfo();
    assert.equal(r.ok, true);
    assert.equal(r.info.type, 'Full Access');
    assert.deepEqual(request.calls, [{ url: 'https://api.torn.com/v2/key/info', headers: { Authorization: 'ApiKey ' + FAKE_KEY } }]);
  });

  test('no key, Torn error, odd shape and network error', async () => {
    const none = fakeRequest(ok({}));
    assert.equal((await createApiClient({ request: none, getKey: () => '', log: quietLog }).fetchKeyInfo()).error.kind, 'no-key');
    assert.equal(none.calls.length, 0);
    const request = fakeRequest(
      ok({ error: { code: 2, error: 'Incorrect key' } }),
      ok({ something: 'else' }),
      new RequestError('Network error', 'network'),
    );
    const api = createApiClient({ request, getKey: () => FAKE_KEY, log: quietLog });
    assert.deepEqual((await api.fetchKeyInfo()).error, { code: 2, message: 'Incorrect key', kind: 'api' });
    assert.equal((await api.fetchKeyInfo()).error.kind, 'invalid-response');
    assert.equal((await api.fetchKeyInfo()).error.kind, 'network');
  });
});

test('no-network guard is active in tests', () => {
  assert.throws(() => fetch('https://api.torn.com/'), /blocked in tests/);
});
