import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { SHELL, TABS, DEFAULT_TAB, copyText, COPY_WAIT_MS, POPUP_MIN_KEY } from '../src/ui.js';

// A window with an optional Clipboard API (writeText: fn or undefined) and a document whose
// execCommand('copy') returns execResult. Records what was copied, and how.
function fakeWin({ writeText, execResult = true } = {}) {
  const copied = [];
  const timers = [];
  const doc = {
    body: { appendChild() {} },
    createElement: () => ({ style: {}, setAttribute() {}, select() {}, remove() {}, value: '' }),
    execCommand(cmd) {
      copied.push({ via: 'exec', cmd });
      return execResult;
    },
  };
  const win = {
    document: doc,
    navigator: writeText ? { clipboard: { writeText: (t) => { copied.push({ via: 'api', t }); return writeText(t); } } } : {},
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
  };
  return { win, copied, timers };
}

describe('copyText', () => {
  test('uses the Clipboard API when it works', async () => {
    const f = fakeWin({ writeText: () => Promise.resolve() });
    assert.equal(await copyText(f.win, '200'), true);
    assert.deepEqual(f.copied, [{ via: 'api', t: '200' }]);
  });

  test('falls back to execCommand when the API is missing or refuses', async () => {
    const none = fakeWin();
    assert.equal(await copyText(none.win, '200'), true);
    assert.deepEqual(none.copied, [{ via: 'exec', cmd: 'copy' }]);
    const refused = fakeWin({ writeText: () => Promise.reject(new Error('denied')) });
    assert.equal(await copyText(refused.win, '200'), true);
    assert.deepEqual(refused.copied.map((c) => c.via), ['api', 'exec']);
  });

  test('a hanging API gives up after COPY_WAIT_MS; never rejects', async () => {
    const f = fakeWin({ writeText: () => new Promise(() => {}), execResult: false });
    const p = copyText(f.win, '200');
    assert.equal(f.timers[0].ms, COPY_WAIT_MS);
    f.timers[0].fn();
    assert.equal(await p, false);
  });
});

// Returns the opening <section> tag of the panel section with this id.
function sectionTag(id) {
  const m = SHELL.match(new RegExp('<section [^>]*data-section="' + id + '"[^>]*>'));
  assert.ok(m, 'section "' + id + '" exists');
  return m[0];
}
function tabTag(id) {
  const m = SHELL.match(new RegExp('<button [^>]*data-tab="' + id + '"[^>]*>'));
  assert.ok(m, 'tab "' + id + '" exists');
  return m[0];
}

describe('panel shell', () => {
  test('a side nav with one tab per section, in order', () => {
    assert.deepEqual(TABS.map((t) => t.label), ['Status', 'Watch list', 'Today', 'Options', 'API key']);
    assert.ok(SHELL.includes('role="tablist"'));
    for (const t of TABS) assert.ok(tabTag(t.id).includes('aria-controls="tssm-sec-' + t.id + '"'));
  });

  test('Status is shown first; the Watch list and the rest start hidden', () => {
    assert.equal(DEFAULT_TAB, 'status');
    assert.ok(!sectionTag('status').includes('hidden'));
    assert.ok(tabTag('status').includes('aria-selected="true"'));
    for (const id of ['watch', 'today', 'options', 'key']) {
      assert.ok(sectionTag(id).includes(' hidden'), id);
      assert.ok(tabTag(id).includes('aria-selected="false"'), id);
    }
  });

  test('header has the logo, title, script status pill and close button', () => {
    assert.ok(SHELL.includes('<span class="tssm-logo" aria-hidden="true">TS</span><h3>Shop Monitor</h3>'));
    assert.ok(SHELL.includes('Script status</span><span data-part="pill"></span>'));
    assert.ok(SHELL.includes('data-action="close-panel"'));
  });

  test('the panel is a modal dialog over a backdrop', () => {
    assert.ok(SHELL.includes('<div class="tssm-backdrop" hidden></div>'));
    assert.ok(SHELL.includes('role="dialog" aria-modal="true"'));
  });

  test('a hidden place for the minimized popup\'s floating button, after the popup', () => {
    const fab = SHELL.indexOf('<div class="tssm-fab-wrap" data-part="fab" hidden></div>');
    assert.ok(fab > 0);
    assert.ok(fab > SHELL.indexOf('class="tssm-popup"'));
  });

  test('the minimized state uses a tssm. name, so every Torn tab follows it', () => {
    assert.equal(POPUP_MIN_KEY, 'tssm.popupMin');
  });
});
