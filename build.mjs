// Builds dist/torn-shop-monitor.user.js and its UAT copy dist/torn-shop-monitor-uat.user.js from src/ (no packages).
//
// A tiny module bundler: each src file becomes a function scope that returns its exports,
// and `import { a, b as c } from './x.js'` becomes `const { a, b: c } = <module x>`.
// So files can keep private helpers with the same name (isNum, readJson, ...).
// Only named imports from local files and `export function/const/let/class` are supported;
// anything else stops the build with a clear error.
//
// Checks on the output: ASCII-only, the Torn PDA key placeholder exactly once, version in the
// header, and that the file parses as JavaScript. Usage: npm run build
import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync } from 'node:fs';
import { Script } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));
export const SRC_DIR = join(root, 'src');
export const OUT_FILE = join(root, 'dist', 'torn-shop-monitor.user.js');
export const UAT_OUT_FILE = join(root, 'dist', 'torn-shop-monitor-uat.user.js');
export const PROD_NAME = 'Torn Shop Stock Monitor';
export const UAT_NAME = PROD_NAME + ' ***UAT***';
const ENTRY = 'main';
const HEADER = 'header';
// Written in pieces so this file never contains the placeholder itself.
const PDA_PLACEHOLDER = '#'.repeat(3) + 'PDA-APIKEY' + '#'.repeat(3);

export class BuildError extends Error {}

const lf = (s) => s.replace(/\r\n/g, '\n');
const modVar = (name) => '__mod_' + name.replace(/[^A-Za-z0-9_]/g, '_');

// Splits one source file into its imports, exported names and body (imports removed,
// `export` keywords removed).
export function parseModule(name, code) {
  const imports = [];
  let body = lf(code).replace(/^import\s*\{([^}]*)\}\s*from\s*'\.\/([\w-]+)\.js';[ \t]*$/gm, (m, list, from) => {
    const bindings = list
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const b = s.match(/^(\w+)(?:\s+as\s+(\w+))?$/);
        if (!b) throw new BuildError(name + '.js: cannot read import "' + s + '"');
        return { imported: b[1], local: b[2] || b[1] };
      });
    imports.push({ from, bindings });
    return '';
  });
  const leftover = body.match(/^\s*import\b.*$/m);
  if (leftover) throw new BuildError(name + '.js: unsupported import: ' + leftover[0].trim() + ' (only named imports from ./file.js)');

  const exportsList = [];
  body = body.replace(/^export\s+(async\s+function\*?|function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm, (m, kind, id) => {
    exportsList.push(id);
    return kind + ' ' + id;
  });
  const badExport = body.match(/^\s*export\b.*$/m);
  if (badExport) throw new BuildError(name + '.js: unsupported export: ' + badExport[0].trim());
  return { name, imports, exports: exportsList, body };
}

// Modules in dependency order, starting from the entry module.
export function orderModules(modules, entry) {
  const order = [];
  const state = new Map();
  const visit = (name, from) => {
    const m = modules.get(name);
    if (!m) throw new BuildError('Missing module ' + name + '.js' + (from ? ' (imported by ' + from + '.js)' : ''));
    if (state.get(name) === 'done') return;
    if (state.get(name) === 'visiting') throw new BuildError('Import cycle through ' + name + '.js');
    state.set(name, 'visiting');
    for (const imp of m.imports) {
      visit(imp.from, name);
      const target = modules.get(imp.from);
      for (const b of imp.bindings) {
        if (!target.exports.includes(b.imported)) throw new BuildError(name + '.js imports ' + b.imported + ', which ' + imp.from + '.js does not export');
      }
    }
    state.set(name, 'done');
    order.push(m);
  };
  visit(entry, null);
  return order;
}

export function renderModule(m) {
  const lines = ['// ---- src/' + m.name + '.js', 'const ' + modVar(m.name) + ' = (function () {'];
  for (const imp of m.imports) {
    const list = imp.bindings.map((b) => (b.imported === b.local ? b.local : b.imported + ': ' + b.local)).join(', ');
    lines.push('const { ' + list + ' } = ' + modVar(imp.from) + ';');
  }
  lines.push(m.body.trim());
  lines.push('return { ' + m.exports.join(', ') + ' };');
  lines.push('})();');
  return lines.join('\n');
}

