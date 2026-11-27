import './support/no-network.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { readSource } from './support/helpers.js';

const srcFiles = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js'));

test('every source file is ASCII-only (Torn PDA imports can break otherwise)', () => {
  assert.ok(srcFiles.length >= 9);
  for (const f of srcFiles) {
    const bad = readSource('src/' + f).match(/[^\x00-\x7f]/);
    assert.equal(bad, null, f + ' contains ' + JSON.stringify(bad && bad[0]));
  }
});

test('no source file uses the page fetch, XMLHttpRequest, eval or unsafeWindow', () => {
  for (const f of srcFiles) {
    const code = readSource('src/' + f).replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\bfetch\s*\(/, f);
    assert.doesNotMatch(code, /XMLHttpRequest\s*\(/, f);
    assert.doesNotMatch(code, /\beval\s*\(|new Function\s*\(/, f);
    assert.doesNotMatch(code, /unsafeWindow/, f);
  }
});

test('no source file mentions a key-in-URL parameter', () => {
  for (const f of srcFiles) assert.doesNotMatch(readSource('src/' + f), /[?&]key=/, f);
});
