// Shared Clanker Light fixture: loads the real shell and login page in the
// disposable browser, opens each surface, and carries the in-page audits used
// by tests/clanker_light_*.mjs. Run directly to capture screenshots:
//   node tests/clanker_light_surfaces.mjs capture <outDir> [surface-regex] [themes] [sizes]
//   node tests/clanker_light_surfaces.mjs audit <outDir> [surface-regex]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

export const BRAND_HUES = ['#62C7E8', '#F6BE48', '#A8DE53', '#FF776E', '#ED6AB0', '#B7A7E8'];
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const SESSIONS = [
  { id:'chat-a', name:'Alpha chat', model:'fixture-model', endpoint_url:'browser://model', archived:false, message_count:4 },
  { id:'chat-b', name:'Beta chat with a longer name than the row', model:'fixture-model', endpoint_url:'browser://model', archived:false, message_count:1, favorite:true },
  { id:'chat-c', name:'Gamma chat', model:'fixture-model', endpoint_url:'browser://model', archived:false, message_count:1 },
];
const MARKDOWN = [
  '## Every message kind', '',
  'Here is **bold**, *italic*, `inline code`, and a [link](https://example.test).', '',
  '> A quoted line.', '',
  '```js', 'const answer = 42; // comment', 'function hi(name) { return `hi ${name}`; }', 'class Box { static n = null; }', '```', '',
  '| Col A | Col B |', '|---|---|', '| 1 | two |', '',
  '- item one', '- item two', '', '1. first', '2. second',
].join('\n');
const HISTORY = [
  { role:'user', content:'Show me every message kind.' },
  { role:'assistant', content:MARKDOWN, metadata:{
    thinking:'First I consider the request, then I answer.', thinking_time:3,
    web_sources:[{ title:'Example source', url:'https://example.test/a' }],
    tool_events:[
      { round:1, tool:'bash', command:'ls -la', output:'total 3\nfile.txt', exit_code:0 },
      { round:1, tool:'edit_file', exit_code:0, diff:{ file:'src/app.js', added:2, removed:1, text:'--- a/src/app.js\n+++ b/src/app.js\n@@ -1 +1,2 @@\n-old line\n+new line\n+more\n context' } },
      { round:1, tool:'bash', command:'false', output:'error: no such file', exit_code:1 },
    ],
  } },
  { role:'user', content:'Thanks.' },
  { role:'assistant', content:'A plain reply with nothing special in it.' },
];

// CLANKER_LIGHT_STATIC_ROOT=<dir containing static/> serves every static file
// except the theme-owned ones below from that directory, so a capture is not
// disturbed by scripts another worker is editing. CLANKER_LIGHT_OWNED_ROOT
// serves the theme-owned files and the two pages from a directory too (a kept
// copy of the tree, for a before capture); unset, they come from the working tree.
const STATIC_ROOT = process.env.CLANKER_LIGHT_STATIC_ROOT || '';
const OWNED_ROOT = process.env.CLANKER_LIGHT_OWNED_ROOT || '';
const OWNED = /^\/static\/(?:style\.css|login\.html|index\.html|css\/[^/]+\.css|js\/(?:theme|themeDefaults|themeEmojiAssets|colorPicker)\.js|js\/(?:theme|color)\/.+)$/;
const pageFile = name => path.join(OWNED_ROOT || '.', 'static', name);

function apiStub(extra) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://fixture');
    const p = url.pathname;
    const from = p.startsWith('/static/') ? (OWNED.test(p) ? OWNED_ROOT : STATIC_ROOT) : '';
    if (from) {
      const file = path.resolve(from, `.${p}`);
      if (!file.startsWith(path.resolve(from, 'static') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return true; }
      res.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.svg') ? 'image/svg+xml' : file.endsWith('.json') ? 'application/json' : file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
      res.end(fs.readFileSync(file)); return true;
    }
    if (!p.startsWith('/api/')) return false;
    res.setHeader('content-type', 'application/json');
    let body = '{}';
    if (extra && (body = extra(p, url)) != null) { res.end(body); return true; }
    body = '{}';
    if (p === '/api/auth/status') body = '{"configured":true,"authenticated":true,"username":"fixture","account_id":"fixture","is_admin":true,"privileges":{}}';
    else if (p === '/api/prefs/theme') body = '{"value":null}';
    else if (p === '/api/prefs/custom-themes') body = '{"value":{}}';
    else if (p === '/api/sessions') body = JSON.stringify(SESSIONS);
    else if (p.startsWith('/api/history/')) body = JSON.stringify({ history:HISTORY, model:'fixture-model', offset:0, limit:Number(url.searchParams.get('limit')) || 24, total:HISTORY.length, has_more_before:false });
    else if (p === '/api/notes' || p === '/api/presets/templates' || p.startsWith('/api/copal/notes') || p.startsWith('/api/copal/presets')) body = '[]';
    else if (p === '/api/copal/status') body = '{"storage_namespace":"fixture-owner","account_id":"fixture"}';
    else if (p === '/api/models') body = '{"items":[]}';
    res.end(body); return true;
  };
}

