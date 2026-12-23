// Measure Orb-side lifecycle growth across complete PhotoCraft document opens.
// The frame owns its WASM heap. DOM counters here measure the host only.
import { installOrbProbe, orbCounts, orbGrowth } from './orb.mjs';
const { withShell, sleep } = await import('../../clanker_light_surfaces.mjs');

const CYCLES = 20;
const SETUP = `(async () => {
  window.__photo = await import('/static/js/editor/photoCraft.js');
  window.__registry = (await import('/static/js/editor/imageSession.js')).createImageSessionRegistry();
  return true;
})()`;
const OPEN = `(async () => {
  const root = window.__photoRoot = document.createElement('div');
  root.style.cssText = 'position:fixed;inset:0;z-index:9999';
  document.body.append(root);
  const pane = document.createElement('div');
  pane.style.height = '100%';
  root.append(pane);
  const session = window.__photoSession = __registry.open({scope:{accountId:'fixture',workspaceId:'demo'}});
  const runtime = __photo.createImageRuntime({root:pane,windowRoot:root,session,viewId:'first',
    lifetime:{add(){}},authority:{validateScope:()=>true}});
  runtime.setVisible(true);
  const sample=document.createElement('canvas');
  sample.width=1024;sample.height=768;
  sample.getContext('2d').fillRect(200,100,300,400);
  const blob=await new Promise(resolve=>sample.toBlob(resolve));
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
  await runtime.openAttachmentSource(blob,'Fixture.png',{digest});
  return runtime.isEditorOpen();
})()`;
async function cycle(ctx, settleMs = 1200) {
  if (!await ctx.evaluate(OPEN)) throw new Error('the editor did not open');
  await sleep(settleMs);
  await ctx.evaluate(`__photoRoot.querySelector('iframe').contentDocument.querySelector('canvas').focus()`);
  for (const type of ['keyDown','keyUp']) {
    await ctx.cdp('Input.dispatchKeyEvent',{type,key:'j',code:'KeyJ',windowsVirtualKeyCode:74,modifiers:2});
  }
  await ctx.waitFor(`__photoSession.isDirty()`);
  const closed=await ctx.evaluate(`(() => {
    const ok = __photoSession.dispose() && !__photoRoot.querySelector('iframe');
    __photoRoot.remove();
    delete window.__photoRoot;
    delete window.__photoSession;
    return ok;
  })()`);
  if (!closed) throw new Error('PhotoCraft remained mounted');
  await sleep(150);
}

export default {
  name: 'canvas-editor',
  about: `image editor at 1280x800, Clanker Dark: opened on a transparent 1024x768 document, duplicate layer, closed; once, then ${CYCLES} more times; growth of live counts over the ${CYCLES} cycles`,
  html: '',
  cells: () => [{ id: 'image-editor', viewport: { width: 1280, height: 800 } }],
  async run(_context, cell) {
    let result;
    await withShell({ softwareWebGL:true, theme: 'clanker-dark', width: cell.viewport.width, height: cell.viewport.height }, async ctx => {
      await installOrbProbe(ctx, { sites: process.argv.includes('--sites') });
      await ctx.evaluate(SETUP);
      await cycle(ctx, 1200);
      await sleep(500);
      const before = await orbCounts(ctx);
      for (let i = 0; i < CYCLES; i++) await cycle(ctx);
      await sleep(500);
      const after = await orbCounts(ctx);
      const pick = live => ({ canvases: live.canvases, canvasPixels: live.canvasPixels, listeners: live.listeners, listenersTracked: live.listenersTracked,
        observersLive: live.observersLive, intervals: live.intervals, domNodes: live.domNodes, heapBytes: live.heapBytes });
      result = { cycles: CYCLES, growth: orbGrowth(before, after), before: pick(before), after: pick(after), canvasList: after.canvasList,
        staticRoot: process.env.CLANKER_LIGHT_STATIC_ROOT || 'live' };
    });
    return result;
  },
};
