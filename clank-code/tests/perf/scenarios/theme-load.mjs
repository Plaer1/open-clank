// Startup cost of the theme module graph and stylesheet: one fresh load per
// cell, five cells, served from localhost without caching. It shows request
// count, bytes and main-thread time; it does not show network latency.
import { THEME_READY } from './backgrounds.mjs';

const HTML = `<meta name="theme-color" content="#000"><link rel="stylesheet" href="/static/style.css">
<main id="chat-container"></main>
<script type="module">
  import * as theme from '/static/js/theme.js';
  window.__theme = theme;
  window.__readyAt = performance.now();
  window.__ready = true;
</script>`;

export default {
  name: 'theme-load',
  about: 'fresh load of style.css and the theme.js module graph at 1280x800, five times: requests, bytes, time to ready, main-thread time',
  html: HTML,
  ready: THEME_READY,
  cells: () => [1, 2, 3, 4, 5].map(n => ({ id: `load-${n}`, viewport: { width: 1280, height: 800 } })),
  async run(context, { viewport }) {
    const metrics = async () => Object.fromEntries((await context.cdp('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
    await context.load(viewport, THEME_READY);
    // The engine starts these counters again with each new document, so the
    // figures after the load are the load's own.
    const after = await metrics();
    const page = await context.evaluate(`(() => {
      const resources = performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.startsWith('/static/'));
      const navigation = performance.getEntriesByType('navigation')[0];
      return {
        readyMs: Math.round(window.__readyAt),
        domContentLoadedMs: Math.round(navigation.domContentLoadedEventEnd),
        loadEventMs: Math.round(navigation.loadEventEnd),
        staticRequests: resources.length,
        scriptRequests: resources.filter(entry => entry.name.endsWith('.js')).length,
        staticBytes: resources.reduce((sum, entry) => sum + entry.decodedBodySize, 0),
        failedRequests: performance.getEntriesByType('resource').filter(entry => entry.responseStatus >= 400).length,
      };
    })()`);
    return { ...page, scriptMs: Math.round(after.ScriptDuration * 1000), taskMs: Math.round(after.TaskDuration * 1000),
      styleAndLayoutMs: Math.round((after.RecalcStyleDuration + after.LayoutDuration) * 1000), live: await context.counts() };
  },
};