function extend(ctx, width, height) {
  ctx.waitFor = async (expression, ms = 30000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) { if (await ctx.evaluate(expression).catch(() => false)) return; await sleep(50); }
    throw new Error(`Clanker Light fixture timeout: ${expression}`);
  };
  ctx.size = (w, h) => ctx.cdp('Emulation.setDeviceMetricsOverride', { width:w, height:h, deviceScaleFactor:1, mobile:false });
  ctx.shot = async file => {
    const image = await ctx.cdp('Page.captureScreenshot', { format:'png' });
    fs.mkdirSync(path.dirname(file), { recursive:true });
    fs.writeFileSync(file, Buffer.from(image.data, 'base64'));
  };
  ctx.mouse = (x, y) => ctx.cdp('Input.dispatchMouseEvent', { type:'mouseMoved', x, y });
  ctx.key = async key => {
    for (const type of ['keyDown', 'keyUp']) await ctx.cdp('Input.dispatchKeyEvent', { type, key, code:key, windowsVirtualKeyCode:key === 'Tab' ? 9 : 0 });
  };
  return ctx.size(width, height);
}

const SHELL_READY = `document.readyState === 'complete' && !!window.__openClankShellMounted`;

// `css` is appended after every sheet; tests use it to break one rule on purpose.
const extra = css => css ? `<style data-clanker-light-test>${css}</style>` : '';

export async function withShell({ theme = 'clanker-light', pattern = 'none', width = 1280, height = 800, media = [], css = '', softwareWebGL = false } = {}, run) {
  const seed = `<script>(() => { const t = { name:${JSON.stringify(theme)}, bgPattern:${JSON.stringify(pattern)} };
    localStorage.clear();
    localStorage.setItem('openclank-auth-user', 'fixture'); localStorage.setItem('openclank-auth-owner', 'fixture');
    localStorage.setItem('openclank-theme:scope:fixture', JSON.stringify(t)); localStorage.setItem('openclank-theme', JSON.stringify(t)); })();</script>`;
  const page = fs.readFileSync(pageFile('index.html'), 'utf8').replace('<head>', `<head>${seed}`).replace('</body>', `${extra(css)}</body>`);
  await withCopalBrowser({ page, disableGpu:!softwareWebGL, softwareWebGL, cdpTimeoutMs:60000, request:apiStub() }, async ctx => {
    await extend(ctx, width, height);
    if (media.length) await ctx.cdp('Emulation.setEmulatedMedia', { features:media });
    await ctx.cdp('Page.addScriptToEvaluateOnNewDocument', { source:AUDIT_SOURCE });
    await ctx.cdp('Page.reload');
    await sleep(300);
    await ctx.waitFor(SHELL_READY);
    await sleep(1500);
    ctx.reset = async () => {
      await ctx.mouse(0, 0);
      // Applets rewrite the path (/editor, /usage); the fixture serves the shell at / only.
      await ctx.cdp('Page.navigate', { url:ctx.url });
      await sleep(300);
      await ctx.waitFor(SHELL_READY);
      await sleep(1200);
    };
    await run(ctx);
  });
}

export async function withLogin({ theme = 'clanker-light', width = 1280, height = 800, css = '' } = {}, run) {
  const attr = JSON.stringify({ name:theme, pattern:'none' }).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const page = fs.readFileSync(pageFile('login.html'), 'utf8').replaceAll('{{LOGIN_THEME}}', attr).replaceAll('{{CSP_NONCE}}', 'fixture').replace('</body>', `${extra(css)}</body>`);
  await withCopalBrowser({ page, cdpTimeoutMs:60000, request:apiStub(p => p === '/api/auth/status'
    ? '{"configured":true,"authenticated":false,"username":null,"is_admin":false}' : null) }, async ctx => {
    await extend(ctx, width, height);
    await ctx.cdp('Page.addScriptToEvaluateOnNewDocument', { source:AUDIT_SOURCE });
    await ctx.cdp('Page.reload');
    await sleep(300);
    await ctx.waitFor(`document.readyState === 'complete' && /theme-clanker-/.test(document.body.className)`);
    await ctx.evaluate(`document.fonts.ready.then(() => true)`);
    await sleep(600);
    await run(ctx);
  });
}

