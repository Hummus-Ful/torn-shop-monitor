import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

// Fresh deep copy of the real /v2/torn/cityshops sample on each call.
export function loadFixture() {
  return JSON.parse(readFileSync(join(here, '..', 'fixtures', 'cityshops.json'), 'utf8'));
}

// Fresh deep copy of a real /v2/user/log?log=4200 sample, anonymised (entry IDs and times of
// day replaced; days, items, quantities, costs and shops kept): 5 shop buys, newest
// 2026-11-27 15:00 UTC, then 11-26, 11-25, 11-24, 11-23.
export function loadLogFixture() {
  return JSON.parse(readFileSync(join(here, '..', 'fixtures', 'userlog.json'), 'utf8'));
}

// One "Item shop buy" log entry in the shape Torn returns. `at` is in ms.
export function shopBuy(at, item, quantity, area, costEach = 1) {
  return {
    id: 'fake' + at + ':' + item,
    timestamp: Math.floor(at / 1000),
    details: { id: 4200, title: 'Item shop buy', category: 'Shops' },
    data: { item, quantity, cost_each: costEach, cost_total: costEach * quantity, area },
    params: { color: 'green' },
  };
}

export function readSource(rel) {
  return readFileSync(join(here, '..', '..', rel), 'utf8');
}

// Changes one item's stock in a fixture copy. Returns the copy.
export function withStock(data, shopId, itemId, current) {
  const shop = data.cityshops.find((s) => s.id === shopId);
  const item = shop.items.find((i) => i.id === itemId);
  item.stock.current = current;
  return data;
}

export function withoutItem(data, shopId, itemId) {
  const shop = data.cityshops.find((s) => s.id === shopId);
  shop.items = shop.items.filter((i) => i.id !== itemId);
  return data;
}

// A /v2/key/info response in the shape of Torn's spec (made-up player IDs). The selections
// match the key type; `user`, `torn`, `custom` and `available` override them.
const MINIMAL_USER = ['basic', 'timestamp', 'travel'];
const KEY_TYPES = {
  'Public Only': { level: 1, user: ['basic', 'timestamp'] },
  'Minimal Access': { level: 2, user: MINIMAL_USER },
  'Limited Access': { level: 3, user: [...MINIMAL_USER, 'money'] },
  'Full Access': { level: 4, user: [...MINIMAL_USER, 'money', 'log'] },
  Custom: { level: 0, user: ['basic'] },
};
export function keyInfoResponse(type = 'Full Access', { user, torn, custom = false, available = [] } = {}) {
  const t = KEY_TYPES[type];
  return {
    info: {
      selections: {
        company: [], faction: [], market: ['itemmarket'], property: [],
        torn: torn || ['cityshops', 'items', 'timestamp'],
        user: user || t.user,
        racing: [], forum: [], key: ['info', 'log'],
      },
      user: { id: 1234567, faction_id: 7654321, company_id: null },
      access: {
        level: t.level, type, sensitive_data: false, legacy_permissions: false, faction: false, company: false,
        log: { custom_permissions: custom, available },
      },
    },
  };
}

// localStorage-compatible storage backed by a Map. Two "tabs" can share one instance.
export class FakeStorage {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
  dump() {
    return Array.from(this.map.entries()).map(([k, v]) => k + '=' + v).join('\n');
  }
}

// Clock whose time only moves when the test says so. Timers fire in order on advance().
export class FakeClock {
  constructor(start = Date.UTC(2026, 10, 27, 12, 0, 0)) {
    this.t = start;
    this.timers = [];
    this.nextId = 1;
  }
  now() {
    return this.t;
  }
  setTimeout(fn, ms) {
    const id = this.nextId++;
    this.timers.push({ id, at: this.t + Math.max(0, ms), fn, every: 0 });
    return id;
  }
  setInterval(fn, ms) {
    const id = this.nextId++;
    this.timers.push({ id, at: this.t + ms, fn, every: ms });
    return id;
  }
  clearTimeout(id) {
    this.timers = this.timers.filter((t) => t.id !== id);
  }
  clearInterval(id) {
    this.clearTimeout(id);
  }
  // Moves time forward, running due timers in time order. Awaits async timer callbacks.
  async advance(ms) {
    const end = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.t = next.at;
      if (next.every) next.at += next.every;
      else this.timers.shift();
      await next.fn();
    }
    this.t = end;
  }
}

export const FAKE_KEY = 'TestKey000000001'; // made up, 16 letters and digits
export const FAKE_KEY_2 = 'OtherKey00000002';
