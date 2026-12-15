// First paint equals the applied theme. The inline boot script of index.html
// runs before any module and writes tokens and body classes from the saved
// snapshot; theme.js then applies the same snapshot. Whatever the boot script
// wrote must be what the module ends on, for every kind of saved record. This
// is the guard for the facts the boot script keeps by hand (the accent
// fallbacks, the syntax derivation, the LCARS status sweep class).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const index = fs.readFileSync('static/index.html', 'utf8');
const bootEnd = index.indexOf('window._applyCachedThemeBody = function');
const bootStart = index.lastIndexOf('<script nonce="{{CSP_NONCE}}">', bootEnd);
const BOOT = index.slice(index.indexOf('>', bootStart) + 1, index.indexOf('</script>', bootEnd));
assert.ok(BOOT.includes('/* themes:boot-data */') && BOOT.includes('bg-mode-lcars-status-sweep'), 'boot script found in index.html');

const page = boot => `<!doctype html><html><head><meta charset="utf-8"><meta name="theme-color" content="#191A1E">
<link rel="icon" href="data:,">
<script>${boot}</script>
<link rel="stylesheet" href="/static/style.css"></head><body>
<script>window._applyCachedThemeBody?.();
  window.__state = () => ({
    tokens: Object.fromEntries([...document.documentElement.style].map(name => [name, document.documentElement.style.getPropertyValue(name)])),
    body: [...document.body.classList].filter(name => /^(theme-|bg-pattern-|bg-mode-)/.test(name)).sort(),
    html: [...document.documentElement.classList].filter(name => /^(density-|ui-scale-)/.test(name)).sort(),
    bodyTokens: Object.fromEntries([...document.body.style].map(name => [name, document.body.style.getPropertyValue(name)])),
  });
  window.__boot = window.__state();</script>
<main id="chat-container"></main>
<script type="module">import * as theme from '/static/js/theme.js'; window.__theme = theme;</script>
</body></html>`;

const LIGHT_BASE = { bg: '#F3EEDB', fg: '#17202A', panel: '#FFF9E7', border: '#26323D' };
// Saved records as they exist in the field. `normalize` stores the record the way theme.js saves it.
const CASES = [
  { id: 'nothing saved', saved: null },
  { id: 'name only, Clanker Light', saved: { name: 'clanker-light' } },
  { id: 'saved Clanker Dark', saved: { name: 'clanker-dark' }, normalize: true },
  { id: 'saved Clanker Light', saved: { name: 'clanker-light' }, normalize: true },
  // A record saved before the preset moved to the exact brand hues: the old values are stored in full.
  { id: 'Clanker Light saved with the old preset values', saved: { name: 'clanker-light' }, normalize: true, patch: record => {
    record.palette.red = record.colors.red = '#F4B827';
    for (const advanced of [record.overrides.advanced, record.colors.advanced]) {
      Object.assign(advanced, { accentPrimary: '#F4B827', sendBtnBg: '#F4B827', brandColor: '#EC635C', brandMixTo: '#D94B9C' });
    }
  } },
  { id: 'Clanker Light, changed accent', saved: { name: 'clanker-light', colors: { ...LIGHT_BASE, red: '#2469D8' } }, normalize: true },
  { id: 'Clanker Dark, LCARS status sweep', saved: { name: 'clanker-dark', bgPattern: 'clanker-lcars', bgEffectControls: { 'clanker-lcars': { visualMode: 'status-sweep' } } } },
  { id: 'saved Midnight, mono, compact', saved: { name: 'midnight', colors: { bg: '#0d1117', fg: '#c9d1d9', panel: '#161b22', border: '#30363d', red: '#f85149' }, font: 'mono', density: 'compact' }, normalize: true },
  { id: 'flat custom palette', saved: { name: 'lab', colors: { bg: '#101418', fg: '#E6EDF3', panel: '#161B22', border: '#30363D', red: '#2F81F7' }, font: 'serif', bgPattern: 'dots', bgEffectIntensity: 0.4 } },
];

const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