const click = selector => `document.querySelector(${JSON.stringify(selector)}).click()`;
const settings = tab => `window.settingsModule.open(${JSON.stringify(tab)})`;
const customizer = pattern => `${settings('appearance')}; await new Promise(r => setTimeout(r, 500));
  ${click('[data-tab="theme-tab-customize"]')}; await new Promise(r => setTimeout(r, 300));
  { const select = document.getElementById('theme-bg-pattern-select'); select.value = ${JSON.stringify(pattern)}; select.dispatchEvent(new Event('change', { bubbles:true })); }
  await new Promise(r => setTimeout(r, 900));
  document.getElementById('theme-bg-effect-controls').scrollIntoView({ block:'center' });`;
const centre = selector => `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`;

// group numbers follow .clanker/futures/ui-overhaul/clanker-light.md
export const SURFACES = [
  { id:'welcome', group:1, open:'1' },
  { id:'sidebar-expanded', group:2, open:`await window.sessionModule.selectSession('chat-a');
    { const chats = document.getElementById('sessions-section'); if (chats.classList.contains('collapsed')) chats.querySelector('.section-collapse-btn').click(); }`,
    after:async ctx => { const [x, y] = await ctx.evaluate(centre('#tool-graph-btn')); await ctx.mouse(x, y); } },
  { id:'sidebar-focus', group:2, open:'1',
    after:async ctx => { await ctx.evaluate(`document.getElementById('sidebar-search-btn').focus()`); await ctx.key('Tab'); await ctx.key('Tab'); } },
  { id:'sidebar-compact', group:2, open:click('#hamburger-btn'),
    after:async ctx => { const [x, y] = await ctx.evaluate(centre('#rail-compare')); await ctx.mouse(x, y); } },
  { id:'chat', group:3, open:`await window.sessionModule.selectSession('chat-a'); await new Promise(r => setTimeout(r, 900));
    document.querySelectorAll('#chat-history details, #chat-history .agent-thread-node').forEach(n => { n.open = true; n.classList.add('expanded', 'open'); })` },
  { id:'chat-tools', group:3, open:`await window.sessionModule.selectSession('chat-a'); await new Promise(r => setTimeout(r, 900));
    document.querySelectorAll('#chat-history details').forEach(n => { n.open = true; });
    document.querySelectorAll('#chat-history .agent-thread-node').forEach(n => n.classList.add('open'));
    document.querySelector('#chat-history .agent-thread')?.scrollIntoView({ block:'start' })` },
  { id:'menu-model', group:3, open:click('#model-picker-btn') },
  { id:'menu-plus', group:3, open:click('#overflow-plus-btn') },
  { id:'menu-mode', group:3, open:click('#chat-mode-picker-btn') },
  { id:'menu-permission', group:3, open:click('#permission-mode-btn') },
  ...['services', 'ai', 'tokenomics', 'logging', 'file-access', 'history', 'hexes', 'memery', 'integrations',
    'reminders', 'buddy', 'appearance', 'shortcuts', 'help', 'advanced', 'account', 'tools', 'users', 'system']
    .map(tab => ({ id:`settings-${tab}`, group:4, open:settings(tab) })),
  { id:'customizer', group:4, open:`${settings('appearance')}; await new Promise(r => setTimeout(r, 500)); ${click('[data-tab="theme-tab-customize"]')}` },
  { id:'customizer-starfield', group:4, open:customizer('clanker-starfield') },
  { id:'modal-rename', group:5, open:`{ const m = document.getElementById('rename-session-modal'); m.classList.remove('hidden'); m.style.display = 'flex'; }` },
  { id:'toast', group:5, open:`window.uiModule.showToast('Saved the fixture note', 60000)` },
  { id:'confirm-danger', group:5, open:`window.styledConfirm('Delete the fixture chat? This cannot be undone.', { title:'Delete chat', confirmText:'Delete', danger:true })` },
  { id:'toast-action', group:9, open:`window.uiModule.showToast('Chat archived', { duration:60000, leadingIcon:'check', action:'Undo', onAction() {}, actionHint:'Ctrl+Z' })` },
  { id:'toast-error', group:9, open:`window.uiModule.showError('The fixture request failed (503).', { duration:60000 })` },
  { id:'context-menu', group:5, open:`{ const row = document.querySelector('#sessions-section .list-item, .session-item'); const r = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:r.left + 30, clientY:r.top + 8, button:2 })); }` },
  { id:'orb-journal', group:6, open:click('[data-copal-launcher="journal"]') },
  { id:'orb-editor', group:6, open:click('.copal-sidebar-link[data-copal-view="notes"]') },
  { id:'orb-files', group:6, open:click('#tool-files-btn') },
  { id:'orb-graph', group:6, open:click('#tool-graph-btn') },
  { id:'treehouse', group:7, open:click('[data-copal-view="treehouse"]') },
  { id:'clankshop', group:7, open:click('[data-copal-view="clankshop"]') },
  { id:'achievements', group:7, open:click('[data-copal-view="achievements"]') },
  { id:'meatbag-tasks', group:7, open:click('[data-copal-view="todo"]') },
  { id:'timeline', group:7, open:click('[data-copal-view="timeline"]') },
  { id:'calendar', group:7, open:click('#tool-calendar-btn') },
  { id:'memery', group:7, open:click('#tool-memory-btn') },
  { id:'compare', group:7, open:click('#tool-compare-btn') },
  { id:'cookbook', group:7, open:click('#tool-cookbook-btn') },
  { id:'usage', group:7, open:click('#tool-usage-btn') },
  { id:'research', group:7, open:click('#tool-research-btn') },
  { id:'clanker-tasks', group:7, open:click('#tool-tasks-btn') },
  { id:'manual', group:7, open:click('#tool-instruction-manual-btn') },
  { id:'help', group:7, open:click('#tool-help-btn') },
  { id:'buddy', group:7, open:click('#buddy-launcher') },
];

