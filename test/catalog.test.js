import './support/no-network.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHOPS, ITEMS, WIKI_ITEMS, catalogItems, shopLink, CITY_MAP_URL } from '../src/catalog.js';
import { mergeCatalog, parseCityShops } from '../src/core.js';
import { renderBlock, asciiString } from '../scripts/gen-catalog.mjs';
import { loadFixture, readSource } from './support/helpers.js';

test('catalog matches the fixture: 14 shops, 110 items', () => {
  const data = loadFixture();
  assert.equal(SHOPS.length, 14);
  assert.equal(ITEMS.length, 110);
  const fromFixture = data.cityshops.flatMap((s) =>
    s.items.map((i) => ({ itemId: i.id, name: i.name, shopId: s.id, shopName: s.name, price: i.price }))
  );
  assert.deepEqual(ITEMS, fromFixture);
  assert.deepEqual(
    SHOPS.map((s) => s.id),
    [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113]
  );
});

test('catalog block is up to date with the generator', () => {
  const src = readSource('src/catalog.js').replace(/\r\n/g, '\n');
  assert.ok(src.includes(renderBlock(loadFixture()).text), 'run npm run gen:catalog');
});

// ASCII-only is checked for every source file in source.test.js.
test('accented names are escaped in the source and decode correctly', () => {
  const src = readSource('src/catalog.js');
  assert.ok(src.includes('\\u00c7agoutte 10-6'));
  assert.ok(src.includes('Papani Col\\u00e9'));
  const names = ITEMS.map((i) => i.name);
  assert.ok(names.includes('Çagoutte 10-6'));
  assert.ok(names.includes('Papani Colé'));
  assert.equal(asciiString('Colé'), '"Col\\u00e9"');
});

test('item IDs are unique per shop and odd names are kept as-is', () => {
  const keys = ITEMS.map((i) => i.shopId + ':' + i.itemId);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(ITEMS.some((i) => i.name === 'Spray Paint : Black' && i.shopId === 113));
  assert.ok(ITEMS.some((i) => i.name === 'Glue' && i.itemId === 1318 && i.shopId === 113));
});

test('catalogItems includes wiki items only when not already listed', () => {
  assert.equal(catalogItems().length, ITEMS.length + WIKI_ITEMS.length);
});

test('every known shop has its own torn.com page', () => {
  for (const s of SHOPS) {
    const link = shopLink(s.id);
    assert.notEqual(link, CITY_MAP_URL, s.name);
    assert.match(link, /^https:\/\/www\.torn\.com\/[a-z]+\.php(\?step=[a-z]+)?$/, s.name);
  }
  assert.equal(new Set(SHOPS.map((s) => shopLink(s.id))).size, SHOPS.length, 'no two shops share a link');
  assert.equal(shopLink(100), 'https://www.torn.com/bigalgunshop.php');
  assert.equal(shopLink(113), 'https://www.torn.com/shops.php?step=printstore');
});

test('a shop the API adds later falls back to the City map', () => {
  assert.equal(shopLink(999), CITY_MAP_URL);
});

test('merge: new live item is added to extras and reported once', () => {
  const data = loadFixture();
  const cyber = data.cityshops.find((s) => s.id === 106);
  cyber.items.push({ id: 9001, name: 'New Gadget', price: 777, stock: { current: 5, default: 10 } });
  const parsed = parseCityShops(data);

  const first = mergeCatalog(ITEMS, [], parsed);
  assert.equal(first.added.length, 1);
  assert.deepEqual(first.extras, [
    { itemId: 9001, name: 'New Gadget', shopId: 106, shopName: 'Cyber Force', price: 777, source: 'live' },
  ]);
  assert.equal(first.items.length, 111);

  const second = mergeCatalog(ITEMS, first.extras, parsed);
  assert.equal(second.added.length, 0, 'already known: not added again');
  assert.equal(second.extras.length, 1);
});

test('merge: brand new shop is added', () => {
  const data = loadFixture();
  data.cityshops.push({ id: 114, name: 'New Shop', items: [{ id: 42, name: 'Thing', price: 1, stock: { current: 0, default: 5 } }] });
  const r = mergeCatalog(ITEMS, [], parseCityShops(data));
  assert.equal(r.added[0].shopName, 'New Shop');
});

test('merge: prices come from live data, IDs and names are kept', () => {
  const data = loadFixture();
  const print = data.cityshops.find((s) => s.id === 113);
  print.items.find((i) => i.id === 1318).price = 20;
  print.items.find((i) => i.id === 1318).name = 'Glue (renamed)';
  const r = mergeCatalog(ITEMS, [], parseCityShops(data));
  const glue = r.items.find((i) => i.shopId === 113 && i.itemId === 1318);
  assert.equal(glue.price, 20);
  assert.equal(glue.name, 'Glue', 'catalog name kept, keyed by ID');
  assert.equal(ITEMS.find((i) => i.itemId === 1318).price, 15, 'catalog itself is not mutated');
});

test('merge: stored extra that is now in the catalog is dropped from extras', () => {
  const extras = [{ itemId: 1318, name: 'Glue', shopId: 113, shopName: 'Print Store', price: 15, source: 'live' }];
  const r = mergeCatalog(ITEMS, extras, null);
  assert.equal(r.extras.length, 0);
  assert.equal(r.items.length, 110);
});

test('merge: stored extras get live prices', () => {
  const extras = [{ itemId: 9001, name: 'New Gadget', shopId: 106, shopName: 'Cyber Force', price: 700, source: 'live' }];
  const data = loadFixture();
  data.cityshops.find((s) => s.id === 106).items.push({ id: 9001, name: 'New Gadget', price: 750, stock: { current: 1, default: 1 } });
  const r = mergeCatalog(ITEMS, extras, parseCityShops(data));
  assert.equal(r.extras[0].price, 750);
  assert.equal(r.added.length, 0);
});
