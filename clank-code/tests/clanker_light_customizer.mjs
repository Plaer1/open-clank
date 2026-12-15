#!/usr/bin/env node
// Appearance customizer: the Starfield settings stay inside their card and
// never overlap the rest of the Appearance panel, at three viewport widths,
// in a narrow Settings window, and with the advanced controls shown.

import assert from 'node:assert/strict';
import test from 'node:test';
import { CUSTOMIZER_LAYOUT, SURFACES, openSurface, sleep, withShell } from './clanker_light_surfaces.mjs';

const surface = SURFACES.find(item => item.id === 'customizer-starfield');
const ADVANCED = `(() => { const row = [...document.querySelectorAll('#theme-bg-effect-controls .theme-effect-toggle')].find(node => /Advanced/.test(node.textContent)); row?.querySelector('input').click(); return !!row; })()`;

async function layout(css = '') {
  const results = [];
  await withShell({ css }, async ctx => {
    await openSurface(ctx, surface);
    const measure = async label => results.push({ label, ...(await ctx.evaluate(CUSTOMIZER_LAYOUT)) });
    for (const [width, height] of [[1280, 800], [760, 700], [390, 800]]) { await ctx.size(width, height); await sleep(400); await measure(`viewport ${width}`); }
    await ctx.size(1280, 800);
    assert.equal(await ctx.evaluate(ADVANCED), true, 'Starfield has an Advanced settings switch');
    await sleep(600);
    await measure('advanced');
    for (const width of [320, 460]) {
      await ctx.evaluate(`(() => { const modal = document.querySelector('#settings-modal .modal-content'); modal.style.width = '${width}px'; modal.style.height = '420px'; modal.style.maxWidth = 'none'; })()`);
      await sleep(300);
      await measure(`settings window ${width}`);
    }
  });
  return results;
}

test('Starfield settings do not clip or overlap in the Appearance customizer', async () => {
  const results = await layout();
  assert(results[0].controls >= 12 && results.find(item => item.label === 'advanced').controls > results[0].controls, 'the Starfield controls and the advanced controls rendered');
  assert.deepEqual(results.filter(item => item.problems.length).map(item => `${item.label}: ${item.problems.join('; ')}`), []);
});

test('the layout check fails when the theme card is height-limited', async () => {
  const results = await layout('#settings-theme-surface { max-height: 260px; }');
  assert(results.every(item => item.problems.some(line => /overlap|escapes/.test(line))), JSON.stringify(results.map(item => [item.label, item.problems])));
});