// Group 8: every selectable background behind the chat transcript.
export const BACKGROUNDS = ['clanker-routefield', 'clanker-kene-weave', 'clanker-signal-weave', 'clanker-emoji-drift',
  'clanker-matrix-rain', 'clanker-emoji-rain', 'clanker-starfield', 'dots', 'synapse', 'rain', 'constellations',
  'perlin-flow', 'petals', 'sparkles', 'embers'];

export async function openSurface(ctx, surface) {
  await ctx.evaluate(`(async () => { ${surface.open}; return true; })()`);
  await sleep(surface.wait || 1500);
  if (surface.after) { await surface.after(ctx); await sleep(350); }
}

// Runs fn(ctx, surface) for each surface, one fresh page load per surface. A
// surface that hangs the page costs one browser restart, not the whole run.
export async function eachSurface(options, surfaces, fn) {
  const failed = [];
  let index = 0;
  while (index < surfaces.length) {
    try {
      await withShell(options, async ctx => {
        for (let first = true; index < surfaces.length; index += 1, first = false) {
          const surface = surfaces[index];
          if (!first) await ctx.reset();
          try { await openSurface(ctx, surface); } catch (error) { failed.push({ id:surface.id, error:String(error).slice(0, 240) }); continue; }
          await fn(ctx, surface);
        }
      });
    } catch (error) {
      failed.push({ id:surfaces[index]?.id, error:`browser restarted: ${String(error).slice(0, 240)}` });
      index += 1;
    }
  }
  return failed;
}

// Appearance customizer layout: returns one line per clipped or overlapping
// part of the theme editor; an empty list means nothing clips.
export const CUSTOMIZER_LAYOUT = `(() => {
  const panel = document.querySelector('.settings-appearance-panel');
  const card = document.getElementById('settings-theme-surface');
  const box = document.getElementById('theme-bg-effect-controls');
  const out = [];
  const shown = el => el.checkVisibility();
  const kids = [...panel.children].filter(shown).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  for (let i = 1; i < kids.length; i++) { const d = kids[i - 1].getBoundingClientRect().bottom - kids[i].getBoundingClientRect().top; if (d > 1) out.push('appearance cards overlap by ' + Math.round(d) + 'px'); }
  const escapes = (root, label) => { const r = root.getBoundingClientRect(); for (const n of root.querySelectorAll('*')) { if (!shown(n)) continue; const b = n.getBoundingClientRect(); const by = Math.max(b.bottom - r.bottom, b.right - r.right, r.left - b.left); if (b.width && by > 1) { out.push(label + ': ' + n.localName + '.' + n.className + ' escapes by ' + Math.round(by) + 'px'); return; } } };
  escapes(card, 'theme card');
  escapes(box.closest('.admin-card'), 'effect card');
  const cells = [...box.children].filter(shown);
  for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) { const a = cells[i].getBoundingClientRect(), b = cells[j].getBoundingClientRect(); if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push('effect controls ' + i + ' and ' + j + ' overlap'); }
  for (const cell of cells) escapes(cell, 'control "' + cell.textContent.trim().slice(0, 16) + '"');
  for (const n of document.querySelectorAll('#settings-modal .settings-panels, #settings-modal .settings-modal-content')) if (n.scrollWidth - n.clientWidth > 1) out.push((n.className.split(' ')[0]) + ' scrolls sideways by ' + (n.scrollWidth - n.clientWidth) + 'px');
  return { controls:cells.length, problems:out };
})()`;

