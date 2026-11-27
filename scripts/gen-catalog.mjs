// Fills the GENERATED block of src/catalog.js from test/fixtures/cityshops.json.
// Usage: npm run gen:catalog   (reads and writes local files only, no network)
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = join(root, 'test', 'fixtures', 'cityshops.json');
const catalogPath = join(root, 'src', 'catalog.js');

const BEGIN = '// BEGIN GENERATED';
const END = '// END GENERATED';

// JSON string literal with every non-ASCII character written as a \u escape.
export function asciiString(s) {
  return JSON.stringify(s).replace(/[\u0080-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function renderBlock(data) {
  const shops = data.cityshops;
  const lines = [BEGIN, '// Source: test/fixtures/cityshops.json (' + shops.length + ' shops).', 'export const SHOPS = ['];
  for (const s of shops) lines.push('  { id: ' + s.id + ', name: ' + asciiString(s.name) + ' },');
  lines.push('];', '', 'export const ITEMS = [');
  let count = 0;
  for (const s of shops) {
    for (const it of s.items) {
      count++;
      lines.push(
        '  { itemId: ' + it.id + ', name: ' + asciiString(it.name) + ', shopId: ' + s.id +
          ', shopName: ' + asciiString(s.name) + ', price: ' + it.price + ' },'
      );
    }
  }
  lines.push('];', END);
  return { text: lines.join('\n'), shops: shops.length, items: count };
}

function main() {
  const data = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const current = readFileSync(catalogPath, 'utf8').replace(/\r\n/g, '\n');
  const a = current.indexOf(BEGIN);
  const b = current.indexOf(END);
  if (a < 0 || b < a) throw new Error('GENERATED markers not found in src/catalog.js');
  const block = renderBlock(data);
  const next = current.slice(0, a) + block.text + current.slice(b + END.length);
  if (/[^\x00-\x7f]/.test(next)) throw new Error('Generated catalog is not ASCII-only');
  // Atomic write: write a temp file, then rename over the original.
  const tmp = catalogPath + '.tmp';
  writeFileSync(tmp, next, 'utf8');
  renameSync(tmp, catalogPath);
  console.log('Wrote ' + block.shops + ' shops and ' + block.items + ' items to src/catalog.js');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
