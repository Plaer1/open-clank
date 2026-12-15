// Theme data: the one declaration of every built-in palette, its defaults and
// the tokens a palette resolves to. Pure (no DOM, no storage) so node can read
// it. Generated from it, and checked by tests/themes_tokens.mjs:
//   static/index.html      boot data (first paint)
//   static/style.css       :root tokens of the default theme
//   static/login.html      :root tokens of the default theme
//   static/js/theme/schema.json   read by src/theme_schema.py
// Regenerate:  node tests/themes_tokens.mjs --write
import { CLANKER_THEME_DEFAULTS } from '../themeDefaults.js';
import { hexToRgb } from '../color/hex.js';

export const THEMES = {
  'clanker-dark': {
    bg:'#191A1E', fg:'#FFF4D6', panel:'#25272C', border:'#555A62', red:'#F6BE48',
    advanced: { userBubbleBg:'#30333A', aiBubbleBg:'#25272C', bubbleBorder:'#555A62',
                sidebarBg:'#202227', brandColor:'#F6BE48', brandMixTo:'#ED6AB0',
                hamburgerColor:'#FFF4D6', inputBg:'#2B2E34', inputBorder:'#555A62',
                sendBtnBg:'#F6BE48', sendBtnHover:'#C4922A', codeBg:'#101114',
                codeFg:'#FFF4D6', toggleActive:'#A8DE53' },
  },
  'clanker-light': {
    bg:'#F3EEDB', fg:'#17202A', panel:'#FFF9E7', border:'#26323D', red:'#F6BE48',
    advanced: { userBubbleBg:'#DCEAF0', aiBubbleBg:'#FFF9E7', bubbleBorder:'#26323D',
                sidebarBg:'#E7EEF1', brandColor:'#FF776E', brandMixTo:'#ED6AB0',
                hamburgerColor:'#17202A', inputBg:'#FFF9E7', inputBorder:'#26323D',
                sendBtnBg:'#F6BE48', sendBtnHover:'#C4922A', codeBg:'#111A27',
                codeFg:'#FFF9E7', toggleActive:'#4F9F38' },
  },
  dark:       { bg:'#282c34', fg:'#9cdef2', panel:'#111111', border:'#355a66', red:'#e06c75' },
  light:      { bg:'#f0ebe3', fg:'#5a5248', panel:'#faf6f0', border:'#d4cdc2', red:'#c47d5a' },
  midnight:   { bg:'#0d1117', fg:'#c9d1d9', panel:'#161b22', border:'#30363d', red:'#f85149' },
  paper:      { bg:'#faf8f5', fg:'#3b3836', panel:'#ffffff', border:'#d5d0c8', red:'#c5ac4a' },
  // Spicy / fun themes
  cyberpunk:  { bg:'#0a0a0f', fg:'#0ff0fc', panel:'#12101a', border:'#9b30ff', red:'#e040fb' },
  retrowave:  { bg:'#1a1a2e', fg:'#e94560', panel:'#16213e', border:'#533483', red:'#e94560' },
  forest:     { bg:'#1b2a1b', fg:'#a8d5a2', panel:'#142414', border:'#3d6b3d', red:'#7cb871' },
  ocean:      { bg:'#0b1a2c', fg:'#64d2ff', panel:'#091422', border:'#1e5074', red:'#4facfe' },
  ume:        { bg:'#2b1b2e', fg:'#f5c2e7', panel:'#1e1420', border:'#6c4675', red:'#f5a0c0' },
  copper:     { bg:'#1c1410', fg:'#e8c39e', panel:'#140f0a', border:'#7a5533', red:'#d4764e' },
  terminal:   { bg:'#000000', fg:'#00ff41', panel:'#0a0a0a', border:'#003b00', red:'#00ff41' },
  organs:     { bg:'#0a0406', fg:'#efe1c8', panel:'#15080a', border:'#3a1519', red:'#c83240' },
  lavender:   { bg:'#f3eef8', fg:'#3d3551', panel:'#faf7ff', border:'#cec3de', red:'#9b6dcc' },
  gpt:        { bg:'#212121', fg:'#ececec', panel:'#171717', border:'#424242', red:'#949494',
                advanced: { sendBtnBg: '#949494', sendBtnHover: '#7f7f7f',
                            userBubbleBg: '#2f2f2f', aiBubbleBg: '#171717',
                            inputBg: '#2f2f2f', brandColor: '#ffffff', brandMixTo: '#ffffff' } },
  claude:     { bg:'#262624', fg:'#f5f4f0', panel:'#30302e', border:'#4a4a47', red:'#c6613f' },
  cute:       { bg:'#fff0f5', fg:'#d4608a', panel:'#fff8fa', border:'#f0c0d0', red:'#ff6b9d' },
};

