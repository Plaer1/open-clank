// Orb editor and graph: closing the window releases the mounted shell, and the
// menus keep their keyboard contract. Whole shell with stubbed /api answers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { withShell, sleep } from './clanker_light_surfaces.mjs';
import { ORB_VIEWS, ORB_OPEN, ORB_CLOSE, ORB_CLOSED, orbCycle, orbDetachedTrees } from './perf/scenarios/orb.mjs';

const CYCLES = 6;
const view = id => ORB_VIEWS.find(item => item.id === id);
const MENU = `document.querySelector('#copal-notes-modal details.copal-leaf-menu')`;

for (const id of ['editor', 'graph']) {
  test(`${id}: ${CYCLES} open/close cycles keep at most the last shell alive`, { timeout:180000 }, async () => {
    await withShell({ theme:'clanker-dark' }, async ctx => {
      await orbCycle(ctx, view(id), { settleMs:1500 });
      for (let i = 0; i < CYCLES; i++) await orbCycle(ctx, view(id));
      await sleep(400);
      const trees = await orbDetachedTrees(ctx);
      const kept = Object.entries(trees).filter(([name]) => /copal-notes-workspace|files-shell|copal-editor-files-explorer|copal-graph/.test(name));
      for (const [name, count] of kept) assert.ok(count <= 1, `${count} detached "${name}" trees are alive after ${CYCLES} cycles`);
    });
  });
}

test('editor menu: opens, closes with Escape, and registers again after it was detached', { timeout:120000 }, async () => {
  await withShell({ theme:'clanker-dark' }, async ctx => {
    await ctx.evaluate(`(async () => { ${view('editor').open}; return true; })()`);
    await ctx.waitFor(ORB_OPEN);
    await ctx.waitFor(`!!${MENU}`);
    const openAndEscape = async label => {
      await ctx.evaluate(`(() => { const summary = ${MENU}.querySelector('summary'); summary.focus(); summary.click(); })()`);
      await ctx.waitFor(`${MENU}.open === true`, 5000);
      await sleep(100);
      await ctx.key('Escape');
      await ctx.waitFor(`${MENU}.open === false`, 5000).catch(() => assert.fail(`${label}: Escape did not close the menu`));
      assert.equal(await ctx.evaluate(`!!document.querySelector('#copal-notes-modal:not(.hidden)')`), true, `${label}: Escape closed the window instead of the menu`);
    };
    await openAndEscape('first use');

    // Detach the menu, let the registry sweep it, attach it again.
    const swept = await ctx.evaluate(`(async () => {
      const registry = await import('/static/js/copal/inputContext.js');
      const menu = ${MENU}, parent = menu.parentNode, next = menu.nextSibling;
      menu.remove();
      const pruned = registry.pruneDetachedInputContexts();
      const gone = registry.getInputContextEntry(menu) === null;
      parent.insertBefore(menu, next);
      return { pruned, gone };
    })()`);
    assert.ok(swept.pruned >= 1 && swept.gone, 'the detached menu was not swept from the registry');
    await openAndEscape('after re-attach');
    assert.equal(await ctx.evaluate(`(async () => (await import('/static/js/copal/inputContext.js')).getInputContextEntry(${MENU}) !== null)()`), true,
      'the re-attached menu did not register again when used');
  });
});

// Page-level listeners of the editor shell (copal/notesFeature.js `noteShellScope`).
const PAGE_LISTENERS = `(() => {
  const live = window.__orbPageListeners = { pagehide:0, beforeunload:0, 'openclank:languagechange':0, media:0 };
  const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener;
  const key = (target, type) => target instanceof MediaQueryList ? (type === 'change' ? 'media' : null)
    : (target === window || target === document) && type in live ? type : null;
  const seen = new WeakMap();
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    const name = key(this, type);
    if (name && listener && !seen.get(listener)?.has(this)) { (seen.get(listener) || seen.set(listener, new WeakSet()).get(listener)).add(this); live[name] += 1; }
    return add.call(this, type, listener, options);
  };
  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    const name = key(this, type);
    if (name && listener && seen.get(listener)?.has(this)) { seen.get(listener).delete(this); live[name] -= 1; }
    return remove.call(this, type, listener, options);
  };
})();`;

test('editor shell: page, language and breakpoint listeners are bound while open and released on close', { timeout:120000 }, async () => {
  await withShell({ theme:'clanker-dark' }, async ctx => {
    await ctx.cdp('Page.addScriptToEvaluateOnNewDocument', { source:PAGE_LISTENERS });
    await ctx.reset();
    const read = () => ctx.evaluate('({ ...window.__orbPageListeners })');
    const closed = await read();
    for (let cycle = 1; cycle <= 2; cycle++) {
      await ctx.evaluate(`(async () => { ${view('editor').open}; return true; })()`);
      await ctx.waitFor(ORB_OPEN);
      await ctx.waitFor(`!!document.querySelector('#copal-notes-modal .copal-notes-workspace')`);
      const open = await read();
      assert.deepEqual({ pagehide:open.pagehide - closed.pagehide, beforeunload:open.beforeunload - closed.beforeunload,
        language:open['openclank:languagechange'] - closed['openclank:languagechange'], media:open.media - closed.media },
        { pagehide:1, beforeunload:1, language:1, media:2 }, `cycle ${cycle}: the open editor does not hold exactly its five page listeners`);
      await ctx.evaluate(ORB_CLOSE);
      await ctx.waitFor(ORB_CLOSED);
      await sleep(150);
      assert.deepEqual(await read(), closed, `cycle ${cycle}: page listeners stayed bound after the editor closed`);
    }
  });
});