// In-page audits. __clContrast() checks computed text and icon colours against
// the composited background behind them; __clRawColours() lists declarations
// with literal colours in rules that match an element on the current surface.
export const AUDIT_SOURCE = `(() => {
  // An open editor asks before unload; the fixture reloads between surfaces.
  window.addEventListener('beforeunload', event => event.stopImmediatePropagation(), true);
  const BRAND = ${JSON.stringify(BRAND_HUES)};
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently:true });
  const cache = new Map();
  const rgba = value => {
    if (!value || value === 'none') return null;
    if (cache.has(value)) return cache.get(value);
    let out = null;
    let m = value.match(/^#([0-9a-fA-F]{3,8})$/);
    if (m && [3, 4, 6, 8].includes(m[1].length)) {
      const h = m[1].length < 6 ? [...m[1]].map(ch => ch + ch).join('') : m[1];
      out = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)).concat(h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1);
    }
    else if ((m = value.match(/^rgba?\\(([^)]+)\\)$/))) { const p = m[1].split(/[,\\s\\/]+/).filter(Boolean).map(v => v.endsWith('%') ? parseFloat(v) / 100 : Number(v)); out = [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; }
    else if ((m = value.match(/^color\\(srgb ([^)]+)\\)$/))) { const p = m[1].split(/[\\s\\/]+/).filter(Boolean).map(Number); out = [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1]; }
    else { probe.clearRect(0, 0, 1, 1); probe.fillStyle = '#000'; probe.fillStyle = value; probe.fillRect(0, 0, 1, 1); const d = probe.getImageData(0, 0, 1, 1).data; out = [d[0], d[1], d[2], d[3] / 255]; }
    cache.set(value, out);
    return out;
  };
  const over = (top, under) => { const a = top[3]; return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]; };
  const lum = c => [0, 1, 2].map(i => c[i] / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = c => '#' + [0, 1, 2].map(i => Math.round(c[i]).toString(16).padStart(2, '0')).join('').toUpperCase();
  const colourTokens = /(#[0-9a-fA-F]{3,8}\\b|(?:rgba?|hsla?|color)\\([^()]*\\))/g;
  const name = el => {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && parts.length < 4; node = node.parentElement) {
      if (node.id) { parts.unshift('#' + node.id); break; }
      const cls = [...node.classList].filter(c => !/^(active|open|hidden|expanded)$/.test(c)).slice(0, 2).map(c => '.' + c).join('');
      parts.unshift(node.localName + cls);
    }
    return parts.join(' > ');
  };
  // Composited backdrop candidates behind an element: every gradient stop is a candidate.
  const backdrops = el => {
    const chain = [];
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) chain.unshift(node);
    let list = [[255, 255, 255, 1]];
    let image = false;
    for (const node of chain) {
      const style = getComputedStyle(node);
      const colour = rgba(style.backgroundColor);
      if (colour && colour[3] > 0) list = list.map(under => over(colour, under));
      const bg = style.backgroundImage;
      if (bg && bg !== 'none' && style.backgroundClip !== 'text' && style.webkitBackgroundClip !== 'text') {
        if (/url\\(/.test(bg)) image = true;
        const stops = (bg.match(colourTokens) || []).map(rgba).filter(c => c && c[3] > 0);
        if (stops.length) {
          const next = [];
          for (const under of list) for (const stop of stops) next.push(over(stop, under));
          const seen = new Set();
          list = next.filter(c => { const k = hex(c); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 24);
        }
      }
    }
    return { list, image };
  };
  const opacity = el => { let value = 1; for (let node = el; node && node.nodeType === 1; node = node.parentElement) value *= Number(getComputedStyle(node).opacity); return value; };
  const visible = el => {
    if (!el.checkVisibility({ checkOpacity:true, checkVisibilityCSS:true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const disabled = el => !!el.closest(':disabled, [aria-disabled="true"], [inert]');
  // A script fades a switched-off block with element.style.opacity, which the
  // CSSOM serialises as "opacity: 0.45"; authored markup writes "opacity:0.6".
  const stateFaded = el => !!el.closest('[style*="opacity: 0."]');
  const worst = (fg, alpha, back) => {
    let low = Infinity, at = null, ink = null;
    for (const under of back.list) {
      const painted = over([fg[0], fg[1], fg[2], fg[3] * alpha], under);
      const value = ratio(painted, under);
      if (value < low) { low = value; at = under; ink = painted; }
    }
    return { ratio:low, bg:hex(at), fg:hex(ink) };
  };
  window.__clContrast = () => {
    const failures = [], skipped = { clippedText:0, disabled:0, overImage:0, stateFaded:0 };
    let text = 0, icons = 0, outlinedText = 0;
    const faded = el => { for (let node = el; node && node.nodeType === 1; node = node.parentElement) if (Number(getComputedStyle(node).opacity) < 1) return name(node) + ' opacity ' + getComputedStyle(node).opacity; return ''; };
    const push = (el, kind, need, result, sample) => {
      if (result.ratio + 0.005 < need) failures.push({ selector:name(el), kind, need, ratio:Math.round(result.ratio * 100) / 100, fg:result.fg, bg:result.bg, sample, color:getComputedStyle(el).color, faded:faded(el) });
    };
    for (const el of document.body.querySelectorAll('*')) {
      if (el.closest('svg') && el.localName !== 'svg') continue;
      if (el.localName === 'svg') {
        if (!visible(el)) continue;
        if (disabled(el)) { skipped.disabled += 1; continue; }
        if (stateFaded(el)) { skipped.stateFaded += 1; continue; }
        const back = backdrops(el.parentElement || el);
        if (back.image) { skipped.overImage += 1; continue; }
        const alpha = opacity(el);
        let best = null;
        for (const shape of el.querySelectorAll('path, circle, rect, line, polyline, polygon, ellipse, text, use')) {
          const style = getComputedStyle(shape);
          for (const paint of [style.fill, parseFloat(style.strokeWidth) > 0 ? style.stroke : 'none']) {
            const colour = rgba(paint);
            if (!colour || colour[3] === 0) continue;
            const result = worst(colour, alpha * Number(style.opacity), back);
            if (!best || result.ratio > best.ratio) best = result;
          }
        }
        if (!best) continue;
        icons += 1;
        push(el, 'icon', 3, best, el.dataset.uiIcon || '');
        continue;
      }
      const own = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
      const placeholder = !own && (el.localName === 'input' || el.localName === 'textarea') && el.placeholder && !el.value;
      if (!own && !placeholder) continue;
      if (!visible(el)) continue;
      if (disabled(el)) { skipped.disabled += 1; continue; }
      if (stateFaded(el)) { skipped.stateFaded += 1; continue; }
      const style = getComputedStyle(el, placeholder ? '::placeholder' : undefined);
      const fill = rgba(style.webkitTextFillColor) || rgba(style.color);
      if (!placeholder && fill[3] === 0) { skipped.clippedText += 1; continue; }
      const back = backdrops(el);
      if (back.image) { skipped.overImage += 1; continue; }
      const size = parseFloat(style.fontSize), weight = Number(style.fontWeight) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      text += 1;
      let result = worst(fill, opacity(el) * (placeholder ? Number(style.opacity) : 1), back);
      const edge = parseFloat(style.webkitTextStrokeWidth) >= 1 ? rgba(style.webkitTextStrokeColor) : null;
      if (edge && edge[3] > 0) {
        // Outlined lettering (the wordmark) is judged by its ink edge at the 3:1 graphic threshold.
        const outlined = worst(edge, opacity(el), back);
        if (outlined.ratio >= 3) { outlinedText += 1; continue; }
        if (outlined.ratio > result.ratio) result = outlined;
      }
      push(el, placeholder ? 'placeholder' : large ? 'large-text' : 'text', large ? 3 : 4.5, result, (placeholder ? el.placeholder : own).slice(0, 40));
    }
    return { text, icons, outlinedText, skipped, failures };
  };

  const dynamic = /::?(?:hover|focus-visible|focus-within|focus|active|visited|before|after|placeholder|selection|marker|backdrop|-webkit-[\\w-]+|-moz-[\\w-]+|first-line|first-letter|target|checked|indeterminate|placeholder-shown|invalid|valid|required|disabled|enabled|read-only|autofill)(?![\\w-])/g;
  const resolveVars = (value, style) => {
    let out = '', i = 0;
    while (i < value.length) {
      const at = value.indexOf('var(', i);
      if (at < 0) { out += value.slice(i); break; }
      out += value.slice(i, at);
      let depth = 0, end = at + 3, comma = -1;
      for (; end < value.length; end += 1) {
        const ch = value[end];
        if (ch === '(') depth += 1;
        else if (ch === ')') { depth -= 1; if (depth === 0) break; }
        else if (ch === ',' && depth === 1 && comma < 0) comma = end;
      }
      const token = value.slice(at + 4, comma < 0 ? end : comma).trim();
      const defined = style.getPropertyValue(token).trim() !== '';
      out += defined || comma < 0 ? 'var(' + token + ')' : resolveVars(value.slice(comma + 1, end), style);
      i = end + 1;
    }
    return out;
  };
  // Did this declaration lose the cascade on the element? Paint a probe with
  // the same declaration and the element's own token values, then compare the
  // computed paints. Rules with :hover or a pseudo-element are not probed.
  const PAINTS = { color:['color'], background:['backgroundColor', 'backgroundImage'], 'background-color':['backgroundColor'], 'background-image':['backgroundImage'],
    'box-shadow':['boxShadow'], 'text-shadow':['textShadow'], outline:['outlineColor'], 'outline-color':['outlineColor'], fill:['fill'], stroke:['stroke'], filter:['filter'] };
  const paints = prop => PAINTS[prop] || (/^border/.test(prop) ? ['borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor'] : null);
  const lost = (target, style, prop, raw) => {
    const keys = paints(prop);
    if (!keys) return false;
    const probeEl = document.createElement('div');
    probeEl.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;border-style:solid';
    for (const token of raw.match(/--[\w-]+/g) || []) probeEl.style.setProperty(token, style.getPropertyValue(token));
    probeEl.style.setProperty(prop, raw);
    document.documentElement.appendChild(probeEl);
    const made = getComputedStyle(probeEl);
    const idle = value => value === 'none' || value === 'rgba(0, 0, 0, 0)';
    const live = keys.some(key => !idle(made[key]) && made[key] === style[key]);
    probeEl.remove();
    return !live;
  };
  let candidates = null;
  const collect = () => {
    candidates = [];
    const walk = (rules, sheet) => {
      for (const rule of rules) {
        if (rule.cssRules && !(rule instanceof CSSStyleRule)) {
          if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue;
          walk(rule.cssRules, sheet); continue;
        }
        if (!(rule instanceof CSSStyleRule)) continue;
        const decls = [];
        // cssText keeps shorthands that contain var(); the longhand accessors return '' for those.
        for (const decl of rule.style.cssText.split(/;(?![^(]*\\))/)) {
          const colon = decl.indexOf(':');
          if (colon < 0) continue;
          const prop = decl.slice(0, colon).trim(), value = decl.slice(colon + 1).trim();
          if (/#[0-9a-fA-F]{3,8}\\b|\\b(?:rgba?|hsla?)\\(/.test(value)) decls.push([prop, value]);
        }
        if (decls.length) candidates.push({ selector:rule.selectorText, sheet, decls });
        if (rule.cssRules?.length) walk(rule.cssRules, sheet);
      }
    };
    for (const sheet of document.styleSheets) {
      try { walk(sheet.cssRules, sheet.href ? new URL(sheet.href).pathname : 'inline'); } catch { /* cross-origin */ }
    }
  };
  window.__clRawColours = () => {
    if (!candidates) collect();
    const bodyStyle = getComputedStyle(document.body);
    const hits = [];
    for (const rule of candidates) {
      for (const part of rule.selector.split(/,(?![^()]*\\))/)) {
        const selector = part.trim();
        let target = null;
        try {
          let checked = 0;
          for (const node of document.querySelectorAll(selector.replace(dynamic, '') || '*')) {
            if (node === document.body || node === document.documentElement || visible(node)) { target = node; break; }
            if ((checked += 1) > 200) break;
          }
        } catch { continue; }
        if (!target) continue;
        const style = target === document.body ? bodyStyle : getComputedStyle(target);
        dynamic.lastIndex = 0;
        const plain = !dynamic.test(selector);
        dynamic.lastIndex = 0;
        for (const [prop, raw] of rule.decls) {
          const value = resolveVars(raw, style);
          const colours = value.match(colourTokens);
          if (!colours) continue;
          for (const literal of colours) {
            if (/^color\\(/.test(literal)) continue;
            const c = rgba(literal);
            if (!c) continue;
            const h = hex(c);
            const neutral = (h === '#000000' || h === '#FFFFFF') || c[3] === 0;
            let kind = prop.startsWith('--') ? 'token-definition' : BRAND.includes(h) ? 'brand-hue' : neutral ? 'black-or-white' : 'raw';
            if (kind === 'raw' && plain && lost(target, style, prop, raw)) kind = 'raw-overridden';
            hits.push({ selector, sheet:rule.sheet, prop, colour:c[3] < 1 ? h + '@' + Math.round(c[3] * 100) / 100 : h, kind, light:/theme-clanker-light/.test(selector) });
          }
        }
        break;
      }
    }
    return hits;
  };
})();`;

