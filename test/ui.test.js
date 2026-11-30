import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { SHELL, TABS, DEFAULT_TAB } from '../src/ui.js';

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
});
