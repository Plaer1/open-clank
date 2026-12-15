// static/js/theme/tokens.js is the one declaration of the theme data. This
// file writes the copies other layers need for first paint and for the server,
// and checks that they, and the hand-kept CSS around them, agree with it.
// Regenerate:  node tests/themes_tokens.mjs --write
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CLASS_DEFAULT_TOKENS, DEFAULT_FONT, DEFAULT_THEME, FONT_MAP, THEMES, bootData, rootTokens, themeSchema,
} from '../static/js/theme/tokens.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = name => path.join(root, name);
const read = name => fs.readFileSync(file(name), 'utf8');
export const BRAND_HUES = ['#62C7E8', '#F6BE48', '#A8DE53', '#FF776E', '#ED6AB0', '#B7A7E8'];

// The default theme's tokens as theme.js writes them, plus the default font.
const ROOT_TOKENS = { ...rootTokens(THEMES[DEFAULT_THEME], DEFAULT_THEME), '--font-family': FONT_MAP[DEFAULT_FONT] };
const LOGIN_ROOT = ['--bg', '--fg', '--panel', '--border', '--red', '--brand-color', '--brand-mix-to', '--font-family'];
const declarations = (names, indent) => names.map(name => `${indent}${name}: ${ROOT_TOKENS[name]};\n`).join('');

// name -> the text between `/* themes:<region> */` and `/* /themes:<region> */` in a file.
const REGIONS = [
  { file: 'static/index.html', region: 'boot-data', body: `      var B = ${JSON.stringify(bootData())};\n      ` },
  { file: 'static/style.css', region: 'root-tokens', body: `${declarations(Object.keys(ROOT_TOKENS), '  ')}  ` },
  { file: 'static/login.html', region: 'root-tokens', body: `${declarations(LOGIN_ROOT, '    ')}    ` },
];
const SCHEMA_FILE = 'static/js/theme/schema.json';
const schemaText = `${JSON.stringify(themeSchema(), null, 2)}\n`;

function regionBounds(text, region, where) {
  const open = `/* themes:${region} */\n`, close = `/* /themes:${region} */`;
  const start = text.indexOf(open), end = text.indexOf(close);
  assert.ok(start >= 0 && end > start, `${where}: region themes:${region} is missing`);
  assert.equal(text.indexOf(open, start + 1), -1, `${where}: region themes:${region} appears twice`);
  return [start + open.length, end];
}

if (process.argv.includes('--write')) {
  for (const { file: name, region, body } of REGIONS) {
    const text = read(name);
    const [start, end] = regionBounds(text, region, name);
    fs.writeFileSync(file(name), text.slice(0, start) + body + text.slice(end));
    console.log(`wrote ${name} (${region})`);
  }
  fs.writeFileSync(file(SCHEMA_FILE), schemaText);
  console.log(`wrote ${SCHEMA_FILE}`);
}

// ---- checks; each takes the file texts so a test can break one on purpose ----

// Custom properties declared by every rule whose selector is exactly `selector`.
function ruleTokens(css, selector) {
  const open = `\n${selector} {\n`;
  let tokens = null;
  for (let start = css.indexOf(open); start >= 0; start = css.indexOf(open, start + 1)) {
    const body = css.slice(start + open.length, css.indexOf('}', start));
    tokens = { ...tokens, ...Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(match => [match[1], match[2].trim()])) };
  }
  return tokens;
}

