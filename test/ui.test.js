import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { SHELL } from '../src/ui.js';

// Returns the opening <details> tag of the panel section with this summary text.
function sectionTag(title) {
  const m = SHELL.match(new RegExp('(<details[^>]*>)<summary>' + title + '</summary>'));
  assert.ok(m, 'section "' + title + '" exists');
  return m[1];
}

describe('panel shell', () => {
  test('the Watch list section starts collapsed', () => {
    assert.equal(sectionTag('Watch list'), '<details class="tssm-watch">');
  });

  test('the other sections keep their defaults', () => {
    assert.equal(sectionTag('Status'), '<details open>');
    assert.equal(sectionTag('Today'), '<details open>');
    assert.equal(sectionTag('Options'), '<details>');
    assert.equal(sectionTag('API key'), '<details>');
  });

  test('the panel is a modal dialog over a backdrop', () => {
    assert.ok(SHELL.includes('<div class="tssm-backdrop" hidden></div>'));
    assert.ok(SHELL.includes('role="dialog" aria-modal="true"'));
  });
});