export const THEME_LABELS = {
  'clanker-dark': 'Clanker Dark',
  'clanker-light': 'Clanker Light',
  'dark': 'Original',
  'light': 'Light',
  'midnight': 'Midnight',
  'paper': 'Paper',
  'cyberpunk': 'Cyberpunk',
  'retrowave': 'Retrowave',
  'forest': 'Forest',
  'ocean': 'Ocean',
  'ume': 'Ume',
  'copper': 'Copper',
  'terminal': 'Terminal',
  'organs': 'Giblets',
  'lavender': 'Lavender',
  'gpt': 'GPT',
  'claude': 'Claude',
  'cute': 'Cute',
};

export const DEFAULT_THEME = 'clanker-dark';

export const THEME_ACCENT_DEFAULT = '#F6BE48';
export const THEME_ACCENT_HOVER = '#C4922A';
export const THEME_ACCENT_FOCUS = '#FFD97A';
export const THEME_ACCENT_DISABLED = '#C4A46A';
export const THEME_ERROR_DEFAULT = '#FF776E';
export const THEME_SUCCESS_DEFAULT = '#8DD85D';
export const CLANKER_IDENTITIES = ['clanker-dark', 'clanker-light'];
// Accent and status tokens that a Clanker class rule declares on `body`
// (static/style.css; tests/themes_tokens.mjs checks the list against the sheet).
// A value that differs from the preset is mirrored onto body so it beats the
// class default; an unchanged one is left to the class.
export const CLASS_DEFAULT_TOKENS = {
  'clanker-light': ['--red', '--accent', '--accent-primary', '--accent-hover', '--accent-focus', '--accent-disabled',
    '--accent-error', '--color-accent', '--color-error', '--color-danger', '--color-success'],
};

export const FONT_MAP = {
  'comic-clank': "'Comic Clank', sans-serif",
  mono: "'Fira Code', monospace",
  sans: "system-ui, -apple-system, 'Segoe UI', sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  opendyslexic: "'OpenDyslexic', sans-serif",
};
export const DEFAULT_FONT = 'comic-clank';
export const DEFAULT_DENSITY = 'comfortable';
export const DEFAULT_EDGE_HARDNESS = 50;

export function normalizeUiFont(font) {
  return !font || font === 'liga-comic-mono' || font === 'comic-clank-mono' ? DEFAULT_FONT : font;
}

export const MAX_CUSTOM_THEMES = 8;

// Default background patterns for built-in themes
export const THEME_DEFAULT_PATTERN = {
  'clanker-dark': CLANKER_THEME_DEFAULTS['clanker-dark'].pattern,
  'clanker-light': CLANKER_THEME_DEFAULTS['clanker-light'].pattern,
  dark:       'none',
  light:      'dots',
  midnight:   'rain',
  paper:      'dots',
  cyberpunk:  'synapse',
  retrowave:  'embers',
  forest:     'petals',
  ocean:      'constellations',
  terminal:   'perlin-flow',
  organs:     'rain',
  ume:        'petals',
  cute:       'sparkles',
};

// Default effect colors for specific themes (overrides --fg)
export const THEME_DEFAULT_EFFECT_COLOR = {
  'clanker-dark': CLANKER_THEME_DEFAULTS['clanker-dark'].effectColor,
  'clanker-light': CLANKER_THEME_DEFAULTS['clanker-light'].effectColor,
  midnight:   '#ffffff',
  organs:     '#451616',
  cute:       '#ff8cb8',
  ume:        '#f5a0c0',
};

// Default effect intensity (0..1) per theme. Any theme not listed defaults to 1.
export const THEME_DEFAULT_INTENSITY = {
  'clanker-dark': CLANKER_THEME_DEFAULTS['clanker-dark'].intensity,
  'clanker-light': CLANKER_THEME_DEFAULTS['clanker-light'].intensity,
  midnight:   0.5,
  terminal:   0.8,
  organs:     0.65,
};

export const THEME_DEFAULT_SIZE = {
  'clanker-dark': CLANKER_THEME_DEFAULTS['clanker-dark'].size,
  'clanker-light': CLANKER_THEME_DEFAULTS['clanker-light'].size,
};

// Default frosted-glass state per theme. Themes not listed default to false.
export const THEME_DEFAULT_FROSTED = {
  lavender:   true,
};

