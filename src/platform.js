// Platform layer: hides the differences between Torn PDA and Tampermonkey/Violentmonkey.
// Everything it touches comes in through `env`, so tests pass fakes and nothing global is used.
//
// env = {
//   window,                       // page window (Torn PDA puts PDA_httpGet on it)
//   GM_xmlhttpRequest, GM_getValue, GM_setValue,   // undefined when not granted
//   GM_notification, GM_registerMenuCommand,
//   localStorage, sessionStorage,
//   pdaKey,                       // defaults to the PDA placeholder below
//   setTimeout, clearTimeout,     // default to the global ones
// }

// Torn PDA replaces this exact text with the user's PDA key when it injects the script.
// Do not write the placeholder anywhere else in the code: PDA would replace that copy too.
const PDA_KEY_PLACEHOLDER = '###PDA-APIKEY###';

export const STORAGE_PREFIX = 'tssm.';
export const REQUEST_TIMEOUT_MS = 15000;
export const API_ORIGIN = 'https://api.torn.com/';
const KEY_NAME = 'apiKey';

export class RequestError extends Error {
  constructor(message, kind) {
    super(message);
    this.name = 'RequestError';
    this.kind = kind; // 'network' | 'timeout' | 'blocked' | 'no-transport'
  }
}

export function detectPlatform(env) {
  if (env.window && typeof env.window.PDA_httpGet === 'function') return 'pda';
  if (typeof env.GM_xmlhttpRequest === 'function') return 'gm';
  return 'none';
}

// True when PDA has filled in the placeholder (it no longer starts with '#').
export function pdaKeyFrom(value) {
  return typeof value === 'string' && value.length > 0 && value.charAt(0) !== '#' ? value : '';
}

function jsonStorage(store, prefix) {
  return {
    get(name, fallback) {
      try {
        const raw = store ? store.getItem(prefix + name) : null;
        return raw === null || raw === undefined ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(name, value) {
      if (store) store.setItem(prefix + name, JSON.stringify(value));
    },
    remove(name) {
      if (store) store.removeItem(prefix + name);
    },
  };
}

function gmStorage(env) {
  return {
    get(name, fallback) {
      const v = env.GM_getValue(name, undefined);
      return v === undefined ? fallback : v;
    },
    set(name, value) {
      env.GM_setValue(name, value);
    },
    remove(name) {
      // GM_deleteValue is not granted; an empty value counts as "not set".
      env.GM_setValue(name, undefined);
    },
  };
}

export function createPlatform(env) {
  const kind = detectPlatform(env);
  const setT = env.setTimeout || globalThis.setTimeout;
  const clearT = env.clearTimeout || globalThis.clearTimeout;
  const hasGmStorage = typeof env.GM_getValue === 'function' && typeof env.GM_setValue === 'function';

  // Settings (watch list, options). Per device, not secret.
  const settings = kind === 'gm' && hasGmStorage ? gmStorage(env) : jsonStorage(env.localStorage, STORAGE_PREFIX);

  // ---- API key -------------------------------------------------------------
  let key;
  if (kind === 'pda') {
    const pdaKey = pdaKeyFrom(env.pdaKey === undefined ? PDA_KEY_PLACEHOLDER : env.pdaKey);
    key = {
      source: 'pda',
      editable: false,
      persistent: true,
      warning: pdaKey ? null : 'No API key set in Torn PDA',
      get: () => pdaKey,
      set: () => {
        throw new Error('The key is managed by Torn PDA');
      },
      remove: () => {},
    };
  } else if (hasGmStorage) {
    key = {
      source: 'gm',
      editable: true,
      persistent: true,
      warning: null,
      get: () => {
        const v = env.GM_getValue(KEY_NAME, '');
        return typeof v === 'string' ? v : '';
      },
      set: (k) => env.GM_setValue(KEY_NAME, k),
      remove: () => env.GM_setValue(KEY_NAME, ''),
    };
  } else {
    const session = jsonStorage(env.sessionStorage, STORAGE_PREFIX);
    key = {
      source: 'session',
      editable: true,
      persistent: false,
      warning: 'No userscript storage: the key is kept for this browser session only',
      get: () => {
        const v = session.get(KEY_NAME, '');
        return typeof v === 'string' ? v : '';
      },
      set: (k) => session.set(KEY_NAME, k),
      remove: () => session.remove(KEY_NAME),
    };
  }

  // ---- Requests --------------------------------------------------------------
  // Resolves to { status, text }. Rejects with RequestError. Only api.torn.com is allowed,
  // so the key can never be sent anywhere else.
  function request(url, headers) {
    if (typeof url !== 'string' || !url.startsWith(API_ORIGIN)) {
      return Promise.reject(new RequestError('Requests are only allowed to ' + API_ORIGIN, 'blocked'));
    }
    if (kind === 'pda') return pdaRequest(url, headers);
    if (kind === 'gm') return gmRequest(url, headers);
    // The page's own fetch is never used: Torn's page scripts could see the key header.
    return Promise.reject(new RequestError('No userscript manager found (Tampermonkey, Violentmonkey or Torn PDA)', 'no-transport'));
  }

  function withTimeout(promise) {
    return new Promise((resolve, reject) => {
      const t = setT(() => reject(new RequestError('Request timed out', 'timeout')), REQUEST_TIMEOUT_MS);
      promise.then(
        (v) => {
          clearT(t);
          resolve(v);
        },
        (e) => {
          clearT(t);
          reject(e instanceof RequestError ? e : new RequestError(errText(e), 'network'));
        }
      );
    });
  }

  function pdaRequest(url, headers) {
    let p;
    try {
      p = Promise.resolve(env.window.PDA_httpGet(url, headers));
    } catch (e) {
      p = Promise.reject(e);
    }
    return withTimeout(
      p.then((res) => {
        if (!res) throw new RequestError('Empty response from Torn PDA', 'network');
        return { status: res.status, text: res.responseText };
      })
    );
  }

  function gmRequest(url, headers) {
    return new Promise((resolve, reject) => {
      try {
        env.GM_xmlhttpRequest({
          method: 'GET',
          url,
          headers,
          timeout: REQUEST_TIMEOUT_MS,
          anonymous: true, // no torn.com cookies with API calls
          onload: (r) => resolve({ status: r.status, text: r.responseText }),
          onerror: () => reject(new RequestError('Network error', 'network')),
          ontimeout: () => reject(new RequestError('Request timed out', 'timeout')),
          onabort: () => reject(new RequestError('Request aborted', 'network')),
        });
      } catch (e) {
        reject(new RequestError(errText(e), 'network'));
      }
    });
  }

  // ---- Notification and menu (desktop userscript managers only) ----------------
  // Not on Torn PDA: GMforPDA's GM_notification stand-in is a blocking confirm() dialog.
  // notify({ title, text, onClick }) shows a system notification; null when not available.
  const notify =
    kind !== 'pda' && typeof env.GM_notification === 'function'
      ? ({ title, text, onClick }) => {
          env.GM_notification({ title, text, timeout: 30000, onclick: onClick });
        }
      : null;
  const registerMenu = kind !== 'pda' && typeof env.GM_registerMenuCommand === 'function' ? (name, fn) => env.GM_registerMenuCommand(name, fn) : null;

  return { kind, request, settings, key, notify, registerMenu };
}

function errText(e) {
  return e && e.message ? e.message : String(e);
}
