#!/usr/bin/env node
// Clanker Light brand: the wordmark letters, the mark and the sidebar markers
// and icons use the six brand hues exactly, each with an ink edge.

import assert from 'node:assert/strict';
import test from 'node:test';
import { BRAND_HUES, withLogin, withShell } from './clanker_light_surfaces.mjs';

const [SKY, GOLD, LIME, CORAL, PINK, LILAC] = BRAND_HUES;
const INK = '#20262D';
const LETTERS = [['O', SKY], ['p', GOLD], ['en', LIME], ['C', CORAL], ['la', PINK], ['nk', LILAC]];

const PROBE = `(() => {
  const hex = value => { const m = String(value).match(/[\\d.]+/g); return m && /^rgb/.test(value) ? '#' + m.slice(0, 3).map(n => Math.round(Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase() : String(value); };
  const letters = root => [...root.querySelectorAll('.oc-wm')].map(node => { const s = getComputedStyle(node); return {
    text:node.textContent, fill:hex(s.webkitTextFillColor), colour:hex(s.color), edge:hex(s.webkitTextStrokeColor),
    edgePx:parseFloat(s.webkitTextStrokeWidth), fontPx:parseFloat(s.fontSize), paintOrder:s.paintOrder, shadow:s.textShadow, background:s.backgroundImage }; });
  const mark = root => { const svg = root.querySelector('svg.oc-mark'); if (!svg) return null; const part = name => { const s = getComputedStyle(svg.querySelector('.oc-mark-' + name)); return { fill:hex(s.fill), stroke:hex(s.stroke) }; };
    return { tri:part('tri'), iris:part('iris'), eye:part('eye'), pupil:part('pupil') }; };
  const out = {};
  for (const [name, selector] of [['login', '.logo'], ['welcome', '#welcome-screen .welcome-name:not(.nobody-welcome)'], ['sidebar', '.sidebar-brand-title']]) {
    const root = document.querySelector(selector);
    if (root) out[name] = { letters:letters(root), mark:mark(root) };
  }
  if (document.querySelector('.sidebar')) {
    out.markers = [...document.querySelectorAll('.sidebar .section-header-flex')].filter(n => n.checkVisibility()).map(n => { const s = getComputedStyle(n, '::before'); return { fill:hex(s.backgroundColor), edge:hex(s.borderTopColor) }; });
    out.iconBodies = [...document.querySelectorAll('.sidebar-inner .oc-icon-body')].filter(n => n.closest('svg').checkVisibility()).map(n => { const s = getComputedStyle(n); return { fill:hex(s.fill), edge:hex(s.stroke), icon:n.closest('svg').dataset.uiIcon || '' }; });
  }
  return out;
})()`;

function wordmarkProblems(name, part) {
  const problems = [];
  if (!part || part.letters.length !== LETTERS.length) return [`${name}: expected ${LETTERS.length} wordmark spans, found ${part?.letters.length ?? 0}`];
  part.letters.forEach((letter, index) => {
    const [text, hue] = LETTERS[index];
    if (letter.text !== text) problems.push(`${name}: span ${index} reads "${letter.text}", expected "${text}"`);
    if (letter.fill !== hue || letter.colour !== hue) problems.push(`${name}: "${text}" is ${letter.fill}, expected ${hue}`);
    if (letter.edge !== INK) problems.push(`${name}: "${text}" edge is ${letter.edge}, expected ${INK}`);
    // paint-order puts the fill over the inner half of the stroke, so the visible edge is half the stroke width.
    if (!/^stroke/.test(letter.paintOrder)) problems.push(`${name}: "${text}" paint-order is ${letter.paintOrder}`);
    const visible = letter.edgePx / 2, floor = letter.fontPx >= 24 ? 1.2 : 0.6;
    if (visible < floor) problems.push(`${name}: "${text}" visible edge ${visible.toFixed(2)}px is under ${floor}px`);
    if (letter.shadow === 'none') problems.push(`${name}: "${text}" has no ink return below it`);
    if (letter.background !== 'none') problems.push(`${name}: "${text}" still paints a clipped gradient`);
  });
  if (part.mark) {
    if (part.mark.tri.fill !== GOLD || part.mark.tri.stroke !== INK) problems.push(`${name}: mark triangle is ${part.mark.tri.fill} / ${part.mark.tri.stroke}`);
    if (part.mark.iris.fill !== SKY) problems.push(`${name}: mark iris is ${part.mark.iris.fill}`);
    if (part.mark.eye.stroke !== INK || part.mark.pupil.fill !== INK) problems.push(`${name}: mark eye edge or pupil is not ink`);
  } else if (name !== 'sidebar') problems.push(`${name}: mark not found`);
  return problems;
}

async function problems(css = '') {
  const found = [];
  await withLogin({ css }, async ctx => { found.push(...wordmarkProblems('login', (await ctx.evaluate(PROBE)).login)); });
  await withShell({ css }, async ctx => {
    const shell = await ctx.evaluate(PROBE);
    found.push(...wordmarkProblems('welcome', shell.welcome), ...wordmarkProblems('sidebar', shell.sidebar));
    if (shell.markers.length < 4) found.push(`sidebar: ${shell.markers.length} group markers found`);
    for (const marker of shell.markers) if (!BRAND_HUES.includes(marker.fill) || marker.edge !== INK) found.push(`sidebar marker ${marker.fill} edge ${marker.edge}`);
    if (shell.iconBodies.length < 20) found.push(`sidebar: ${shell.iconBodies.length} icon bodies found`);
    for (const body of shell.iconBodies) if (!BRAND_HUES.includes(body.fill) || body.edge !== INK) found.push(`sidebar icon ${body.icon} is ${body.fill} edge ${body.edge}`);
    if (new Set(shell.iconBodies.map(body => body.fill)).size < 5) found.push('sidebar icons use fewer than five of the hues');
  });
  return found;
}

test('wordmark, mark, sidebar markers and icons use the exact brand hues with an ink edge', async () => {
  assert.deepEqual(await problems(), []);
});

test('the brand check fails on a darkened hue, a thin edge and a recoloured marker', async () => {
  const found = await problems(`body.theme-clanker-light .oc-wm-gold { color: #C4922A !important; }
    body.theme-clanker-light .oc-wm-pink { -webkit-text-stroke-width: .8px; }
    body.theme-clanker-light #tools-section { --clanker-zone: #83C83E; }`);
  assert(found.some(line => /"p" is #C4922A/.test(line)), `darkened gold reported: ${found.join(' | ')}`);
  assert(found.some(line => /"la" visible edge/.test(line)), 'thin edge reported');
  assert(found.some(line => /sidebar marker #83C83E/.test(line)), 'recoloured marker reported');
  assert(found.some(line => /sidebar icon .* is #83C83E/.test(line)), 'recoloured icon reported');
});
