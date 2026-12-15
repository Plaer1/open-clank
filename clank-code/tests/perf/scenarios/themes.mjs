// Theme apply scenarios: what applying the active theme again costs and
// changes, and what 20 switches between six themes cost and leave behind.
// The page is the real stylesheet, the theme popup markup of the live
// index.html, 1500 transcript-like nodes (so a style recalculation has
// something to recalculate) and the real theme module graph.
// Before/after: run with --static-root <a kept copy of static/> and without.
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, growth } from '../harness.mjs';
import { THEME_READY } from './backgrounds.mjs';

const index = fs.readFileSync(path.join(APP_ROOT, 'static/index.html'), 'utf8');
const popupStart = index.indexOf('<!-- Theme Popup (floating panel) -->');
const POPUP = index.slice(popupStart, index.indexOf('<div id="mobile-backdrop">', popupStart));

const HTML = `<meta name="theme-color" content="#000"><link rel="stylesheet" href="/static/style.css">
<main id="chat-container"><div id="chat-history"></div></main>${POPUP}
<script>
  { const history = document.getElementById('chat-history');
    for (let i = 0; i < 300; i++) {
      const message = document.createElement('div');
      message.className = i % 2 ? 'msg msg-ai' : 'msg msg-user';
      message.innerHTML = '<div class="role">model</div><div class="body"><p>Text <code>code</code> <a href="#">link</a></p></div>';
      history.append(message);
    } }
  window.__watch = () => {
    const records = [];
    const observer = new MutationObserver(list => records.push(...list));
    observer.observe(document.documentElement, { attributes: true, attributeOldValue: true });
    observer.observe(document.body, { attributes: true, attributeOldValue: true, childList: true });
    observer.observe(document.head, { childList: true, subtree: true, attributes: true, attributeOldValue: true });
    return () => {
      records.push(...observer.takeRecords()); observer.disconnect();
      let changes = 0, rewrites = 0;
      records.forEach((record, at) => {
        if (record.type !== 'attributes') { changes++; return; }
        const later = records.slice(at + 1).find(next => next.type === 'attributes' && next.target === record.target && next.attributeName === record.attributeName);
        const after = later ? later.oldValue : record.target.getAttribute(record.attributeName);
        if (after === record.oldValue) rewrites++; else changes++;
      });
      return { changes, rewrites };
    };
  };
</script>
<script type="module">
  import * as theme from '/static/js/theme.js';
  window.__theme = theme;
  window.__ready = true;
</script>`;

const LAB = { bg: '#101418', fg: '#E6EDF3', panel: '#161B22', border: '#30363D', red: '#2F81F7' };
const STOPS = { 'clanker-light': [null, 'clanker-kene-weave'], midnight: [null, 'rain'], lab: [LAB, 'dots'],
  lavender: [null, 'none'], cute: [null, 'sparkles'], 'clanker-dark': [null, 'clanker-signal-weave'] };
const apply = name => `window.__theme.applyTheme(${JSON.stringify(name)}, ${JSON.stringify(STOPS[name][0])}, { persist: false, storedOptions: { bgPattern: ${JSON.stringify(STOPS[name][1])} } })`;
const VIEWPORT = { width: 1280, height: 800 };
const metrics = async context => Object.fromEntries((await context.cdp('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
const round = value => Math.round(value * 100) / 100;

// Runs `body` (page code that applies themes and reads one computed value after each), and
// returns its cost: script time inside the loop and the engine's style and layout work.
async function cost(context, body) {
  const before = await metrics(context);
  const loopMs = await context.evaluate(`(() => { const t0 = performance.now(); ${body}; return performance.now() - t0; })()`);
  const after = await metrics(context);
  return { loopMs: round(loopMs), styleRecalcs: after.RecalcStyleCount - before.RecalcStyleCount,
    styleMs: round((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000),
    layouts: after.LayoutCount - before.LayoutCount, layoutMs: round((after.LayoutDuration - before.LayoutDuration) * 1000) };
}
const READ = "getComputedStyle(document.body).getPropertyValue('--bg')";

export default [{
  name: 'themes-reapply',
  about: 'the active theme applied 20 more times at 1280x800 (300 transcript messages): loop time, style and layout work, page-level mutations, growth of live counts',
  html: HTML,
  ready: THEME_READY,
  cells: () => ['clanker-dark', 'clanker-light', 'midnight'].map(theme => ({ id: theme, viewport: VIEWPORT, theme })),
  async run(context, { viewport, theme }) {
    await context.load(viewport, THEME_READY);
    await context.evaluate(`!!${apply(theme)}`);
    await context.delay(800);
    const before = await context.counts();
    await context.evaluate('window.__stop = window.__watch(); true');
    const reapply = await cost(context, `for (let i = 0; i < 20; i++) { ${apply(theme)}; ${READ}; }`);
    const mutations = await context.evaluate('window.__stop()');
    await context.delay(500);
    const after = await context.counts();
    return { reapply, pageChanges: mutations.changes, pageRewrites: mutations.rewrites,
      bodyInlineTokens: await context.evaluate('document.body.style.length'), growth: growth(before, after) };
  },
}, {
  name: 'themes-switch',
  about: '20 switches through six themes at 1280x800 (300 transcript messages), ending on the start theme: loop time, style and layout work, growth of live counts, whether the page-level state equals the start',
  html: HTML,
  ready: THEME_READY,
  cells: () => ['clanker-dark', 'clanker-light'].map(theme => ({ id: theme, viewport: VIEWPORT, theme })),
  async run(context, { viewport, theme }) {
    await context.load(viewport, THEME_READY);
    const names = Object.keys(STOPS).filter(name => name !== theme);
    for (const name of [...names, theme]) { await context.evaluate(`!!${apply(name)}`); await context.delay(40); }
    await context.delay(800);
    const state = `JSON.stringify([[...document.documentElement.classList].sort(), [...document.documentElement.style].sort().map(n => n + ':' + document.documentElement.style.getPropertyValue(n)),
      [...document.body.classList].sort(), [...document.body.style].sort().map(n => n + ':' + document.body.style.getPropertyValue(n)), document.querySelectorAll('style').length, document.querySelectorAll('canvas').length])`;
    const start = await context.evaluate(state);
    const before = await context.counts();
    const order = Array.from({ length: 20 }, (_, i) => i === 19 ? theme : names[i % names.length]);
    const switching = await cost(context, order.map(name => `${apply(name)}; ${READ};`).join(' '));
    await context.delay(800);
    const after = await context.counts();
    return { switching, sameStateAsStart: await context.evaluate(state) === start, growth: growth(before, after) };
  },
}];