// Returns one line per token or class where first paint and the applied theme differ.
async function mismatches(boot, cases = CASES) {
  const out = [];
  await withCopalBrowser({ page: page(boot), cdpTimeoutMs: 60000 }, async ({ cdp, evaluate }) => {
    const until = async expression => {
      for (let attempt = 0; attempt < 400; attempt++) { if (await evaluate(expression).catch(() => false)) return; await new Promise(resolve => setTimeout(resolve, 25)); }
      throw new Error(`timeout: ${expression}`);
    };
    // The module has applied once it has written a token the boot script never writes.
    const APPLIED = "!!window.__theme && document.documentElement.style.getPropertyValue('--theme-radius-scale') !== ''";
    for (const item of cases) {
      await until(APPLIED);
      let stored = item.saved && item.normalize
        ? await evaluate(`JSON.stringify(window.__theme.normalizeThemeSnapshot(${JSON.stringify(item.saved)}))`)
        : JSON.stringify(item.saved);
      if (item.patch) { const record = JSON.parse(stored); item.patch(record); stored = JSON.stringify(record); }
      await evaluate(`localStorage.clear(); ${item.saved ? `localStorage.setItem('openclank-theme', ${JSON.stringify(stored)});` : ''} true`);
      await cdp('Page.reload');
      await new Promise(resolve => setTimeout(resolve, 150));
      await until(APPLIED);
      await new Promise(resolve => setTimeout(resolve, 150));
      const boot_ = await evaluate('window.__boot'), applied = await evaluate('window.__state()');
      for (const [name, value] of Object.entries(boot_.tokens)) {
        if (!same(value, applied.tokens[name] ?? '')) out.push(`${item.id}: ${name} first paint ${value}, applied ${applied.tokens[name] ?? '(unset)'}`);
      }
      if (boot_.body.join(' ') !== applied.body.join(' ')) out.push(`${item.id}: body classes first paint [${boot_.body}], applied [${applied.body}]`);
      if (boot_.html.join(' ') !== applied.html.join(' ')) out.push(`${item.id}: html classes first paint [${boot_.html}], applied [${applied.html}]`);
      item.applied = applied;
    }
  });
  return out;
}

test('what the boot script paints is what the theme module applies', async () => {
  assert.deepEqual(await mismatches(BOOT), []);
  const byId = Object.fromEntries(CASES.map(item => [item.id, item.applied]));
  // Body carries an accent only when it differs from the preset (the class default applies otherwise).
  assert.deepEqual(byId['saved Clanker Light'].bodyTokens, {}, 'the preset leaves no inline token on body');
  assert.deepEqual(byId['saved Clanker Dark'].bodyTokens, {}, 'the preset leaves no inline token on body');
  assert.deepEqual(byId['Clanker Light, changed accent'].bodyTokens,
    { '--red': '#2469D8', '--accent': '#2469D8', '--accent-primary': '#2469D8', '--color-accent': '#2469D8' },
    'a changed accent is mirrored onto body, and only the tokens that changed');
  assert.ok(byId['Clanker Dark, LCARS status sweep'].body.includes('bg-mode-lcars-status-sweep'));
  // No shim: the old preset values in a saved record are an explicit override until the record is edited.
  const old = byId['Clanker Light saved with the old preset values'];
  assert.deepEqual(old.bodyTokens, { '--red': '#F4B827', '--accent': '#F4B827', '--accent-primary': '#F4B827', '--color-accent': '#F4B827' });
  assert.deepEqual([old.tokens['--send-btn-bg'], old.tokens['--brand-color'], old.tokens['--brand-mix-to']], ['#F4B827', '#EC635C', '#D94B9C']);
});

test('the check fails when a boot fact drifts from the module', async () => {
  const drifted = BOOT.replace("classList.add('bg-mode-lcars-status-sweep')", "classList.add('bg-mode-lcars-sweep')")
    .replace('"clanker-light":{"bg":"#F3EEDB"', '"clanker-light":{"bg":"#F3EEDC"')
    .replace("hsl2h(40,Math.min(fH[1]+20,70),dk?72:42)", "hsl2h(41,Math.min(fH[1]+20,70),dk?72:42)");
  assert.notEqual(drifted, BOOT);
  const found = await mismatches(drifted, CASES.filter(item => ['name only, Clanker Light', 'Clanker Dark, LCARS status sweep'].includes(item.id)));
  for (const expected of [/name only, Clanker Light: --bg first paint #F3EEDC/, /--hl-string first paint/, /LCARS status sweep: body classes/]) {
    assert.ok(found.some(line => expected.test(line)), `no mismatch matches ${expected}:\n${found.join('\n')}`);
  }
});