async function main() {
  const [mode, out, pattern = '.', themeList = 'clanker-light,clanker-dark', sizeList = '1280x800,1920x1080'] = process.argv.slice(2);
  if (!['capture', 'audit', 'backgrounds'].includes(mode) || !out) throw new Error('usage: capture|audit|backgrounds <outDir> [surface-regex] [themes] [sizes]');
  if (mode === 'backgrounds') {
    const chat = SURFACES.find(surface => surface.id === 'chat');
    const report = {};
    for (const theme of themeList.split(',')) {
      for (const background of BACKGROUNDS.filter(name => new RegExp(pattern).test(name))) {
        await withShell({ theme, pattern:background }, async ctx => {
          await openSurface(ctx, chat);
          await sleep(1200);
          await ctx.shot(path.join(out, theme, '1280x800', `background-${background}.png`));
          if (theme === 'clanker-light') report[background] = (await ctx.evaluate('window.__clContrast()')).failures.length;
        });
      }
    }
    console.log(JSON.stringify({ backgrounds:report }));
    return;
  }
  const pick = SURFACES.filter(surface => new RegExp(pattern).test(surface.id));
  const sizes = sizeList.split(',').map(s => s.split('x').map(Number));
  if (mode === 'capture') {
    for (const theme of themeList.split(',')) {
      if (new RegExp(pattern).test('login')) {
        await withLogin({ theme }, async ctx => {
          for (const [w, h] of sizes) { await ctx.size(w, h); await sleep(300); await ctx.shot(path.join(out, theme, `${w}x${h}`, 'login.png')); }
        });
      }
      const failed = await eachSurface({ theme }, pick, async (ctx, surface) => {
        for (const [w, h] of sizes) { await ctx.size(w, h); await sleep(350); await ctx.shot(path.join(out, theme, `${w}x${h}`, `${surface.id}.png`)); }
        await ctx.size(...sizes[0]);
      });
      console.log(JSON.stringify({ theme, captured:pick.length - failed.length, failed }));
    }
    return;
  }
  // Chunked runs into the same directory merge into one report.
  const contrastFile = path.join(out, 'contrast.json'), rawFile = path.join(out, 'raw-colours.json');
  const previous = fs.existsSync(contrastFile) ? JSON.parse(fs.readFileSync(contrastFile, 'utf8')) : { failed:[], contrast:{} };
  const contrast = previous.contrast, raw = new Map();
  if (fs.existsSync(rawFile)) for (const hit of JSON.parse(fs.readFileSync(rawFile, 'utf8'))) raw.set([hit.selector, hit.prop, hit.colour].join(' | '), hit);
  const note = (id, hits) => { for (const hit of hits) { const key = [hit.selector, hit.prop, hit.colour].join(' | '); const entry = raw.get(key) || { ...hit, surfaces:[] }; if (!entry.surfaces.includes(id)) entry.surfaces.push(id); raw.set(key, entry); } };
  if (new RegExp(pattern).test('login')) {
    await withLogin({}, async ctx => { contrast.login = await ctx.evaluate('window.__clContrast()'); note('login', await ctx.evaluate('window.__clRawColours()')); });
  }
  const failed = await eachSurface({}, pick, async (ctx, surface) => {
    contrast[surface.id] = await ctx.evaluate('window.__clContrast()');
    note(surface.id, await ctx.evaluate('window.__clRawColours()'));
  });
  fs.mkdirSync(out, { recursive:true });
  fs.writeFileSync(contrastFile, JSON.stringify({ failed:[...previous.failed, ...failed], contrast }, null, 1));
  fs.writeFileSync(rawFile, JSON.stringify([...raw.values()], null, 1));
  const total = Object.values(contrast).reduce((sum, item) => sum + item.failures.length, 0);
  const kinds = {};
  for (const hit of raw.values()) kinds[hit.kind] = (kinds[hit.kind] || 0) + 1;
  console.log(JSON.stringify({ surfaces:Object.keys(contrast).length, notRendered:failed, contrastFailures:total, rawColourDeclarations:kinds }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