export function makeHeader(headerSrc, version) {
  const h = lf(headerSrc).trim();
  if (!h.startsWith('// ==UserScript==') || !h.endsWith('// ==/UserScript==')) throw new BuildError('src/header.js must be a userscript header block');
  if (!/^\/\/ @version\s+\S+$/m.test(h)) throw new BuildError('src/header.js has no @version line');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new BuildError('package.json version must look like 1.2.3, got ' + version);
  return h.replace(/^\/\/ @version\s+\S+$/m, '// @version      ' + version);
}

// Throws if the output breaks a rule. Returns the code unchanged.
export function checkOutput(code) {
  const bad = code.match(/[^\x00-\x7f]/);
  if (bad) {
    const line = code.slice(0, bad.index).split('\n').length;
    throw new BuildError('Output is not ASCII-only: ' + JSON.stringify(bad[0]) + ' on line ' + line + ' (run scripts/ascii-escape.mjs on src/)');
  }
  const placeholders = code.split(PDA_PLACEHOLDER).length - 1;
  if (placeholders !== 1) throw new BuildError('The Torn PDA key placeholder must appear exactly once, found ' + placeholders);
  if (/^\s*(import|export)\b/m.test(code)) throw new BuildError('Output still contains an import or export statement');
  try {
    new Script(code, { filename: 'torn-shop-monitor.user.js' }); // parse only, nothing runs
  } catch (e) {
    throw new BuildError('Output does not parse: ' + e.message);
  }
  return code;
}

// The UAT copy is the same code with only the @name changed, so it installs next to the real script.
export function makeUat(code) {
  const line = '// @name         ' + PROD_NAME;
  if (!code.split('\n').includes(line)) throw new BuildError('Cannot find the @name line to rename for the UAT build');
  return code.replace(line, () => '// @name         ' + UAT_NAME);
}

// Reads src/ and package.json, returns { code, version, modules }.
export function buildUserscript(srcDir = SRC_DIR) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const files = readdirSync(srcDir).filter((f) => f.endsWith('.js'));
  const modules = new Map();
  for (const f of files) {
    const name = f.slice(0, -3);
    if (name === HEADER) continue;
    modules.set(name, parseModule(name, readFileSync(join(srcDir, f), 'utf8')));
  }
  const ordered = orderModules(modules, ENTRY);
  const entry = modules.get(ENTRY);
  for (const fn of ['boot', 'gmFromGlobals']) {
    if (!entry.exports.includes(fn)) throw new BuildError('src/main.js must export ' + fn);
  }
  const unused = [...modules.keys()].filter((n) => !ordered.some((m) => m.name === n));
  if (unused.length) throw new BuildError('Not imported by anything: ' + unused.map((n) => n + '.js').join(', '));

  const header = makeHeader(readFileSync(join(srcDir, HEADER + '.js'), 'utf8'), pkg.version);
  const code =
    header + '\n\n' +
    '// Built by build.mjs from src/. Do not edit this file; edit src/ and run npm run build.\n' +
    '(function () {\n' +
    "'use strict';\n\n" +
    ordered.map(renderModule).join('\n\n') +
    '\n\n' + modVar(ENTRY) + '.boot(window, ' + modVar(ENTRY) + '.gmFromGlobals());\n' +
    '})();\n';
  return { code: checkOutput(code), version: pkg.version, modules: ordered.map((m) => m.name) };
}

function main() {
  const { code, version, modules } = buildUserscript();
  mkdirSync(dirname(OUT_FILE), { recursive: true });
  for (const [file, text] of [[OUT_FILE, code], [UAT_OUT_FILE, makeUat(code)]]) {
    const tmp = file + '.tmp';
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, file);
  }
  console.log('Built dist/torn-shop-monitor.user.js and dist/torn-shop-monitor-uat.user.js v' + version + ' (' + modules.length + ' modules, ' + Math.round(code.length / 1024) + ' KB): ' + modules.join(' > '));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof BuildError ? 'Build failed: ' + e.message : e);
    process.exitCode = 1;
  }
}