export function themeColor(value) {
  if (typeof value !== 'string') return null;
  const color = value.trim();
  return /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i.test(color) ? color : null;
}

// --- Syntax color derivation from theme base colors ---
export function hexToHSL(hex) {
  const rgb = hexToRgb(hex) || { r: 0, g: 0, b: 0 };
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h, s, l = (max + min) / 2;
  if (max === min) { h = s = 0; }
  else {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h * 360, s * 100, l * 100];
}

export function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = Math.max(0, Math.min(100, s)) / 100;
  l = Math.max(0, Math.min(100, l)) / 100;
  const a = s * Math.min(l, 1 - l);
  const f = n => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  const toHex = v => Math.round(v * 255).toString(16).padStart(2, '0');
  return '#' + toHex(f(0)) + toHex(f(8)) + toHex(f(4));
}

export function deriveSyntaxColors(colors) {
  const [fgH, fgS, fgL] = hexToHSL(colors.fg);
  const [bgH, bgS, bgL] = hexToHSL(colors.bg);
  const [redH, redS, redL] = hexToHSL(colors.red || '#e06c75');
  const isDark = bgL < 50;
  const codeBgL = isDark ? Math.max(bgL - 4, 0) : Math.min(bgL + 4, 100);
  return {
    bg: hslToHex(bgH, bgS, codeBgL),
    fg: colors.fg,
    keyword: hslToHex((redH + 280) % 360, Math.min(redS + 10, 80), isDark ? 70 : 45),
    string: hslToHex(40, Math.min(fgS + 20, 70), isDark ? 72 : 42),
    comment: hslToHex(fgH, Math.max(fgS - 20, 5), isDark ? (fgL * 0.5 + bgL * 0.5) : (fgL * 0.5 + bgL * 0.5)),
    function: hslToHex(210, Math.min(fgS + 20, 75), isDark ? 70 : 45),
    // Extra token colors for richer highlighting
    number: hslToHex(20, Math.min(fgS + 15, 65), isDark ? 68 : 48),
    builtin: hslToHex(180, Math.min(fgS + 15, 60), isDark ? 65 : 40),
    variable: hslToHex((fgH + 30) % 360, Math.min(fgS + 5, 60), isDark ? fgL : fgL),
    params: hslToHex(fgH, Math.max(fgS - 5, 10), isDark ? Math.min(fgL + 8, 85) : Math.max(fgL - 8, 25)),
  };
}

// Advanced picker key → CSS variable mapping
export const ADV_KEYS = [
  { key: 'userBubbleBg',       css: '--user-bubble-bg',    label: 'User Chat Bubble', group: 'Chat Bubbles' },
  { key: 'aiBubbleBg',         css: '--ai-bubble-bg',      label: 'AI Chat Bubble',   group: 'Chat Bubbles' },
  { key: 'bubbleBorder',       css: '--bubble-border',     label: 'Border Chat Bubble', group: 'Chat Bubbles' },
  { key: 'sidebarBg',          css: '--sidebar-bg',        label: 'Sidebar Bg',       group: 'Sidebar' },
  { key: 'brandColor',         css: '--brand-color',       label: 'Open Clank Logo',  group: 'Sidebar' },
  { key: 'brandMixTo',         css: '--brand-mix-to',      label: 'Logo Gradient End', group: 'Sidebar' },
  { key: 'hamburgerColor',     css: '--hamburger-color',   label: 'Hamburger Menu',   group: 'Sidebar' },
  { key: 'inputBg',            css: '--input-bg',          label: 'Input Bg',         group: 'Chat Input / Prompt Area' },
  { key: 'inputBorder',        css: '--input-border',      label: 'Input Border',     group: 'Chat Input / Prompt Area' },
  { key: 'sendBtnBg',          css: '--send-btn-bg',       label: 'Send Btn',         group: 'Chat Input / Prompt Area' },
  { key: 'sendBtnHover',       css: '--send-btn-hover',    label: 'Send Hover',       group: 'Chat Input / Prompt Area' },
  { key: 'codeBg',             css: '--code-bg',           label: 'Code Bg',          group: 'Code Blocks' },
  { key: 'codeFg',             css: '--code-fg',           label: 'Code Text',        group: 'Code Blocks' },
  { key: 'toggleActive',       css: '--toggle-active',     label: 'Toggle On',        group: 'Controls' },
];

