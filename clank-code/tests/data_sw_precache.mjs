// node --test tests/data_sw_precache.mjs
// The service worker's precache list against the module graph: every script
// and stylesheet the shell pages load, and everything those scripts import
// statically, must be in static/sw.js PRECACHE.
//
// To regenerate the list after adding a module:
//   DATA_WRITE_PRECACHE=1 node tests/data_sw_precache.mjs
// It keeps the entries already there (lazy applets someone chose to precache,
// catalogs, manifests) and appends what the graph needs, sorted.
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const STATIC = fileURLToPath(new URL('../static', import.meta.url));
const disk = path => STATIC + path.replace(/^\/static/, '');
const PAGES = ['/static/index.html', '/static/login.html'];
const GENERATED = '  // The rest of the shell\'s static import graph (generated, see tests/data_sw_precache.mjs).';

export function pageEntries(page) {
  const html = readFileSync(disk(page), 'utf8');
  const found = [...html.matchAll(/<script\b[^>]*\bsrc="(\/static\/[^"?]+)[^"]*"/g), ...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="(\/static\/[^"?]+)[^"]*"/g)];
  return found.map(match => match[1]);
}

// Static imports only: `import x from`, `import 'x'`, `export … from`. A
// dynamic import() is a lazy applet and is cached on first use instead.
export function staticImports(path) {
  if (!path.endsWith('.js')) return [];
  const text = readFileSync(disk(path), 'utf8');
  const targets = [];
  for (const match of text.matchAll(/(?:^|[\n;])[ \t]*(?:import|export)\s+(?:[^'"()]*?\sfrom\s+)?['"]([^'"]+)['"]/g)) {
    const target = match[1];
    if (!target.startsWith('.') && !target.startsWith('/')) continue;
    targets.push(posix.normalize(target.startsWith('/') ? target : posix.join(posix.dirname(path), target)).split('?')[0]);
  }
  return targets;
}

export function shellGraph() {
  const seen = new Set(), missing = [];
  const walk = (path, from) => {
    if (seen.has(path)) return;
    if (!existsSync(disk(path))) { missing.push(`${path} (imported by ${from})`); return; }
    seen.add(path);
    for (const target of staticImports(path)) walk(target, path);
  };
  for (const page of PAGES) for (const entry of pageEntries(page)) walk(entry, page);
  // Include lazily mounted applets and their imports in upgrades too.
  for (const file of ['copal/clankshop', 'learningDock', 'voiceRecorder']) {
    walk('/static/js/' + file + '.js', 'lazy applet');
  }
  return { files: [...seen].sort(), missing };
}

export function precacheList() {
  const worker = readFileSync(disk('/static/sw.js'), 'utf8');
  const block = /const PRECACHE = \[\n([\s\S]*?)\n\];/.exec(worker);
  assert.ok(block, 'sw.js has no PRECACHE block');
  return { worker, block, entries: [...block[1].matchAll(/'(\/static\/[^']+)'/g)].map(match => match[1]) };
}

if (process.env.DATA_WRITE_PRECACHE) {
  const { worker, block, entries } = precacheList();
  const kept = entries.filter(path => existsSync(disk(path)));
  const added = shellGraph().files.filter(path => !kept.includes(path));
  const hand = block[1].split(GENERATED)[0].replace(/\n+$/, '').split('\n').filter(line => !/'(\/static\/[^']+)'/.test(line) || kept.includes(/'(\/static\/[^']+)'/.exec(line)[1]));
  const handPaths = new Set(hand.map(line => /'(\/static\/[^']+)'/.exec(line)?.[1]).filter(Boolean));
  const generated = [...new Set([...kept, ...added])].filter(path => !handPaths.has(path)).sort();
  const body = [...hand, ...(generated.length ? [GENERATED, ...generated.map(path => `  '${path}',`)] : [])].join('\n');
  writeFileSync(disk('/static/sw.js'), worker.replace(block[0], `const PRECACHE = [\n${body}\n];`));
  console.log(`sw.js PRECACHE: ${handPaths.size} hand-kept entries, ${generated.length} generated`);
}

test('the precache list holds the whole static import graph of the shell pages', () => {
  const { files, missing } = shellGraph(), { entries } = precacheList();
  assert.ok(files.length > 200, `the graph has only ${files.length} files: the pages or the import scan are not being read`);
  assert.ok(files.includes('/static/js/theme.js') && files.includes('/static/js/graphics/backgrounds/registry.js') && files.includes('/static/js/graphics/scene-owner.js'), 'the graph does not reach the background modules through theme.js');
  const absent = files.filter(path => !entries.includes(path));
  assert.deepEqual(absent, [], 'not precached; regenerate with DATA_WRITE_PRECACHE=1 node tests/data_sw_precache.mjs');
  // A static import of a file that does not exist breaks the shell online as well.
  assert.deepEqual(missing, [], 'static imports of files that do not exist');
});

test('every precache entry exists, is listed once and is of a kind the worker caches', () => {
  const { entries } = precacheList();
  assert.equal(new Set(entries).size, entries.length, `listed twice: ${entries.filter((path, index) => entries.indexOf(path) !== index).join(', ')}`);
  assert.deepEqual(entries.filter(path => !existsSync(disk(path))), [], 'listed but not on disk');
  assert.deepEqual(entries.filter(path => !/\.(js|css)$/.test(path) && !/^\/static\/i18n\/[A-Za-z0-9_-]+\.json$/.test(path) && !/^\/static\/manifest(?:\.[A-Za-z0-9_-]+)?\.json$/.test(path)), [], 'not cacheable by cacheableAsset() in sw.js');
});

test('every registered background module is precached', async () => {
  const { entries } = precacheList();
  const registry = readFileSync(disk('/static/js/graphics/backgrounds/registry.js'), 'utf8');
  const modules = [...registry.matchAll(/from\s+'(\.\/[^']+\.js)'/g)].map(match => posix.join('/static/js/graphics/backgrounds', match[1]));
  assert.ok(modules.length >= 10, `registry.js imports only ${modules.length} modules`);
  assert.deepEqual(modules.filter(path => !entries.includes(path)), []);
});
