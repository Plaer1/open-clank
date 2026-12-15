// Data plumbing: what an owner leaves behind, what a hidden tab still asks
// the server, and what the request layer costs at page load.
//   flock <measure.lock> node tests/perf/run.mjs --scenario data-plumbing
//   flock <measure.lock> node tests/perf/run.mjs --scenario data-load [--static-root preimage]
// The request and subscription modules do not exist in the preimage, so
// `data-plumbing` has no baseline there (its cells report absent: true);
// `data-load` runs against both trees.
import { growth } from '../harness.mjs';

// Routes for the page below. Hits are counted here, on the server side, so a
// request the page starts while hidden is seen whatever the page reports.
const hits = { quick: 0, slow: 0, flaky: 0, doc: 0, events: 0 };
async function request(req, res) {
  const { pathname } = new URL(req.url, 'http://fixture');
  if (!pathname.startsWith('/api/perf/')) return false;
  const name = pathname.slice('/api/perf/'.length);
  const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  if (name === 'hits') { json(200, hits); return true; }
  if (name === 'reset') { for (const key of Object.keys(hits)) hits[key] = 0; json(200, {}); return true; }
  if (name in hits) hits[name] += 1;
  if (name === 'quick' || name === 'doc') json(200, { ok: true });
  else if (name === 'flaky') json(503, { detail: 'busy' });
  else if (name === 'slow') req.on('close', () => res.destroy()); // answers only by being aborted
  else if (name === 'events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    const timer = setInterval(() => res.write('event: tick\ndata: {}\n\n'), 50);
    req.on('close', () => clearInterval(timer));
  } else json(404, {});
  return true;
}

const HTML = `<main id="app"></main>
<script type="module">
  try {
    const { requestClient, createScope } = await import('/static/js/util/request.js');
    const { subscriptions, eventSourceConnect } = await import('/static/js/util/subscriptions.js');
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const quiet = promise => promise.catch(() => {});
    const open = (view) => {
      const { request, latest } = requestClient;
      const work = [
        request('/api/perf/slow', { owner: view }), request('/api/perf/slow', { owner: view }),
        request('/api/perf/flaky', { owner: view }),
        request('/api/perf/doc', { method: 'PUT', body: { n: 1 }, owner: view }),
        latest('list', signal => request('/api/perf/slow?list', { signal }), view),
      ].map(quiet);
      subscriptions.stream({ key: 'perf-events', owner: view, displayOnly: true, connect: eventSourceConnect('/api/perf/events', { events: ['tick'] }), onEvent() { window.__events += 1; } });
      subscriptions.poll({ key: 'perf-poll', owner: view, intervalMs: 100, read: signal => request('/api/perf/quick', { signal, dedupe: false }), onValue() { window.__polls += 1; } });
      return work;
    };
    window.__events = 0; window.__polls = 0;
    window.__cycle = async (count) => {
      for (let i = 0; i < count; i += 1) {
        const view = createScope();
        const work = open(view);
        await pause(40);
        view.dispose();
        await Promise.all(work);
      }
      await pause(50);
      return { request: requestClient.stats(), subscriptions: subscriptions.stats() };
    };
    window.__hold = () => { window.__view = createScope(); open(window.__view); };
    window.__release = () => window.__view.dispose();
  } catch (error) { window.__absent = String(error && error.message || error); }
  window.__ready = true;
</script>`;

const VIEWPORT = { width: 1280, height: 800 };
const serverHits = context => context.evaluate(`fetch('/api/perf/hits').then(response => response.json())`);

const LOAD_HTML = `<script type="module" src="/static/js/i18n.js"></script>
<script type="module" src="/static/js/storage.js"></script>
<script type="module">
  const wait = () => (window.openClankI18n && document.documentElement.lang ? (window.__readyAt = performance.now(), window.__ready = true) : setTimeout(wait, 5));
  wait();
</script>`;

export default [{
  name: 'data-plumbing',
  about: 'request and subscription layer in a real page at 1280x800: 50 open/close cycles of an owner (growth of live counts), and server requests seen in 2 s visible against 2 s hidden',
  html: HTML,
  ready: 'window.__ready === true',
  request,
  cells: () => [{ id: 'owner-cycles', viewport: VIEWPORT }, { id: 'hidden-tab', viewport: VIEWPORT }],
  async run(context, { id, viewport }) {
    await context.load(viewport, 'window.__ready === true');
    const absent = await context.evaluate('window.__absent || ""');
    if (absent) return { absent: true, reason: absent };
    if (id === 'owner-cycles') {
      // Two warm-up cycles create what is made once.
      await context.evaluate('window.__cycle(2)');
      await context.delay(700);
      const before = await context.measure(300);
      const stats = await context.evaluate('window.__cycle(50)');
      await context.delay(700);
      const after = await context.measure(300);
      return { before: before.live, after: after.live, growth: growth(before, after), stats };
    }
    await context.evaluate(`fetch('/api/perf/reset')`);
    await context.evaluate('window.__hold()');
    await context.delay(2000);
    const visible = await serverHits(context);
    await context.setHidden(true);
    await context.delay(300); // requests already on the wire may still land
    const settled = await serverHits(context);
    await context.delay(2000);
    const hidden = await serverHits(context);
    await context.setHidden(false);
    await context.delay(500);
    const back = await serverHits(context);
    await context.evaluate('window.__release()');
    return {
      visible2s: { polls: visible.quick, streamOpens: visible.events },
      hidden2s: { polls: hidden.quick - settled.quick, streamOpens: hidden.events - settled.events },
      after500msVisible: { polls: back.quick - hidden.quick, streamOpens: back.events - hidden.events },
    };
  },
}, {
  name: 'data-load',
  about: 'fresh load of i18n.js and storage.js (the modules of this slice that the login page loads) at 1280x800, three times: requests, bytes, time to ready',
  html: LOAD_HTML,
  ready: 'window.__ready === true',
  cells: () => [1, 2, 3].map(n => ({ id: `load-${n}`, viewport: VIEWPORT })),
  async run(context, { viewport }) {
    await context.load(viewport, 'window.__ready === true');
    const metrics = Object.fromEntries((await context.cdp('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
    const page = await context.evaluate(`(() => {
      const resources = performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.startsWith('/static/'));
      return {
        readyMs: Math.round(window.__readyAt),
        staticRequests: resources.length,
        scriptRequests: resources.filter(entry => entry.name.endsWith('.js')).length,
        staticBytes: resources.reduce((sum, entry) => sum + entry.decodedBodySize, 0),
        scriptBytes: resources.filter(entry => entry.name.endsWith('.js')).reduce((sum, entry) => sum + entry.decodedBodySize, 0),
        failedRequests: resources.filter(entry => entry.responseStatus >= 400).length,
      };
    })()`);
    return { ...page, scriptMs: Math.round(metrics.ScriptDuration * 1000), taskMs: Math.round(metrics.TaskDuration * 1000) };
  },
}];
