#!/usr/bin/env node
// Clanker Light: computed text and icon colours against the composited
// backdrop (4.5:1 text, 3:1 large text and icons), and no literal colour in a
// rule that paints a visible element. CLANKER_LIGHT_ALL=1 walks every surface.

import assert from 'node:assert/strict';
import test from 'node:test';
import { SURFACES, eachSurface, withLogin } from './clanker_light_surfaces.mjs';

const QUICK = ['welcome', 'sidebar-expanded', 'sidebar-compact', 'chat-tools', 'menu-model', 'settings-appearance',
  'customizer-starfield', 'toast-error', 'orb-editor', 'usage'];
const pick = process.env.CLANKER_LIGHT_ALL ? SURFACES : SURFACES.filter(surface => QUICK.includes(surface.id));

async function audit(surfaces, { css = '', login = false } = {}) {
  const contrast = [], raw = [];
  const collect = async (ctx, id) => {
    for (const failure of (await ctx.evaluate('window.__clContrast()')).failures) contrast.push({ surface:id, ...failure });
    for (const hit of await ctx.evaluate('window.__clRawColours()')) if (hit.kind === 'raw') raw.push({ surface:id, ...hit });
  };
  if (login) await withLogin({ css }, ctx => collect(ctx, 'login'));
  const notRendered = await eachSurface({ css }, surfaces, (ctx, surface) => collect(ctx, surface.id));
  return { contrast, raw, notRendered };
}
const lines = (items, format) => [...new Set(items.map(format))].slice(0, 40).join('\n');

test('Clanker Light text and icons meet contrast, and no visible rule carries a literal colour', async () => {
  const { contrast, raw, notRendered } = await audit(pick, { login:true });
  assert.deepEqual(notRendered, [], 'every listed surface renders in the fixture');
  assert.equal(contrast.length, 0, `contrast failures:\n${lines(contrast, f => `${f.surface}: ${f.selector} ${f.fg} on ${f.bg} = ${f.ratio}:1 (needs ${f.need})`)}`);
  assert.equal(raw.length, 0, `literal colours:\n${lines(raw, h => `${h.surface}: ${h.selector} { ${h.prop}: ${h.colour} }`)}`);
});

test('the checks fail when one rule is broken on purpose', async () => {
  const chat = SURFACES.filter(surface => surface.id === 'chat-tools');
  // A faded timestamp and a hard-coded border colour, as the pass removed.
  const broken = await audit(chat, { css:`body.theme-clanker-light .role-timestamp { color: #B9B8AE !important; }
    body.theme-clanker-light .msg-ai { border-left-color: #123456; }` });
  assert(broken.contrast.some(f => /role-timestamp/.test(f.selector) && f.ratio < 4.5), 'the contrast check reports the faded timestamp');
  assert(broken.raw.some(h => h.colour === '#123456' && /msg-ai/.test(h.selector)), 'the scan reports the literal border colour');
});
