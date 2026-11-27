import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { createPlatform, detectPlatform, pdaKeyFrom, REQUEST_TIMEOUT_MS } from '../src/platform.js';
import { FakeStorage, FakeClock, FAKE_KEY, readSource } from './support/helpers.js';

const URL_OK = 'https://api.torn.com/v2/torn/cityshops';

function gmEnv() {
  const values = new Map();
  const calls = [];
  return {
    calls,
    values,
    env: {
      window: {},
      localStorage: new FakeStorage(),
      sessionStorage: new FakeStorage(),
      GM_getValue: (k, d) => (values.has(k) ? values.get(k) : d),
      GM_setValue: (k, v) => values.set(k, v),
      GM_xmlhttpRequest: (opts) => calls.push(opts),
    },
  };
}

function pdaEnv(pdaKey, httpGet) {
  const calls = [];
  return {
    calls,
    env: {
      window: {
        PDA_httpGet: (url, headers) => {
          calls.push({ url, headers });
          return httpGet(url, headers);
        },
      },
      localStorage: new FakeStorage(),
      sessionStorage: new FakeStorage(),
      pdaKey,
    },
  };
}

describe('detection', () => {
  test('Torn PDA wins over GM, GM over nothing', () => {
    assert.equal(detectPlatform({ window: { PDA_httpGet() {} }, GM_xmlhttpRequest() {} }), 'pda');
    assert.equal(detectPlatform({ window: {}, GM_xmlhttpRequest() {} }), 'gm');
    assert.equal(detectPlatform({ window: {} }), 'none');
  });

  test('PDA key placeholder: unfilled counts as no key', () => {
    assert.equal(pdaKeyFrom('#' + '##PDA-APIKEY###'), '');
    assert.equal(pdaKeyFrom(''), '');
    assert.equal(pdaKeyFrom(FAKE_KEY), FAKE_KEY);
  });

  test('the PDA placeholder appears exactly once in all source files', () => {
    const placeholder = '#'.repeat(3) + 'PDA-APIKEY' + '#'.repeat(3);
    const files = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js'));
    const count = files.reduce((n, f) => n + readSource('src/' + f).split(placeholder).length - 1, 0);
    assert.equal(count, 1);
  });
});

describe('Tampermonkey / Violentmonkey', () => {
  test('request: GM_xmlhttpRequest with header, timeout, no cookies', async () => {
    const { env, calls } = gmEnv();
    const p = createPlatform(env);
    assert.equal(p.kind, 'gm');
    const pending = p.request(URL_OK, { Authorization: 'ApiKey ' + FAKE_KEY });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, URL_OK);
    assert.equal(calls[0].timeout, REQUEST_TIMEOUT_MS);
    assert.equal(calls[0].anonymous, true);
    assert.deepEqual(calls[0].headers, { Authorization: 'ApiKey ' + FAKE_KEY });
    calls[0].onload({ status: 200, responseText: '{"a":1}' });
    assert.deepEqual(await pending, { status: 200, text: '{"a":1}' });
  });

  test('request: error and timeout reject with a kind', async () => {
    const { env, calls } = gmEnv();
    const p = createPlatform(env);
    const a = p.request(URL_OK, {});
    calls[0].onerror({});
    await assert.rejects(a, { kind: 'network' });
    const b = p.request(URL_OK, {});
    calls[1].ontimeout();
    await assert.rejects(b, { kind: 'timeout' });
  });

  test('key stored with GM_setValue, never in localStorage', () => {
    const { env, values } = gmEnv();
    const p = createPlatform(env);
    assert.equal(p.key.source, 'gm');
    assert.equal(p.key.get(), '');
    p.key.set(FAKE_KEY);
    assert.equal(values.get('apiKey'), FAKE_KEY);
    assert.equal(p.key.get(), FAKE_KEY);
    assert.ok(!env.localStorage.dump().includes(FAKE_KEY));
    assert.ok(!env.sessionStorage.dump().includes(FAKE_KEY));
    p.key.remove();
    assert.equal(p.key.get(), '');
  });

  test('settings go to GM storage', () => {
    const { env, values } = gmEnv();
    const p = createPlatform(env);
    p.settings.set('watchList', [{ itemId: 1318, shopId: 113, enabled: true }]);
    assert.deepEqual(values.get('watchList'), [{ itemId: 1318, shopId: 113, enabled: true }]);
    assert.equal(p.settings.get('missing', 7), 7);
  });
});

