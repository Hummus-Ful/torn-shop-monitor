// Rewrites every non-ASCII character in the given .js files as a \uXXXX escape.
// Safe for characters inside string literals, template literals, regexes and comments,
// which is the only place they appear in src/. Usage: node scripts/ascii-escape.mjs src/a.js src/b.js
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

export function escapeNonAscii(text) {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp < 0x80) out += ch;
    else if (cp <= 0xffff) out += '\\u' + cp.toString(16).padStart(4, '0');
    else {
      // astral characters: write the UTF-16 surrogate pair
      out += '\\u' + ch.charCodeAt(0).toString(16) + '\\u' + ch.charCodeAt(1).toString(16);
    }
  }
  return out;
}

const files = process.argv.slice(2);
for (const f of files) {
  const before = readFileSync(f, 'utf8');
  const after = escapeNonAscii(before);
  if (after === before) continue;
  writeFileSync(f + '.tmp', after, 'utf8');
  renameSync(f + '.tmp', f);
  console.log('Escaped non-ASCII characters in ' + f);
}
