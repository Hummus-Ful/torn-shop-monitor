import './support/no-network.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { buildUserscript, parseModule, orderModules, renderModule, makeHeader, checkOutput, makeUat, BuildError } from '../build.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const built = buildUserscript();

describe('built userscript', () => {
  test('starts with the header, version from package.json', () => {
    assert.ok(built.code.startsWith('// ==UserScript=='));
    assert.match(built.code, new RegExp('^// @version {6}' + pkg.version.replace(/\./g, '\\.') + '$', 'm'));
    for (const line of [
      '@match        https://www.torn.com/*', '@exclude      https://www.torn.com/page.php?sid=attack*', '@connect      api.torn.com', '@grant        GM_xmlhttpRequest', '@noframes',
      // Greasy Fork: license and author; the namespace must not change, or managers install a second copy.
      '@license      MIT', '@author       Hummus-Ful', '@namespace    torn-shop-monitor',
    ]) {
      assert.ok(built.code.includes('// ' + line), line);
    }
    assert.equal(built.version, pkg.version);
  });

  test('contains every source module in dependency order', () => {
    assert.deepEqual(built.modules, ['core', 'catalog', 'platform', 'purchases', 'travel', 'keyinfo', 'market', 'api', 'leader', 'view', 'sidebar', 'ui', 'main']);
  });

  // ASCII-only and the PDA placeholder count are enforced by checkOutput on every build (tested below).
  test('has no import/export left, and ends by booting', () => {
    assert.doesNotMatch(built.code, /^\s*(import|export)\b/m);
    assert.ok(built.code.trimEnd().endsWith('__mod_main.boot(window, __mod_main.gmFromGlobals());\n})();'));
  });

  test('every module loads in an isolated context (no name clashes, no missing imports)', () => {
    const calls = [];
    const sandbox = {
      window: {
        document: {
          getElementById: (id) => {
            calls.push(id);
            return {}; // "already running": boot stops before touching the page
          },
        },
      },
    };
    createContext(sandbox);
    runInContext(built.code, sandbox, { filename: 'torn-shop-monitor.user.js' });
    assert.deepEqual(calls, ['tssm-root']);
  });

  test('boot sees the GM functions the userscript manager provides', () => {
    const seen = {};
    const sandbox = {
      GM_xmlhttpRequest() {},
      GM_getValue() {},
      GM_setValue() {},
      window: {
        document: {
          getElementById: () => {
            // capture what gmFromGlobals found, via the module scope's typeof checks
            return {};
          },
        },
      },
    };
    createContext(sandbox);
    const code = built.code.replace(
      '__mod_main.boot(window, __mod_main.gmFromGlobals());',
      'globalThis.__gm = __mod_main.gmFromGlobals();'
    );
    runInContext(code, sandbox);
    Object.assign(seen, sandbox.__gm);
    assert.equal(typeof seen.GM_xmlhttpRequest, 'function');
    assert.equal(typeof seen.GM_getValue, 'function');
    assert.equal(seen.GM_notification, undefined);
  });
});

describe('bundler', () => {
  test('named imports, aliases and exports', () => {
    const m = parseModule('a', "import { x, y as z } from './b.js';\nimport {\n  p,\n  q,\n} from './c.js';\nexport function f() {}\nexport const K = 1;\nexport class C {}\nconst hidden = 2;\n");
    assert.deepEqual(m.imports, [
      { from: 'b', bindings: [{ imported: 'x', local: 'x' }, { imported: 'y', local: 'z' }] },
      { from: 'c', bindings: [{ imported: 'p', local: 'p' }, { imported: 'q', local: 'q' }] },
    ]);
    assert.deepEqual(m.exports, ['f', 'K', 'C']);
    assert.ok(!m.body.includes('export'));
    const out = renderModule(m);
    assert.ok(out.includes('const { x, y: z } = __mod_b;'));
    assert.ok(out.includes('return { f, K, C };'));
  });

  test('CRLF sources are handled', () => {
    const m = parseModule('a', "import { x } from './b.js';\r\nexport const y = x;\r\n");
    assert.deepEqual(m.exports, ['y']);
    assert.equal(m.imports.length, 1);
  });

  test('unsupported forms stop the build', () => {
    const bad = [
      "import x from './b.js';",
      "import * as b from './b.js';",
      "import { x } from 'some-package';",
      'export default 1;',
      'export { a };',
    ];
    for (const src of bad) assert.throws(() => parseModule('a', src), BuildError, src);
  });

  test('missing export, missing module, cycles', () => {
    const mods = (defs) => new Map(Object.entries(defs).map(([n, src]) => [n, parseModule(n, src)]));
    assert.throws(() => orderModules(mods({ main: "import { nope } from './b.js';", b: 'export const yes = 1;' }), 'main'), /does not export/);
    assert.throws(() => orderModules(mods({ main: "import { x } from './gone.js';" }), 'main'), /Missing module gone\.js/);
    assert.throws(
      () => orderModules(mods({ main: "import { b } from './b.js';\nexport const m = 1;", b: "import { m } from './main.js';\nexport const b = 1;" }), 'main'),
      /cycle/
    );
    const order = orderModules(mods({ main: "import { b } from './b.js';\nimport { c } from './c.js';", b: "import { c } from './c.js';\nexport const b = 1;", c: 'export const c = 1;' }), 'main');
    assert.deepEqual(order.map((m) => m.name), ['c', 'b', 'main']);
  });

  test('header: version replaced, malformed header or version rejected', () => {
    const h = '// ==UserScript==\n// @name X\n// @version      0.0.1\n// ==/UserScript==\n';
    assert.ok(makeHeader(h, '1.2.3').includes('// @version      1.2.3'));
    assert.throws(() => makeHeader('// nothing', '1.0.0'), BuildError);
    assert.throws(() => makeHeader(h.replace('// @version      0.0.1\n', ''), '1.0.0'), /no @version/);
    assert.throws(() => makeHeader(h, 'latest'), /version must look like/);
  });

  test('output checks: non-ASCII, placeholder count, parse errors', () => {
    const ph = '#'.repeat(3) + 'PDA-APIKEY' + '#'.repeat(3);
    const ok = "const k = '" + ph + "';\n";
    assert.equal(checkOutput(ok), ok);
    assert.throws(() => checkOutput(ok + "const s = 'café';"), /not ASCII-only.*line 2/);
    assert.throws(() => checkOutput('const k = 1;'), /exactly once, found 0/);
    assert.throws(() => checkOutput(ok + ok), /exactly once, found 2/);
    assert.throws(() => checkOutput(ok + 'function ('), /does not parse/);
  });
});

describe('UAT build', () => {
  test('differs from the real build only in the @name line', () => {
    const uat = makeUat(built.code);
    const a = built.code.split('\n');
    const b = uat.split('\n');
    assert.equal(a.length, b.length);
    const diff = a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y);
    assert.equal(diff.length, 1);
    assert.match(diff[0][0], /^\/\/ @name\s+Torn Shop Stock Monitor$/);
    assert.match(diff[0][1], /^\/\/ @name\s+Torn Shop Stock Monitor \*\*\*UAT\*\*\*$/);
  });

  test('stops when the @name line is missing', () => {
    assert.throws(() => makeUat('// ==UserScript==\n// @name X\n'), BuildError);
  });
});