describe('Torn PDA', () => {
  test('request: PDA_httpGet with headers', async () => {
    const { env, calls } = pdaEnv(FAKE_KEY, async () => ({ status: 200, responseText: '{}' }));
    const p = createPlatform(env);
    assert.equal(p.kind, 'pda');
    assert.deepEqual(await p.request(URL_OK, { Authorization: 'ApiKey ' + FAKE_KEY }), { status: 200, text: '{}' });
    assert.deepEqual(calls, [{ url: URL_OK, headers: { Authorization: 'ApiKey ' + FAKE_KEY } }]);
  });

  test('request: times out after 15 s', async () => {
    const clock = new FakeClock();
    const { env } = pdaEnv(FAKE_KEY, () => new Promise(() => {}));
    env.setTimeout = clock.setTimeout.bind(clock);
    env.clearTimeout = clock.clearTimeout.bind(clock);
    const pending = createPlatform(env).request(URL_OK, {});
    await clock.advance(REQUEST_TIMEOUT_MS);
    await assert.rejects(pending, { kind: 'timeout' });
  });

  test('request: thrown or rejected PDA_httpGet becomes a network error', async () => {
    const { env } = pdaEnv(FAKE_KEY, () => {
      throw new Error('boom');
    });
    await assert.rejects(createPlatform(env).request(URL_OK, {}), { kind: 'network', message: 'boom' });
  });

  test('key comes from PDA and cannot be edited', () => {
    const p = createPlatform(pdaEnv(FAKE_KEY, async () => ({})).env);
    assert.equal(p.key.source, 'pda');
    assert.equal(p.key.get(), FAKE_KEY);
    assert.equal(p.key.editable, false);
    assert.throws(() => p.key.set('x'));
  });

  test('unfilled placeholder gives no key and a warning', () => {
    const p = createPlatform(pdaEnv(undefined, async () => ({})).env);
    assert.equal(p.key.get(), '');
    assert.ok(p.key.warning);
  });

  test('settings go to localStorage with the tssm. prefix', () => {
    const { env } = pdaEnv(FAKE_KEY, async () => ({}));
    const p = createPlatform(env);
    p.settings.set('interval', 45);
    assert.equal(env.localStorage.getItem('tssm.interval'), '45');
    assert.equal(p.settings.get('interval', 30), 45);
    env.localStorage.setItem('tssm.bad', '{not json');
    assert.equal(p.settings.get('bad', 'fallback'), 'fallback');
  });
});

describe('notification and menu', () => {
  test('GM_notification and GM_registerMenuCommand are used when granted', () => {
    const shown = [];
    const menus = [];
    const { env } = gmEnv();
    env.GM_notification = (o) => shown.push(o);
    env.GM_registerMenuCommand = (name, fn) => menus.push({ name, fn });
    const p = createPlatform(env);
    const onClick = () => {};
    p.notify({ title: 'T', text: 'x', onClick });
    assert.deepEqual(shown, [{ title: 'T', text: 'x', timeout: 30000, onclick: onClick }]);
    p.registerMenu('Open', () => {});
    assert.equal(menus[0].name, 'Open');
  });

  test('not available on Torn PDA or without grants', () => {
    const p = createPlatform(pdaEnv(FAKE_KEY, async () => ({})).env);
    assert.equal(p.notify, null);
    assert.equal(p.registerMenu, null);
  });

  test('Torn PDA with GMforPDA stand-ins: still PDA, no notify or menu, no GM storage', () => {
    const gm = new Map();
    const { env } = pdaEnv(FAKE_KEY, async () => ({}));
    env.GM_notification = () => assert.fail('GMforPDA notification is a blocking confirm()');
    env.GM_registerMenuCommand = () => assert.fail('no menu on PDA');
    env.GM_xmlhttpRequest = () => assert.fail('requests go through PDA_httpGet');
    env.GM_getValue = (k, d) => (gm.has(k) ? gm.get(k) : d);
    env.GM_setValue = (k, v) => gm.set(k, v);
    const p = createPlatform(env);
    assert.equal(p.kind, 'pda');
    assert.equal(p.notify, null);
    assert.equal(p.registerMenu, null);
    assert.equal(p.key.source, 'pda');
    assert.equal(p.key.get(), FAKE_KEY);
    p.settings.set('sound', false);
    assert.equal(env.localStorage.getItem('tssm.sound'), 'false');
    assert.equal(gm.size, 0);
  });
});

describe('fallback (no userscript manager)', () => {
  const env = () => ({ window: {}, localStorage: new FakeStorage(), sessionStorage: new FakeStorage() });

  test('key goes to sessionStorage with a warning', () => {
    const e = env();
    const p = createPlatform(e);
    assert.equal(p.kind, 'none');
    assert.equal(p.key.persistent, false);
    assert.ok(p.key.warning);
    p.key.set(FAKE_KEY);
    assert.equal(p.key.get(), FAKE_KEY);
    assert.equal(e.localStorage.dump(), '');
    p.key.remove();
    assert.equal(p.key.get(), '');
  });

  test('requests are refused instead of using the page fetch', async () => {
    await assert.rejects(createPlatform(env()).request(URL_OK, {}), { kind: 'no-transport' });
  });
});

test('requests to anything but api.torn.com are refused on every platform', async () => {
  const { env, calls } = gmEnv();
  const p = createPlatform(env);
  for (const bad of ['https://evil.example/', 'http://api.torn.com/v2', 'https://api.torn.com.evil.example/', 'https://www.torn.com/']) {
    await assert.rejects(p.request(bad, {}), { kind: 'blocked' });
  }
  assert.equal(calls.length, 0);
});