export function computeAdvancedDefaults(colors) {
  const syn = deriveSyntaxColors(colors);
  const red = colors.red || THEME_ACCENT_DEFAULT;
  return {
    userBubbleBg: colors.bg,
    aiBubbleBg: colors.panel,
    bubbleBorder: colors.border,
    sidebarBg: colors.panel,
    brandColor: red,
    brandMixTo: colors.fg,
    hamburgerColor: colors.fg,
    inputBg: colors.panel,
    inputBorder: colors.border,
    sendBtnBg: red,
    sendBtnHover: red,
    codeBg: syn.bg,
    codeFg: syn.fg,
    toggleActive: red,
  };
}

// The accent and status tokens of one palette. `presetAdvanced` is the advanced
// table of the active Clanker preset, or nothing outside the Clanker themes.
export function accentTokens(palette, presetAdvanced) {
  const advanced = palette.advanced || {};
  const red = palette.red || THEME_ACCENT_DEFAULT;
  const accent = advanced.accentPrimary || red;
  const clankerDefault = !!presetAdvanced
    && String(advanced.brandColor).toUpperCase() === presetAdvanced.brandColor.toUpperCase();
  const hover = advanced.accentHover || advanced.sendBtnHover || (clankerDefault ? THEME_ACCENT_HOVER : accent);
  const error = advanced.accentError || THEME_ERROR_DEFAULT;
  return {
    '--red': red, '--accent': accent, '--accent-primary': accent, '--accent-hover': hover,
    '--accent-focus': advanced.accentFocus || (clankerDefault ? THEME_ACCENT_FOCUS : accent),
    '--accent-selection': accent,
    '--accent-disabled': advanced.accentDisabled || (clankerDefault ? THEME_ACCENT_DISABLED : accent),
    '--accent-error': error, '--color-accent': accent, '--color-error': error, '--color-danger': error,
    '--color-success': advanced.successColor || THEME_SUCCESS_DEFAULT,
  };
}

export const COLOR_ROLES = ['bg', 'fg', 'panel', 'border', 'red'];
export const DENSITIES = ['compact', 'comfortable', 'spacious'];
// Advanced colours without a picker; an import or the login projection may carry them.
export const ACCENT_OVERRIDE_KEYS = ['accentPrimary', 'accentHover', 'accentFocus', 'accentDisabled', 'accentError', 'successColor'];
export const CUSTOM_THEME_NAME = /^[a-z0-9-]{1,32}$/;

// Every token theme.js writes onto the root element for one palette. `identity`
// is the active Clanker theme name, or nothing outside the Clanker themes.
export function rootTokens(colors, identity) {
  const palette = { ...(colors || {}), advanced: { ...(colors?.advanced || {}) } };
  const syntax = deriveSyntaxColors(palette);
  const defaults = computeAdvancedDefaults(palette);
  return {
    '--bg': palette.bg, '--fg': palette.fg, '--panel': palette.panel, '--border': palette.border,
    ...accentTokens(palette, identity && THEMES[identity].advanced),
    '--hl-bg': syntax.bg, '--hl-fg': syntax.fg, '--hl-keyword': syntax.keyword, '--hl-string': syntax.string,
    '--hl-comment': syntax.comment, '--hl-function': syntax.function, '--hl-number': syntax.number,
    '--hl-builtin': syntax.builtin, '--hl-variable': syntax.variable, '--hl-params': syntax.params,
    ...Object.fromEntries(ADV_KEYS.map(({ key, css }) => [css, palette.advanced[key] || defaults[key]])),
  };
}

// What the inline boot script of index.html needs before the modules load.
export function bootData() {
  return {
    defaultTheme: DEFAULT_THEME,
    presets: Object.fromEntries(CLANKER_IDENTITIES.map(name => [name, { ...THEMES[name], advanced: { ...THEMES[name].advanced } }])),
    accent: { base: THEME_ACCENT_DEFAULT, hover: THEME_ACCENT_HOVER, focus: THEME_ACCENT_FOCUS,
      disabled: THEME_ACCENT_DISABLED, error: THEME_ERROR_DEFAULT, success: THEME_SUCCESS_DEFAULT },
    advanced: Object.fromEntries(ADV_KEYS.map(({ key, css }) => [key, css])),
    fonts: FONT_MAP,
    defaultFont: DEFAULT_FONT,
    effects: Object.fromEntries(CLANKER_IDENTITIES.map(name => [name, {
      pattern: THEME_DEFAULT_PATTERN[name], effectColor: THEME_DEFAULT_EFFECT_COLOR[name],
      intensity: THEME_DEFAULT_INTENSITY[name], size: THEME_DEFAULT_SIZE[name],
    }])),
  };
}

