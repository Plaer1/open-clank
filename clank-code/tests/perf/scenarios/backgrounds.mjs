// Background scenarios: idle cost of every pattern, and growth under
// re-apply, theme switching and pattern switching.
import { growth } from '../harness.mjs';

// The list theme.js clears in applyBgPattern (_BG_CLASSES) plus 'none'. It is
// not exported by theme.js; a pattern missing here is simply not measured, and
// a name theme.js does not know fails its cell (the body class never appears).
export const PATTERNS = ['none', 'dots', 'clanker-starfield', 'clanker-routefield', 'clanker-kene-weave', 'clanker-signal-weave',
  'clanker-lcars', 'clanker-gem-drift', 'clanker-emoji-drift', 'clanker-matrix-rain', 'clanker-emoji-rain', 'clanker-sweep',
  'clanker-blueprint', 'synapse', 'rain', 'constellations', 'perlin-flow', 'petals', 'sparkles', 'embers'];
export const THEMES = ['clanker-dark', 'clanker-light'];
export const SIZES = [{ width: 1280, height: 800 }, { width: 3440, height: 1440 }];
const SMALL = SIZES[0];

// The real stylesheet and the real theme module graph; no stubbed module.
export const THEME_HTML = `<meta name="theme-color" content="#000"><link rel="stylesheet" href="/static/style.css">
<main id="chat-container"></main>
<script type="module">
  import * as theme from '/static/js/theme.js';
  window.__theme = theme;
  window.__ready = true;
</script>`;
// Startup hydration (no account in the fixture) applies the default theme once.
export const THEME_READY = "window.__ready === true && document.body.classList.contains('theme-clanker-dark')";
const quote = JSON.stringify;
export const applyExpression = (theme, pattern) =>
  `!!window.__theme.applyTheme(${quote(theme)}, null, { persist: false, storedOptions: { bgPattern: ${quote(pattern)} } })`;
// Patterns drawn by CSS alone; every other pattern mounts <pattern>-canvas.
export const CSS_PATTERNS = ['dots', 'clanker-sweep', 'clanker-blueprint'];
export const appliedExpression = (theme, pattern) => `document.body.classList.contains(${quote(`theme-${theme}`)}) && `
  + (pattern === 'none' ? "![...document.body.classList].some(name => name.startsWith('bg-pattern-'))"
    : `document.body.classList.contains(${quote(`bg-pattern-${pattern}`)})`
      + (CSS_PATTERNS.includes(pattern) ? '' : ` && document.getElementById(${quote(`${pattern}-canvas`)})?.isConnected === true`));

export async function applyBackground(context, theme, pattern) {
  if (!await context.evaluate(applyExpression(theme, pattern))) throw new Error(`applyTheme refused ${theme}`);
  await context.waitFor(appliedExpression(theme, pattern), 3000).catch(() => { throw new Error(`${theme} / ${pattern} is not the applied state`); });
}

const SETTLE_MS = 1000;
const common = { html: THEME_HTML, ready: THEME_READY, probe: { seed: 20261206 } };
const smallCells = () => PATTERNS.map(pattern => ({ id: pattern, pattern, viewport: SMALL }));

export default [{
  ...common,
  name: 'backgrounds',
  about: 'each pattern x Clanker Dark/Light x 1280x800 and 3440x1440: idle 4 s, window blurred 2 s, tab hidden 1.5 s',
  cells: () => SIZES.flatMap(viewport => THEMES.flatMap(theme => PATTERNS.map(pattern => (
    { id: `${viewport.width}x${viewport.height}/${theme}/${pattern}`, viewport, theme, pattern })))),
  async run(context, { theme, pattern }) {
    await applyBackground(context, theme, pattern);
    await context.delay(SETTLE_MS);
    const idle = await context.measure(4000);
    if (!await context.evaluate(appliedExpression(theme, pattern))) throw new Error('theme or pattern changed during the idle window');
    await context.setBlurred(true);
    await context.delay(200);
    const blurred = await context.measure(2000);
    await context.setBlurred(false);
    await context.setHidden(true);
    await context.delay(200);
    const hidden = await context.measure(1500);
    await context.setHidden(false);
    return { idle, blurred, hidden };
  },
}, {
  ...common,
  name: 'background-reapply',
  about: 'each pattern on Clanker Dark at 1280x800: the same theme and pattern applied 20 more times; growth of live counts',
  cells: smallCells,
  async run(context, { pattern }) {
    await applyBackground(context, 'clanker-dark', pattern);
    await context.delay(SETTLE_MS);
    await context.evaluate("window.__firstCanvas = document.querySelector('canvas[data-background-effect-canvas], body > canvas')");
    const before = await context.measure(1000);
    for (let i = 0; i < 20; i++) { await applyBackground(context, 'clanker-dark', pattern); await context.delay(50); }
    await context.delay(500);
    const after = await context.measure(1000);
    const sameCanvas = await context.evaluate("document.querySelector('canvas[data-background-effect-canvas], body > canvas') === window.__firstCanvas");
    return { before, after, growth: growth(before, after), sameCanvas };
  },
}, {
  ...common,
  name: 'theme-switch',
  about: 'each pattern at 1280x800: Clanker Dark and Light alternated 20 times, ending on Dark; growth of live counts',
  cells: smallCells,
  async run(context, { pattern }) {
    await applyBackground(context, 'clanker-dark', pattern);
    await context.delay(SETTLE_MS);
    const before = await context.measure(1000);
    for (let i = 0; i < 20; i++) { await applyBackground(context, THEMES[(i + 1) % 2], pattern); await context.delay(50); }
    await context.delay(500);
    const after = await context.measure(1000);
    return { before, after, growth: growth(before, after) };
  },
}, {
  ...common,
  name: 'pattern-cycle',
  about: 'each theme at 1280x800: the whole pattern list applied twice in order, 250 ms each, ending on none; growth and what each switch leaves',
  cells: () => THEMES.map(theme => ({ id: theme, theme, viewport: SMALL })),
  async run(context, { theme }) {
    await applyBackground(context, theme, 'none');
    await context.delay(SETTLE_MS);
    const before = await context.measure(1000);
    const steps = [];
    for (const pattern of [...PATTERNS.slice(1), 'none', ...PATTERNS.slice(1), 'none']) {
      await applyBackground(context, theme, pattern);
      await context.delay(250);
      const live = await context.counts();
      steps.push({ pattern, rafPending: live.rafPending, intervals: live.intervals, listeners: live.listeners, observersLive: live.observersLive,
        canvases: live.canvases, canvasesConnected: live.canvasesConnected, canvasPixels: live.canvasPixels });
    }
    await context.delay(500);
    const after = await context.measure(1000);
    return { before, after, growth: growth(before, after), steps };
  },
}];