export function findings({ index, css, login, schema, shared }) {
  const out = [];
  // CSS-drawn backgrounds both pages show are declared once, in the sheet both pages link.
  for (const [name, text] of [['static/index.html', index], ['static/login.html', login]]) {
    if (!text.includes('<link rel="stylesheet" href="/static/css/backgrounds-shared.css">')) out.push(`${name} does not link static/css/backgrounds-shared.css`);
  }
  if (!/\nbody\.bg-pattern-clanker-blueprint \{/.test(shared)) out.push('static/css/backgrounds-shared.css does not declare bg-pattern-clanker-blueprint');
  for (const [name, text] of [['static/style.css', css], ['static/login.html', login]]) {
    if (text.includes('bg-pattern-clanker-blueprint')) out.push(`${name} declares bg-pattern-clanker-blueprint a second time`);
  }
  // A brand hue used as a fallback is the exact hue.
  // In the main sheet this covers the Clanker theme rules (from their heading on); two welcome-screen
  // rules above them carry #57bce5 for sky and belong to another slice.
  const clankerRules = css.slice(Math.max(0, css.indexOf('/* ── Clanker built-in themes')));
  for (const [name, text] of [['static/style.css (Clanker rules)', clankerRules], ['static/login.html', login], ['static/css/backgrounds-shared.css', shared]]) {
    for (const match of text.matchAll(/var\(--clanker-(sky|gold|lime|coral|pink|lilac), (#[0-9A-Fa-f]{6})\)/g)) {
      if (!BRAND_HUES.includes(match[2].toUpperCase())) out.push(`${name}: fallback of --clanker-${match[1]} is ${match[2]}, not a brand hue`);
    }
  }
  for (const { file: name, region, body } of REGIONS) {
    const text = { 'static/index.html': index, 'static/style.css': css, 'static/login.html': login }[name];
    const [start, end] = regionBounds(text, region, name);
    if (text.slice(start, end) !== body) out.push(`${name}: region themes:${region} is stale; run \`node tests/themes_tokens.mjs --write\``);
  }
  if (schema !== schemaText) out.push(`${SCHEMA_FILE} is stale; run \`node tests/themes_tokens.mjs --write\``);

  // One declaration per token: nothing the theme module writes is declared a second time in :root.
  const rootRule = css.slice(css.indexOf('\n:root {\n'), css.indexOf('\n}\n', css.indexOf('\n:root {\n')));
  const [regionStart, regionEnd] = regionBounds(rootRule, 'root-tokens', 'static/style.css :root');
  const outside = rootRule.slice(0, regionStart) + rootRule.slice(regionEnd);
  for (const name of Object.keys(ROOT_TOKENS)) {
    if (new RegExp(`(^|[\\s;])${name}\\s*:`).test(outside)) out.push(`static/style.css :root declares ${name} outside the generated region`);
  }

  // Clanker class blocks. Dark declares none of the module's tokens (the root values reach the page);
  // Light declares every token theme.js mirrors onto body when it differs from the preset.
  const dark = ruleTokens(css, 'body.theme-clanker-dark'), light = ruleTokens(css, 'body.theme-clanker-light');
  if (!dark || !light) out.push('static/style.css: a Clanker token block is missing');
  else {
    for (const name of Object.keys(dark)) if (name in ROOT_TOKENS) out.push(`body.theme-clanker-dark redeclares ${name}`);
    for (const name of CLASS_DEFAULT_TOKENS['clanker-light']) if (!(name in light)) out.push(`body.theme-clanker-light does not declare ${name}, which theme.js treats as a class default`);
    for (const name of Object.keys(light)) {
      // Selection and syntax colours are fixed for Clanker Light whatever the palette (as before this slice).
      if (name in ROOT_TOKENS && name !== '--accent-selection' && !name.startsWith('--hl-') && !CLASS_DEFAULT_TOKENS['clanker-light'].includes(name)) {
        out.push(`body.theme-clanker-light declares ${name}, which theme.js would not mirror for a changed palette`);
      }
    }
    // The sign-in page cannot load the main sheet; its copies of the Clanker tokens must equal the sheet's.
    const loginRoot = ruleTokens(`\n${login.replace(/^ {2}/gm, '')}`, ':root') || {};
    for (const [name, value] of Object.entries(loginRoot)) {
      if (name.startsWith('--clanker-') && dark[name] !== value) out.push(`static/login.html :root ${name} is ${value}; the sheet has ${dark[name]}`);
    }
    const loginLight = ruleTokens(`\n${login.replace(/^ {2}/gm, '')}`, 'body.theme-clanker-light') || {};
    if (!Object.keys(loginLight).length) out.push('static/login.html: the Clanker Light token block is missing');
    for (const [name, value] of Object.entries(loginLight)) {
      if (light[name] !== value) out.push(`static/login.html body.theme-clanker-light ${name} is ${value}; the sheet has ${light[name]}`);
    }
  }

  // No rule may read theme state out of a serialised inline style.
  for (const [name, text] of [['static/style.css', css], ['static/login.html', login]]) {
    const hit = text.match(/(?:html|body|:root)[^\s{,]*\[style\*=[^\]]*\]/);
    if (hit) out.push(`${name}: selector ${hit[0]} reads theme state from a serialised inline style`);
  }

  // The page ships the picker with "Solid" only; the registry fills it.
  const picker = index.slice(index.indexOf('id="theme-bg-pattern-select"'));
  const options = picker.slice(0, picker.indexOf('</select>')).match(/<option[^>]*>/g) || [];
  if (options.length !== 1 || !options[0].includes('value="none"')) out.push(`static/index.html: the background picker ships ${options.length} options; only "none" belongs in the page`);
  return out;
}

const live = () => ({ index: read('static/index.html'), css: read('static/style.css'), login: read('static/login.html'), schema: read(SCHEMA_FILE),
  shared: read('static/css/backgrounds-shared.css') });

test('generated copies are current and the sheets declare each theme token once', () => {
  assert.deepEqual(findings(live()), []);
});

test('the checks report a second declaration, a stale copy, a drifted login token and an inline-style selector', () => {
  const texts = live();
  const broken = findings({
    index: texts.index.replace('<option value="none">Solid</option>', '<option value="none">Solid</option><option value="dots">Dots</option>'),
    css: texts.css.replace('\n:root {\n', '\n:root {\n  --red: #F4B827;\n')
      .replace('\nbody.theme-clanker-dark {\n', '\nbody.theme-clanker-dark {\n  --accent: #F6BE48;\n')
      + '\nbody.theme-clanker-light[style*="--red: #F6BE48" i] { --red: var(--clanker-accent-ink) !important; }\n',
    login: texts.login.replace('--clanker-coral: #FF776E', '--clanker-coral: #EC635C') + '<style>body.bg-pattern-clanker-blueprint { background: red; }</style>',
    schema: texts.schema.replace('"clanker-dark"', '"clanker-darker"'),
    shared: texts.shared.replace('var(--clanker-gold, #F6BE48)', 'var(--clanker-gold, #F4B827)'),
  });
  for (const expected of [/:root declares --red outside/, /clanker-dark redeclares --accent/, /reads theme state from a serialised inline style/,
    /login\.html :root --clanker-coral/, /schema\.json is stale/, /picker ships 2 options/,
    /login\.html declares bg-pattern-clanker-blueprint a second time/, /fallback of --clanker-gold is #F4B827/]) {
    assert.ok(broken.some(line => expected.test(line)), `no finding matches ${expected}:\n${broken.join('\n')}`);
  }
  const staleRegion = findings({ ...texts, index: texts.index.replace('"defaultTheme":"clanker-dark"', '"defaultTheme":"dark"') });
  assert.ok(staleRegion.some(line => /index\.html: region themes:boot-data is stale/.test(line)));
});

test('the Clanker presets use the exact brand hues', () => {
  const light = THEMES['clanker-light'], dark = THEMES['clanker-dark'];
  assert.deepEqual([light.red, light.advanced.sendBtnBg, light.advanced.brandColor, light.advanced.brandMixTo],
    ['#F6BE48', '#F6BE48', '#FF776E', '#ED6AB0']);
  assert.deepEqual([dark.red, dark.advanced.sendBtnBg, dark.advanced.brandColor, dark.advanced.brandMixTo, dark.advanced.toggleActive],
    ['#F6BE48', '#F6BE48', '#F6BE48', '#ED6AB0', '#A8DE53']);
  for (const value of [light.red, light.advanced.sendBtnBg, light.advanced.brandColor, light.advanced.brandMixTo]) assert.ok(BRAND_HUES.includes(value));
});
