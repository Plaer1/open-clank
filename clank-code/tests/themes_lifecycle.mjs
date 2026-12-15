// Applying a theme is idempotent: the same theme again changes nothing on the
// page, and switching between themes leaves nothing behind (class, inline
// property, style element, canvas, listener, observer). Each check is also run
// against a theme module whose teardown is broken on purpose and must then fail.
// The page is the real stylesheet, the real theme popup markup of index.html
// and the real theme module graph, under the perf probe (tests/perf).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { growth, withPerfBrowser } from './perf/harness.mjs';

const index = fs.readFileSync('static/index.html', 'utf8');
const popupStart = index.indexOf('<!-- Theme Popup (floating panel) -->');
const POPUP = index.slice(popupStart, index.indexOf('<div id="mobile-backdrop">', popupStart));
assert.ok(POPUP.includes('id="themeGrid"') && POPUP.includes('id="theme-adv-toggle"'), 'theme popup markup found in index.html');

const HTML = `<meta name="theme-color" content="#000"><link rel="stylesheet" href="/static/style.css">
<main id="chat-container"></main>${POPUP}
<script type="module">
  import * as theme from '/static/js/theme.js';
  window.__theme = theme;
  // What a theme owns on the page, outside the popup's own controls.
  const inline = style => Object.fromEntries([...style].sort().map(name => [name, style.getPropertyValue(name)]));
  window.__state = () => ({
    htmlClass: [...document.documentElement.classList].sort(), htmlStyle: inline(document.documentElement.style),
    bodyClass: [...document.body.classList].sort(), bodyStyle: inline(document.body.style),
    styleElements: document.querySelectorAll('style').length, linkElements: document.querySelectorAll('link').length,
    bodyChildren: [...document.body.children].map(node => node.tagName + (node.id ? '#' + node.id : '')).sort(),
    canvases: document.querySelectorAll('canvas').length,
  });
  // Mutations of the page-level theme state: attributes of html and body, children of head and body.
  // changes: records after which the attribute (or child list) differs from before;
  // rewrites: attribute writes that stored the value already there.
  window.__watch = () => {
    const records = [];
    const observer = new MutationObserver(list => records.push(...list));
    observer.observe(document.documentElement, { attributes: true, attributeOldValue: true });
    observer.observe(document.body, { attributes: true, attributeOldValue: true, childList: true });
    observer.observe(document.head, { childList: true, subtree: true, attributes: true, attributeOldValue: true });
    return () => {
      records.push(...observer.takeRecords()); observer.disconnect();
      const changes = [], rewrites = [];
      records.forEach((record, at) => {
        if (record.type !== 'attributes') { changes.push(record.target.tagName + ' children'); return; }
        const later = records.slice(at + 1).find(next => next.type === 'attributes' && next.target === record.target && next.attributeName === record.attributeName);
        const after = later ? later.oldValue : record.target.getAttribute(record.attributeName);
        (after === record.oldValue ? rewrites : changes).push(record.target.tagName + '@' + record.attributeName);
      });
      return { changes, rewrites };
    };
  };
  window.__ready = true;
</script>`;

const LAB = { bg: '#101418', fg: '#E6EDF3', panel: '#161B22', border: '#30363D', red: '#2F81F7' };
// name, colours (null for a built-in), pattern. Lavender is frosted by default; `lab` is a custom palette.
const STOPS = [['clanker-light', null, 'clanker-kene-weave'], ['midnight', null, 'rain'], ['lab', LAB, 'dots'],
  ['lavender', null, 'none'], ['cute', null, 'sparkles'], ['clanker-dark', null, 'clanker-signal-weave']];
const apply = ([name, colors, pattern]) =>
  `!!window.__theme.applyTheme(${JSON.stringify(name)}, ${JSON.stringify(colors)}, { persist: false, storedOptions: { bgPattern: ${JSON.stringify(pattern)} } })`;
const DARK = STOPS[5], LIGHT = STOPS[0];