// The schema both sides validate with. The server reads its generated copy,
// static/js/theme/schema.json, through src/theme_schema.py.
export function themeSchema() {
  return {
    themes: Object.keys(THEMES),
    defaultTheme: DEFAULT_THEME,
    colorRoles: COLOR_ROLES,
    advancedColors: [...ADV_KEYS.map(({ key }) => key), ...ACCENT_OVERRIDE_KEYS],
    fonts: Object.keys(FONT_MAP),
    densities: DENSITIES,
    bounds: { effectIntensity: [0, 1], effectSize: [0.2, 5], edgeHardness: [0, 100] },
    customThemes: { max: MAX_CUSTOM_THEMES, name: CUSTOM_THEME_NAME.source, fontMaxLength: 64 },
  };
}

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const inBounds = (value, [low, high]) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;

// One custom theme entry as saveCustomTheme writes it. Returns the reason it is
// refused, or '' when it is valid. `patternIds` is the background registry's id
// set. src/theme_schema.py `custom_theme_error` applies the same rules, and
// tests/themes_schema.mjs runs both over tests/themes_schema_cases.json.
export function customThemeError(entry, patternIds, schema = themeSchema()) {
  if (!isObject(entry)) return 'not an object';
  const known = new Set([...schema.colorRoles, 'advanced', 'font', 'density', 'layout', 'bgPattern', 'bgEffectColor',
    'bgEffectIntensity', 'bgEffectSize', 'bgEffectControls', 'frosted']);
  for (const key of Object.keys(entry)) if (!known.has(key)) return `unknown field ${key}`;
  for (const role of schema.colorRoles) if (!themeColor(entry[role])) return `${role} is not a hex colour`;
  if (entry.advanced !== undefined) {
    if (!isObject(entry.advanced)) return 'advanced is not an object';
    for (const [key, value] of Object.entries(entry.advanced)) {
      if (!schema.advancedColors.includes(key)) return `unknown advanced colour ${key}`;
      if (!themeColor(value)) return `advanced.${key} is not a hex colour`;
    }
  }
  if (entry.font !== undefined && (typeof entry.font !== 'string' || !entry.font || entry.font.length > schema.customThemes.fontMaxLength)) return 'font is not a short name';
  if (entry.density !== undefined && !schema.densities.includes(entry.density)) return 'density is not listed';
  if (entry.layout !== undefined) {
    if (!isObject(entry.layout)) return 'layout is not an object';
    for (const key of Object.keys(entry.layout)) if (!['edgeHardness', 'useDefaultHardness'].includes(key)) return `unknown layout field ${key}`;
    if (entry.layout.edgeHardness !== undefined && !inBounds(entry.layout.edgeHardness, schema.bounds.edgeHardness)) return 'layout.edgeHardness is out of range';
    if (entry.layout.useDefaultHardness !== undefined && typeof entry.layout.useDefaultHardness !== 'boolean') return 'layout.useDefaultHardness is not a boolean';
  }
  if (entry.bgPattern !== undefined && !(typeof entry.bgPattern === 'string' && patternIds.has(entry.bgPattern))) return 'bgPattern is not a registered background';
  if (entry.bgEffectColor !== undefined && entry.bgEffectColor !== '' && !themeColor(entry.bgEffectColor)) return 'bgEffectColor is not a hex colour';
  if (entry.bgEffectIntensity !== undefined && !inBounds(entry.bgEffectIntensity, schema.bounds.effectIntensity)) return 'bgEffectIntensity is out of range';
  if (entry.bgEffectSize !== undefined && !inBounds(entry.bgEffectSize, schema.bounds.effectSize)) return 'bgEffectSize is out of range';
  if (entry.bgEffectControls !== undefined && !isObject(entry.bgEffectControls)) return 'bgEffectControls is not an object';
  if (entry.frosted !== undefined && typeof entry.frosted !== 'boolean') return 'frosted is not a boolean';
  return '';
}

// The whole custom theme catalogue, name -> entry.
export function customThemesError(catalogue, patternIds, schema = themeSchema()) {
  if (!isObject(catalogue)) return 'not an object';
  const names = Object.keys(catalogue);
  if (names.length > schema.customThemes.max) return `more than ${schema.customThemes.max} themes`;
  for (const name of names) {
    if (!new RegExp(schema.customThemes.name).test(name)) return `${name}: not a theme name`;
    if (schema.themes.includes(name)) return `${name}: a built-in theme name`;
    const error = customThemeError(catalogue[name], patternIds, schema);
    if (error) return `${name}: ${error}`;
  }
  return '';
}