// Runs the three cycles and returns what each left behind. `patch` rewrites theme.js before it is served.
async function audit(patch = null) {
  const result = {};
  const request = !patch ? null : async (req, res) => {
    if (new URL(req.url, 'http://fixture').pathname !== '/static/js/theme.js') return false;
    const source = fs.readFileSync('static/js/theme.js', 'utf8');
    const patched = patch(source);
    assert.notEqual(patched, source, 'the deliberate break changed theme.js');
    res.setHeader('content-type', 'text/javascript'); res.setHeader('cache-control', 'no-store'); res.end(patched);
    return true;
  };
  await withPerfBrowser({ html: HTML, request }, async context => {
    await context.setViewport?.({ width: 1280, height: 800 });
    await context.waitFor("window.__ready === true && document.body.classList.contains('theme-clanker-dark')");
    // A released canvas or listener is counted until the engine collects it; a count that rose is taken once more after a pause. A leak stays.
    const since = async before => {
      let delta = growth(before, await context.counts());
      if (grown(delta).length) { await context.delay(1500); delta = growth(before, await context.counts()); }
      return delta;
    };
    const go = async stop => { assert.ok(await context.evaluate(apply(stop)), `applyTheme refused ${stop[0]}`); await context.delay(40); };

    // Warm up: every stop once, so sprite and glyph caches of each pattern exist before counting.
    for (const stop of STOPS) await go(stop);
    await go(LIGHT); const lightFirst = await context.evaluate('window.__state()');
    await go(DARK); await context.delay(600);
    const darkFirst = await context.evaluate('window.__state()');

    // 1. The same theme again, 20 times.
    await context.evaluate("window.__canvas = document.querySelector('body > canvas'); window.__stop = window.__watch()");
    let before = await context.counts();
    for (let i = 0; i < 20; i++) await go(DARK);
    await context.delay(300);
    result.reapply = {
      mutations: await context.evaluate('window.__stop()'),
      sameCanvas: await context.evaluate("(() => { const same = document.querySelector('body > canvas') === window.__canvas && !!window.__canvas; window.__canvas = null; return same; })()"),
      growth: await since(before),
    };

    // 2. Twenty switches through six themes, ending where it started.
    before = await context.counts();
    let lightAgain = null;
    for (let i = 0; i < 20; i++) {
      const stop = i === 19 ? DARK : STOPS[i % 5];
      await go(stop);
      if (stop === LIGHT) lightAgain = await context.evaluate('window.__state()');
    }
    await context.delay(600);
    result.switching = { darkFirst, darkAgain: await context.evaluate('window.__state()'), lightFirst, lightAgain,
      growth: await since(before) };

    // 3. The theme controls set up again 20 times, and the advanced section opened and closed 20 times.
    before = await context.counts();
    for (let i = 0; i < 20; i++) {
      await context.evaluate("window.__theme.initThemeUI(); document.getElementById('theme-adv-toggle').click(); true");
      await context.delay(20);
    }
    await context.delay(300);
    result.controls = { growth: await since(before) };
  });
  return result;
}

// Live counts that rose over a cycle. A count may fall (an observer that ends itself after its first report).
const grown = (delta, keys = ['intervals', 'listeners', 'observersLive', 'canvases']) =>
  keys.filter(key => delta[key] > 0).map(key => `${key} +${delta[key]}`);

test('the same theme again changes nothing, and 20 switches leave nothing behind', async () => {
  const { reapply, switching, controls } = await audit();
  assert.deepEqual(reapply.mutations.changes, [], 'reapplying the active theme changes no page-level theme state');
  // Known, outside this slice: graphics/backgrounds/clanker-lcars.js sync() calls classList.remove on every
  // application, which stores the body class attribute again unchanged (request to worker C). Nothing else may.
  assert.deepEqual([...new Set(reapply.mutations.rewrites)].filter(name => name !== 'BODY@class'), [], 'no attribute is rewritten with its own value');
  assert.ok(reapply.mutations.rewrites.length <= 20, `at most the one known body class rewrite per application (${reapply.mutations.rewrites.length} in 20)`);
  assert.equal(reapply.sameCanvas, true, 'the running background canvas is kept');
  assert.deepEqual(grown(reapply.growth), [], 'reapplying leaves no more intervals, listeners, observers or canvases');
  assert.deepEqual(switching.darkAgain, switching.darkFirst, 'Clanker Dark after 20 switches equals Clanker Dark before them');
  assert.deepEqual(switching.lightAgain, switching.lightFirst, 'Clanker Light is the same on every visit');
  assert.deepEqual(grown(switching.growth), [], 'switching leaves no more intervals, listeners, observers or canvases');
  assert.deepEqual(grown(controls.growth, ['intervals', 'listeners', 'observersLive']), [], 'setting the controls up again leaves no more listeners or observers');
});

test('the checks fail when teardown is broken on purpose', async () => {
  // a) the identity class is only ever added; b) a body mirror is never removed;
  // c) the zone highlight observer is created on every call (the leak this slice removed).
  const broken = await audit(source => source
    .replace("document.body.classList.toggle('theme-' + identity, identity === name)", "if (identity === name) document.body.classList.add('theme-' + identity)")
    .replace('else document.body.style.removeProperty(key);', '')
    .replace("if (modal && modal.dataset.zoneObserver !== '1') {", 'if (modal) {'));
  assert.notDeepEqual(broken.switching.darkAgain.bodyClass, broken.switching.darkFirst.bodyClass.filter(name => name !== 'theme-clanker-light'),
    'a stale identity class is reported');
  assert.ok(broken.switching.darkAgain.bodyClass.includes('theme-clanker-light'), 'the stale Clanker Light class is seen on Clanker Dark');
  assert.ok(broken.controls.growth.observersLive >= 20, `the leaked observers are counted (${broken.controls.growth.observersLive})`);

  // d) every application writes the identity class again (remove, then add).
  const rewriting = await audit(source => source.replace(
    "for (const identity of CLANKER_IDENTITIES) document.body.classList.toggle('theme-' + identity, identity === name);",
    "document.body.classList.remove('theme-clanker-dark', 'theme-clanker-light'); if (clankerPalette) document.body.classList.add('theme-' + name);"));
  assert.ok(rewriting.reapply.mutations.changes.includes('BODY@class'), 'a class removed and added again is reported as a change');
});
