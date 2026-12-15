import { CLANKER_THEME_DEFAULTS } from './themeDefaults.js';
import {
  ADV_KEYS, CLANKER_IDENTITIES, CLASS_DEFAULT_TOKENS, DEFAULT_DENSITY, DEFAULT_EDGE_HARDNESS, DEFAULT_FONT, DEFAULT_THEME,
  FONT_MAP, MAX_CUSTOM_THEMES, THEMES, THEME_ACCENT_DEFAULT, THEME_DEFAULT_EFFECT_COLOR, THEME_DEFAULT_FROSTED,
  THEME_DEFAULT_INTENSITY, THEME_DEFAULT_PATTERN, THEME_DEFAULT_SIZE, THEME_ERROR_DEFAULT, THEME_LABELS,
  THEME_ACCENT_DISABLED, THEME_ACCENT_FOCUS, THEME_ACCENT_HOVER,
  accentTokens, computeAdvancedDefaults, customThemesError, hexToHSL, hslToHex, normalizeUiFont, rootTokens, themeColor,
} from './theme/tokens.js';
import { projectDeliverableAppearance, readDeliverableThemeRoles } from './theme/deliverableAppearance.js';
import { recordPresentation, achievementOwner, activityDigest } from './achievementProducer.js';
// Theme system — preset themes + custom color editing, stored in localStorage
// ES6 module

import Storage from './storage.js';
import uiModule from './ui.js';
import { initColorPickers, attachColorPicker } from './colorPicker.js';
import { makeWindowDraggable } from './windowDrag.js';
import { snapModalToZone } from './tileManager.js';
import {
  activeBackground, backgroundEffectCache, disposeBackground, invalidateBackground, mountBackground as mountBackgroundCanvas,
  setBackgroundPaletteFull,
} from './graphics/background-canvas.js';
import {
  BACKGROUND_EFFECT_CONTROLS, backgroundEffectControlsFor, copyBackgroundEffectControlValues,
  getBackgroundEffectControlValue, setBackgroundEffectControlValue, setBackgroundEffectControlValues,
} from './graphics/backgrounds/controls.js';
import {
  THEME_EMOJI_CANVAS_IDS, canRenderThemeEmoji, invalidateThemeEmojiCatalogue, prepareThemeEmojiCatalog,
  reselectThemeEmojiAssets, setThemeEmojiAuthority,
} from './graphics/backgrounds/emoji-pool.js';
import { BACKGROUNDS, BACKGROUND_BY_ID, BACKGROUND_CLASSES, BACKGROUND_PICKER } from './graphics/backgrounds/registry.js';

import { appearanceDefaults as STARFIELD_APPEARANCE } from './graphics/backgrounds/clanker-starfield.js';
export { getBackgroundEffectControlValue };
export { THEMES };


const STARFIELD_PATTERN = 'clanker-starfield';
const LS_KEY = 'openclank-theme';
const CUSTOM_THEMES_KEY = 'openclank-custom-themes';
const THEME_SNAPSHOT_VERSION = 3;
const THEME_OWNER_PREFIX = `${LS_KEY}:scope:`;
let _themeOwner = null;
// Committed, owner-fenced runtime projection of the existing per-account preference.
let _deliverableMotion = null;
let _deliverableMotionReadEpoch = 0;
let _appliedDeliverableTheme = null;
let _themeAccountId = null;
let _themeHydrationGeneration = 0;
let _themeSaveRevision = 0;
let _themeSaveQueue = Promise.resolve();
let _loginThemePreference = null;
let _themeHydrationPromise = null;
let _themeHydrationRequest = null;
let _themeInitPromise = null;

function _normalizeEdgeHardness(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_EDGE_HARDNESS;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(0, Math.min(100, Math.round(numeric))) : DEFAULT_EDGE_HARDNESS;
}
function _isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function _copyThemeValue(value) {
  if (Array.isArray(value)) return value.map(_copyThemeValue);
  if (!_isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, _copyThemeValue(item)]));
}

function _freezeThemeValue(value) {
  if (!_isPlainObject(value) && !Array.isArray(value)) return value;
  Object.values(value).forEach(_freezeThemeValue);
  return Object.freeze(value);
}

function _themeOwnerKey(owner = _themeOwner) {
  const id = String(owner || '').trim();
  return id ? `${THEME_OWNER_PREFIX}${encodeURIComponent(id)}` : LS_KEY;
}

function _browserThemeKey(owner = _themeOwner) { return `${_themeOwnerKey(owner)}:browser`; }
function _browserThemeEnabledKey(owner = _themeOwner) { return `${_themeOwnerKey(owner)}:browser-enabled`; }
function _pendingThemeKey(owner = _themeOwner) { return `${_themeOwnerKey(owner)}:pending`; }

function _browserTheme() {
  return _themeOwner && Storage.getJSON(_browserThemeEnabledKey(), false) === true
    ? normalizeStoredTheme(Storage.getJSON(_browserThemeKey(), null)) : null;
}

function _customThemeStorageKey(owner = _themeOwner, browser = false) {
  return owner ? `${CUSTOM_THEMES_KEY}:scope:${encodeURIComponent(String(owner))}${browser ? ':browser' : ''}` : CUSTOM_THEMES_KEY;
}

function _themeSourcePalette(input) {
  if (!_isPlainObject(input)) return {};
  const nested = _isPlainObject(input.palette) ? input.palette : {};
  const flat = _isPlainObject(input.colors) ? input.colors : {};
  const overrides = _isPlainObject(input.overrides) && _isPlainObject(input.overrides.colors)
    ? input.overrides.colors : {};
  return { ...flat, ...nested, ...overrides };
}

/**
 * Return the complete versioned theme state used by boot, preview, hydration,
 * save and reset. Flat aliases are retained for older callers while the
 * nested fields make provenance and absent values explicit.
 */
export function normalizeThemeSnapshot(input = null, context = {}) {
  const source = _isPlainObject(input) ? input : {};
  let name = source.identity?.name || source.name || context.name || DEFAULT_THEME;
  const builtIn = Object.prototype.hasOwnProperty.call(THEMES, name);
  if (!builtIn && !_isPlainObject(source.colors) && !_isPlainObject(source.palette)
      && !_isPlainObject(source.overrides?.colors)) return null;

  const base = builtIn ? THEMES[name] : (THEMES[DEFAULT_THEME] || {});
  const rawPalette = _themeSourcePalette(source);
  const palette = {};
  for (const key of ['bg', 'fg', 'panel', 'border', 'red']) {
    const candidate = themeColor(rawPalette[key]);
    const fallback = themeColor(base[key]) || (key === 'red' ? THEME_ACCENT_DEFAULT : '#000000');
    palette[key] = candidate || fallback;
  }

  const rawAdvanced = {
    ...(builtIn && _isPlainObject(base.advanced) ? _copyThemeValue(base.advanced) : {}),
    ...(_isPlainObject(rawPalette.advanced) ? _copyThemeValue(rawPalette.advanced) : {}),
    ...(_isPlainObject(source.advanced) ? _copyThemeValue(source.advanced) : {}),
    ...(_isPlainObject(source.overrides?.advanced) ? _copyThemeValue(source.overrides.advanced) : {}),
  };
  // v3 wrote the whole preset into overrides, including its old gold sidebar.
  // A partial/custom palette or a subsequent explicit gold choice must survive.
  const savedAdvanced = source.overrides?.advanced;
  if (name === 'clanker-light' && source.version === 3 && source.identity?.sidebarRevision == null
      && Object.keys(source.overrides?.colors || {}).length === 0
      && String(savedAdvanced?.sidebarBg).toUpperCase() === '#F4B827'
      && Object.entries(base.advanced).every(([key, color]) =>
        ['sidebarBg', 'sendBtnBg', 'brandColor', 'brandMixTo'].includes(key)
        || String(savedAdvanced[key]).toUpperCase() === color.toUpperCase())) {
    rawAdvanced.sidebarBg = base.advanced.sidebarBg;
  }
  const explicitAdvanced = {};
  for (const [key, value] of Object.entries(rawAdvanced)) {
    const color = themeColor(value);
    explicitAdvanced[key] = color || value;
  }
  const clankerDefault = name === 'clanker-dark' || name === 'clanker-light';
  const accent = themeColor(explicitAdvanced.accentPrimary) || palette.red;
  const accentHover = themeColor(explicitAdvanced.accentHover)
    || (clankerDefault ? THEME_ACCENT_HOVER : (themeColor(explicitAdvanced.sendBtnHover) || palette.red));
  const accentFocus = themeColor(explicitAdvanced.accentFocus)
    || (clankerDefault ? THEME_ACCENT_FOCUS : palette.red);
  const accentDisabled = themeColor(explicitAdvanced.accentDisabled)
    || (clankerDefault ? THEME_ACCENT_DISABLED : palette.red);
  const accentError = themeColor(explicitAdvanced.accentError) || THEME_ERROR_DEFAULT;
  const normalizedAdvanced = {
    ...explicitAdvanced, accentPrimary: accent, accentHover, accentFocus,
    accentDisabled, accentError,
  };
  // Read the nested snapshot fields first, then fill gaps from the legacy
  // flat record.  A partially migrated record can contain both; choosing the
  // nested object wholesale used to discard its legacy pattern/options.
  const options = {
    ...(source.background || {}),
    ...source,
    ...(_isPlainObject(source.background) ? source.background : {}),
  };
  const typography = {
    ...source,
    ...(_isPlainObject(source.typography) ? source.typography : {}),
  };
  const suppliedPattern = options.pattern || options.bgPattern || '';
  const rawPattern = suppliedPattern || THEME_DEFAULT_PATTERN[name] || 'none';
  const rawControlValues = options.controls || options.bgEffectControls || {};
  const controls = _isPlainObject(rawControlValues) ? _copyThemeValue(rawControlValues) : {};
  for (const [controlPattern, defaults] of Object.entries(CLANKER_THEME_DEFAULTS[name]?.controls || {})) {
    controls[controlPattern] = { ...defaults, ...controls[controlPattern] };
  }
  const pattern = rawPattern;
  const effectDefaults = pattern === STARFIELD_PATTERN ? STARFIELD_APPEARANCE : {};
  const effectColor = options.effectColor || options.bgEffectColor || effectDefaults.effectColor || THEME_DEFAULT_EFFECT_COLOR[name] || '';
  const effectIntensity = options.effectIntensity ?? options.bgEffectIntensity
    ?? effectDefaults.effectIntensity ?? THEME_DEFAULT_INTENSITY[name] ?? 1;
  const effectSize = options.effectSize ?? options.bgEffectSize ?? effectDefaults.effectSize ?? THEME_DEFAULT_SIZE[name] ?? 1;
  const appearanceBucket = pattern === STARFIELD_PATTERN ? 'starfield' : 'other';
  const remembered = {};
  const inactiveBucket = appearanceBucket === 'starfield' ? 'other' : 'starfield';
  const inactive = options.appearanceByEffect?.[inactiveBucket];
  if (_isPlainObject(inactive)) {
    remembered[inactiveBucket] = {
      effectColor: themeColor(inactive.effectColor) ? inactive.effectColor : '',
      effectIntensity: Number.isFinite(inactive.effectIntensity) ? Math.min(1, Math.max(0, inactive.effectIntensity)) : 1,
      effectSize: Number.isFinite(inactive.effectSize) ? Math.min(5, Math.max(.2, inactive.effectSize)) : 1,
    };
  }
  remembered[appearanceBucket] = { effectColor, effectIntensity: Number(effectIntensity), effectSize: Number(effectSize) };
  const font = normalizeUiFont(typography.font || source.font);
  const density = typography.density || DEFAULT_DENSITY;
  const edgeHardness = source.layout?.useDefaultHardness === true ? DEFAULT_EDGE_HARDNESS : _normalizeEdgeHardness(source.layout?.edgeHardness);
  const frosted = options.frosted !== undefined ? !!options.frosted : THEME_DEFAULT_FROSTED[name] === true;
  const reduced = source.motion?.reduced !== undefined
    ? !!source.motion.reduced : !!source.reducedMotion;
  const paletteOverrides = builtIn
    ? Object.fromEntries(Object.keys(rawPalette).filter(key => ['bg', 'fg', 'panel', 'border', 'red'].includes(key)
      && themeColor(rawPalette[key]) && String(rawPalette[key]).toUpperCase() !== String(base[key]).toUpperCase())
      .map(key => [key, palette[key]]))
    : { ...palette };
  const snapshot = {
    version: THEME_SNAPSHOT_VERSION,
    accountId: context.accountId || source.accountId || null,
    identity: { name, kind: builtIn ? 'builtin' : 'custom', overridePresent: Object.keys(paletteOverrides).length > 0,
      ...(name === 'clanker-light' ? {sidebarRevision: 2} : {}) },
    palette,
    overrides: { colors: paletteOverrides, advanced: normalizedAdvanced },
    typography: { font, density },
    layout: { edgeHardness, useDefaultHardness: typeof source.layout?.useDefaultHardness === 'boolean' ? source.layout.useDefaultHardness : edgeHardness === DEFAULT_EDGE_HARDNESS },
    background: {
      pattern, effectColor, effectIntensity: Number(effectIntensity), effectSize: Number(effectSize),
      controls: _copyThemeValue(controls), appearanceByEffect: remembered, frosted,
    },
    motion: { reduced },
    // Compatibility aliases for the existing theme UI and integrations.
    name, colors: { ...palette, advanced: { ...normalizedAdvanced } }, font, density,
    bgPattern: pattern, bgEffectColor: effectColor, bgEffectIntensity: Number(effectIntensity),
    bgEffectSize: Number(effectSize), bgEffectControls: _copyThemeValue(controls), frosted,
  };
  // The controller never mutates a snapshot. A new value is produced on each
  // preview/save, so an old account response cannot alter live state.
  return _freezeThemeValue(snapshot);
}

// No default: omitted args must stay `undefined` so `_themeOwnerKey` falls
// back to the active owner. An explicit `null` still means "no owner".
export function themeStorageKey(owner) {
  return _themeOwnerKey(owner);
}

// ── Custom theme persistence ──
function _loadCustomThemes() {
  const value = Storage.getJSON(_customThemeStorageKey(_themeOwner, Boolean(_browserTheme())), {});
  return _isPlainObject(value) ? value : {};
}
function _saveCustomThemes(obj) {
  Storage.setJSON(_customThemeStorageKey(_themeOwner, Boolean(_browserTheme())), obj);
}
function _writeCustomThemeEntry(name, colors, opts) {
  const ct = _loadCustomThemes();
  // Enforce limit — allow overwriting existing, block new past max
  if (!ct[name] && Object.keys(ct).length >= MAX_CUSTOM_THEMES) {
    return 'limit';
  }
  const snapshot = normalizeThemeSnapshot({ name, colors, ...(opts || {}) }, { name, accountId: _themeOwner, preserveExplicit: true });
  if (!snapshot) return 'invalid';
  const entry = { ...snapshot.colors };
  if (opts) {
    if (opts.font) entry.font = opts.font;
    if (opts.density) entry.density = opts.density;
    entry.layout = { ...snapshot.layout };
    if (opts.bgPattern) entry.bgPattern = opts.bgPattern;
    if (opts.bgEffectColor) entry.bgEffectColor = opts.bgEffectColor;
    if (opts.bgEffectIntensity !== undefined) entry.bgEffectIntensity = opts.bgEffectIntensity;
    if (opts.bgEffectSize !== undefined) entry.bgEffectSize = opts.bgEffectSize;
    if (opts.bgEffectControls) entry.bgEffectControls = copyBackgroundEffectControlValues(opts.bgEffectControls);
    if (opts.frosted !== undefined) entry.frosted = !!opts.frosted;
  }
  // The server applies the same schema (src/theme_schema.py) and refuses the
  // whole catalogue, so nothing invalid is stored here either.
  const refused = customThemesError({ ...ct, [name]: entry }, new Set(['none', ...BACKGROUND_BY_ID.keys()]));
  if (refused) return refused;
  ct[name] = entry;
  _saveCustomThemes(ct);
  _syncCustomThemesToServer(ct);
  return 'ok';
}
export function saveCustomTheme(name, colors, opts) {
  const result = _writeCustomThemeEntry(name, colors, opts);
  if (result !== 'ok') return result;
  initThemeUI();
  return 'ok';
}
export function deleteCustomTheme(name) {
  const ct = _loadCustomThemes();
  delete ct[name];
  _saveCustomThemes(ct);
  _syncCustomThemesToServer(ct);
  initThemeUI();
}
function _syncCustomThemesToServer(ct) {
  const expected_account_id = _themeAccountId;
  if (!expected_account_id || _browserTheme()) return;
  try {
    fetch('/api/prefs/custom-themes', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ value: ct, expected_account_id }),
    }).catch(e => console.warn('Theme sync (custom) failed:', e));
  } catch (e) { console.warn('Theme sync (custom) error:', e); }
}

function generateHarmonyColors(accentHex, harmonyType, mode) {
  const [h, s] = hexToHSL(accentHex);
  const isDark = mode === 'dark';

  let bgH, bgS, bgL, fgS, fgL, panelL, borderH, borderS, borderL;

  if (harmonyType === 'complementary') {
    bgH = h; bgS = Math.max(s * 0.15, 3);
    bgL = isDark ? 13 : 95; fgL = isDark ? 85 : 15; fgS = Math.max(s * 0.2, 5);
    panelL = isDark ? 8 : 98;
    borderH = h; borderS = Math.max(s * 0.25, 8); borderL = isDark ? 28 : 75;
  } else if (harmonyType === 'analogous') {
    bgH = (h - 30 + 360) % 360; bgS = Math.max(s * 0.12, 3);
    bgL = isDark ? 14 : 95; fgL = isDark ? 84 : 18; fgS = Math.max(s * 0.15, 5);
    panelL = isDark ? 9 : 97;
    borderH = (h + 30) % 360; borderS = Math.max(s * 0.3, 10); borderL = isDark ? 30 : 72;
  } else if (harmonyType === 'triadic') {
    bgH = (h + 240) % 360; bgS = Math.max(s * 0.1, 2);
    bgL = isDark ? 13 : 96; fgL = isDark ? 86 : 14; fgS = Math.max(s * 0.18, 5);
    panelL = isDark ? 8 : 99;
    borderH = (h + 120) % 360; borderS = Math.max(s * 0.2, 8); borderL = isDark ? 28 : 74;
  } else { // monochromatic
    bgH = h; bgS = Math.max(s * 0.08, 2);
    bgL = isDark ? 12 : 96; fgL = isDark ? 87 : 13; fgS = Math.max(s * 0.15, 5);
    panelL = isDark ? 7 : 99;
    borderH = h; borderS = Math.max(s * 0.2, 6); borderL = isDark ? 26 : 76;
  }

  return {
    bg: hslToHex(bgH, bgS, bgL),
    fg: hslToHex(h, fgS, fgL),
    panel: hslToHex(bgH, bgS * 0.6, panelL),
    border: hslToHex(borderH, borderS, borderL),
    red: accentHex,
  };
}

export function applyColors(colors) {
  backgroundEffectCache.clear();
  // Start from a known palette on every application. In particular, a custom
  // four-color record without `red` must not inherit the previous theme's
  // accent from the document root.
  // Built-in snapshots already contain their complete advanced palette. A
  // custom snapshot must resolve absent advanced colors from its own basic
  // palette, otherwise Clanker-specific values bleed into custom themes.
  const palette = {
    ...(colors && typeof colors === 'object' ? colors : {}),
    advanced: { ...(colors?.advanced || {}) },
  };
  const identity = CLANKER_IDENTITIES.find(name => document.body.classList.contains('theme-' + name));
  const tokens = rootTokens(palette, identity);
  const s = document.documentElement.style;
  for (const [key, value] of Object.entries(tokens)) s.setProperty(key, value);
  // A Clanker class rule declares some of these on body. A value that differs
  // from the preset is mirrored there so it beats the class default; an
  // unchanged one is removed so the class default applies.
  const preset = identity && accentTokens(THEMES[identity], THEMES[identity].advanced);
  for (const key of CLASS_DEFAULT_TOKENS['clanker-light']) {
    const changed = (CLASS_DEFAULT_TOKENS[identity] || []).includes(key) && tokens[key].toUpperCase() !== preset[key].toUpperCase();
    if (changed) document.body.style.setProperty(key, tokens[key]);
    else document.body.style.removeProperty(key);
  }

  // Keep the mobile browser toolbar / status bar matched to the theme bg
  // (same as the early head-script does on first paint).
  const _mtc = document.querySelector('meta[name="theme-color"]');
  if (_mtc && palette.bg && _mtc.getAttribute('content') !== palette.bg) _mtc.setAttribute('content', palette.bg);

  // Update favicon to match theme accent color
  _updateFavicon(palette.red || THEME_ACCENT_DEFAULT);
}

// Per-route SVG shape registry — kept in sync with the inline favicon
// script in index.html so a theme change keeps the route icon, not the
// default project mark. Returns the inner SVG markup colored with `fg`.
const _ROUTE_FAVICON_SHAPES = {
  '/calendar':
    "<rect x='4' y='6' width='24' height='22' rx='2' fill='none' stroke='__C__' stroke-width='2.5'/>" +
    "<line x1='4' y1='12' x2='28' y2='12' stroke='__C__' stroke-width='2.5'/>" +
    "<line x1='10' y1='3' x2='10' y2='9' stroke='__C__' stroke-width='2.5' stroke-linecap='round'/>" +
    "<line x1='22' y1='3' x2='22' y2='9' stroke='__C__' stroke-width='2.5' stroke-linecap='round'/>",
  '/notes':
    "<rect x='6' y='4' width='20' height='24' rx='2' fill='none' stroke='__C__' stroke-width='2.5'/>" +
    "<line x1='10' y1='10' x2='22' y2='10' stroke='__C__' stroke-width='2'/>" +
    "<line x1='10' y1='15' x2='22' y2='15' stroke='__C__' stroke-width='2'/>" +
    "<line x1='10' y1='20' x2='18' y2='20' stroke='__C__' stroke-width='2'/>",
  '/cookbook':
    "<path d='M5 8 L5 26 A2 2 0 0 0 7 28 L25 28 A2 2 0 0 0 27 26 L27 8' fill='none' stroke='__C__' stroke-width='2.5' stroke-linejoin='round'/>" +
    "<path d='M9 4 L23 4 L23 8 L9 8 Z' fill='none' stroke='__C__' stroke-width='2.5' stroke-linejoin='round'/>" +
    "<line x1='11' y1='14' x2='21' y2='14' stroke='__C__' stroke-width='2'/>" +
    "<line x1='11' y1='19' x2='17' y2='19' stroke='__C__' stroke-width='2'/>",
  '/email':
    "<rect x='4' y='7' width='24' height='18' rx='2' fill='none' stroke='__C__' stroke-width='2.5'/>" +
    "<path d='M5 9 L16 17 L27 9' fill='none' stroke='__C__' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'/>",
  '/memory':
    "<path d='M16 5 C10 5 6 9 6 14 C6 19 10 21 11 22 L11 26 L21 26 L21 22 C22 21 26 19 26 14 C26 9 22 5 16 5 Z' fill='none' stroke='__C__' stroke-width='2.5' stroke-linejoin='round'/>" +
    "<line x1='12' y1='28' x2='20' y2='28' stroke='__C__' stroke-width='2'/>",
  '/gallery':
    "<rect x='4' y='4' width='24' height='24' rx='2' fill='none' stroke='__C__' stroke-width='2.5'/>" +
    "<circle cx='12' cy='12' r='2.5' fill='__C__'/>" +
    "<path d='M4 22 L11 16 L18 21 L23 17 L28 22' fill='none' stroke='__C__' stroke-width='2.5' stroke-linejoin='round'/>",
  '/tasks':
    "<rect x='4' y='4' width='24' height='24' rx='3' fill='none' stroke='__C__' stroke-width='2.5'/>" +
    "<path d='M9 16 L14 21 L23 11' fill='none' stroke='__C__' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'/>",
  '/library':
    "<rect x='5' y='5' width='5' height='22' rx='1' fill='none' stroke='__C__' stroke-width='2.5'/>" +
    "<rect x='13' y='5' width='5' height='22' rx='1' fill='none' stroke='__C__' stroke-width='2.5'/>" +
    "<rect x='21' y='8' width='6' height='19' rx='1' fill='none' stroke='__C__' stroke-width='2.5' transform='rotate(8 24 17)'/>",
};

function _updateFavicon(fg) {
  const path = (window.location.pathname || '').toLowerCase();
  const routeShape = _ROUTE_FAVICON_SHAPES[path];
  let svg;
  if (routeShape) {
    svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'>${routeShape.split('__C__').join(fg)}</svg>`;
  } else {
    svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><path d='M16 3 29 27H3Z' fill='none' stroke='${fg}' stroke-width='2' stroke-linejoin='round'/><path d='M8.5 17Q16 7 23.5 17Q16 27 8.5 17ZM16 13.3a3.7 3.7 0 1 0 0 7.4 3.7 3.7 0 1 0 0-7.4Z' fill='${fg}' fill-rule='evenodd' clip-rule='evenodd'/><circle cx='16' cy='17' r='1.2' fill='${fg}'/></svg>`;
  }
  const href = 'data:image/svg+xml,' + encodeURIComponent(svg);
  let link = document.querySelector("link[rel='icon']");
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    document.head.appendChild(link);
  }
  if (link.getAttribute('href') !== href) link.href = href;
  let apple = document.querySelector("link[rel='apple-touch-icon']");
  if (!apple) {
    apple = document.createElement('link');
    apple.rel = 'apple-touch-icon';
    document.head.appendChild(apple);
  }
  if (apple.getAttribute('href') !== href) apple.href = href;
}

// Cache of discovered custom fonts: { "Family Name": [ {file, url, format} ] }
let _customFonts = {};
// Track which custom font families already have @font-face injected
const _injectedFonts = new Set();

function _injectFontFace(familyName, variants) {
  if (_injectedFonts.has(familyName)) return;
  const style = document.createElement('style');
  style.dataset.customFont = familyName;
  const fmtMap = { woff2: 'woff2', woff: 'woff', ttf: 'truetype', otf: 'opentype' };
  for (const v of variants) {
    style.textContent += `@font-face { font-family: '${familyName}'; src: url('${v.url}') format('${fmtMap[v.format] || v.format}'); font-display: swap; }\n`;
  }
  document.head.appendChild(style);
  _injectedFonts.add(familyName);
}

export function applyFontDensity(font, density) {
  const f = normalizeUiFont(font);
  const d = density || DEFAULT_DENSITY;
  let family = FONT_MAP[f];
  if (!family && _customFonts[f]) {
    // It's a custom font from the local folder
    _injectFontFace(f, _customFonts[f]);
    family = "'" + f + "', sans-serif";
  }
  if (!family) family = FONT_MAP[DEFAULT_FONT];
  document.documentElement.style.setProperty('--font-family', family);
  document.documentElement.classList.remove('density-compact', 'density-spacious');
  if (d !== 'comfortable') document.documentElement.classList.add('density-' + d);
}

export function applyEdgeHardness(value) {
  const hardness = _normalizeEdgeHardness(value);
  // 50 keeps each surface's existing radius; endpoints soften or square it.
  document.documentElement.style.setProperty('--theme-radius-scale', String((100 - hardness) / 50));
  return hardness;
}

function _setEdgeHardnessMode(useDefault) {
  const toggle = document.getElementById('theme-edge-hardness-default');
  const slider = document.getElementById('theme-edge-hardness');
  if (toggle) toggle.checked = !!useDefault;
  if (slider) {
    slider.disabled = !!useDefault;
    if (useDefault) slider.value = String(DEFAULT_EDGE_HARDNESS);
  }
  _syncEdgeHardnessValue();
}

function _syncEdgeHardnessValue() {
  const slider = document.getElementById('theme-edge-hardness');
  const output = document.getElementById('theme-edge-hardness-value');
  if (!slider) return;
  const hardness = _normalizeEdgeHardness(slider.value);
  const label = slider.disabled ? `${hardness}% · Default`
    : hardness === 0 ? '0% · Softest' : hardness === 100 ? '100% · Square' : `${hardness}%`;
  if (output) output.textContent = label;
  slider.setAttribute('aria-valuetext', label);
}

// UI text-size scale (accessibility). Global and independent of the active
// theme, so the chosen size persists across theme switches. Stored as a plain
// percentage string ('100' | '110' | '125' | '150').
const UI_SCALE_KEY = 'openclank-ui-scale';
const DEFAULT_UI_SCALE = '100';

export function applyUiScale(scale) {
  const s = scale || DEFAULT_UI_SCALE;
  // Only one non-default scale ('125'). Remove any legacy classes too so an
  // older stored value can't leave a stale zoom applied.
  document.documentElement.classList.remove('ui-scale-110', 'ui-scale-125', 'ui-scale-140');
  if (s === '125') document.documentElement.classList.add('ui-scale-125');
}


function _persistBackgroundEffectControls() {
  const saved = getSaved();
  const name = saved?.name || DEFAULT_THEME;
  const colors = saved?.colors || THEMES[name] || THEMES[DEFAULT_THEME];
  const opts = _getThemeOptions(name, saved || {});
  const pattern = document.getElementById('theme-bg-pattern-select');
  const effectColor = document.getElementById('theme-bg-effect-color');
  const intensity = document.getElementById('theme-bg-intensity');
  const size = document.getElementById('theme-bg-size');
  if (pattern) opts.bgPattern = pattern.value;
  if (effectColor) opts.bgEffectColor = effectColor.value;
  if (intensity) opts.bgEffectIntensity = Number(intensity.value) / 100;
  if (size) opts.bgEffectSize = Number(size.value) / 100;
  opts.bgEffectControls = copyBackgroundEffectControlValues();
  save(name, colors, opts);
}

function _backgroundEffectControlHost() {
  if (typeof document === 'undefined') return null;
  let host = document.getElementById('theme-bg-effect-controls');
  if (host) return host;
  const anchor = document.getElementById('theme-bg-size-group')?.closest('.theme-fd-row');
  if (!anchor) return null;
  host = document.createElement('div');
  host.id = 'theme-bg-effect-controls';
  host.className = 'theme-effect-controls';
  anchor.insertAdjacentElement('afterend', host);
  return host;
}

function _formatBackgroundEffectControlValue(control, value) {
  if (control.displayPercent) return Number(value).toLocaleString(document.documentElement.lang || undefined, {style:'percent'});
  const label = control.labels && (control.labels[value] ?? control.labels[Number(value)]);
  if (label !== undefined) return `${label}${control.unit || ''}`;
  return `${value}${control.unit || ''}`;
}

function _renderBackgroundEffectControls(pattern = _activeBgPattern()) {
  const host = _backgroundEffectControlHost();
  if (!host) return;
  const controls = backgroundEffectControlsFor(pattern);
  const advancedSettings = getBackgroundEffectControlValue(pattern, 'advancedSettings', false);
  host.replaceChildren();
  host.hidden = controls.length === 0;
  const read = key => getBackgroundEffectControlValue(pattern, key, false);
  for (const control of controls) {
    if (control.key !== 'advancedSettings' && control.advanced && !advancedSettings) continue;
    const when = control.showWhen;
    if (when && read(when.key) !== when.value) continue;
    if (control.visibleWhen && !control.visibleWhen(read)) continue;
    const id = `theme-bg-effect-${pattern}-${control.key}`;
    const value = getBackgroundEffectControlValue(pattern, control.key, control.default);
    const group = document.createElement('div');
    group.className = 'theme-effect-control';
    if (control.type === 'select') {
      const label = document.createElement('label');
      label.className = 'theme-fd-label';
      label.htmlFor = id;
      label.textContent = control.label;
      const select = document.createElement('select');
      select.id = id;
      select.className = 'theme-fd-select';
      select.setAttribute('aria-label', control.label);
      for (const option of control.options || []) {
        const item = document.createElement('option');
        item.value = String(option.value);
        item.textContent = option.label;
        select.append(item);
      }
      select.value = value;
      select.addEventListener('change', () => {
        setBackgroundEffectControlValue(pattern, control.key, select.value);
        _persistBackgroundEffectControls();
        _renderBackgroundEffectControls(pattern);
        if (control.key === 'useOneEmojiPool' || control.key === 'splashEmojiMix') reselectThemeEmojiAssets(pattern);
        // A control that selects another renderer variant remounts; any other keeps body state in step.
        const entry = BACKGROUND_BY_ID.get(pattern);
        if (entry?.variant && activeBackground()?.variant !== entry.variant()) applyBgPattern(pattern);
        else entry?.sync?.(true);
        invalidateBackground();
      });
      group.append(label, select);
    } else if (control.type === 'toggle') {
      group.classList.add('theme-effect-toggle');
      const label = document.createElement('label');
      label.className = 'theme-fd-label';
      label.htmlFor = id;
      label.textContent = control.label;
      const toggle = document.createElement('label');
      toggle.className = 'admin-switch';
      const input = document.createElement('input');
      input.id = id;
      input.type = 'checkbox';
      input.checked = value;
      input.setAttribute('aria-label', control.label);
      const slider = document.createElement('span');
      slider.className = 'admin-slider';
      toggle.append(input, slider);
      input.addEventListener('change', () => {
        setBackgroundEffectControlValue(pattern, control.key, input.checked);
        _persistBackgroundEffectControls();
        _renderBackgroundEffectControls(pattern);
        if (control.key === 'useOneEmojiPool' || control.key === 'splashEmojiMix') reselectThemeEmojiAssets(pattern);
        invalidateBackground();
      });
      group.append(label, toggle);
    } else {
      const label = document.createElement('label');
      label.className = 'theme-fd-label theme-effect-control-label';
      label.htmlFor = id;
      const name = document.createElement('span');
      name.textContent = control.label;
      const output = document.createElement('output');
      output.textContent = _formatBackgroundEffectControlValue(control, value);
      label.append(name);
      if (!control.numericInput) label.append(output);
      const input = document.createElement('input');
      input.id = id;
      input.className = 'theme-fd-range';
      input.type = 'range';
      input.min = String(control.min);
      input.max = String(control.max);
      input.step = String(control.step);
      input.value = String(value);
      input.setAttribute('aria-label', control.label);
      input.setAttribute('aria-valuetext', _formatBackgroundEffectControlValue(control, value));
      const number = control.numericInput ? document.createElement('input') : null;
      if (number) {
        number.type = 'number';
        number.inputMode = 'numeric';
        number.step = String(control.step);
        number.value = input.value;
        number.style.inlineSize = 'min(5em, 100%)';
        number.setAttribute('aria-label', control.label + ' (°)');
        number.addEventListener('change', () => {
          const requested = number.valueAsNumber;
          if (Number.isFinite(requested)) {
            input.value = control.wrap ? ((requested % control.wrap) + control.wrap) % control.wrap : requested;
            input.dispatchEvent(new Event('input'));
            input.dispatchEvent(new Event('change'));
          }
          number.value = input.value;
        });
      }
      input.addEventListener('input', () => {
        setBackgroundEffectControlValue(pattern, control.key, input.value);
        if (number) number.value = input.value;
        output.textContent = _formatBackgroundEffectControlValue(control, input.value);
        input.setAttribute('aria-valuetext', output.textContent);
        BACKGROUND_BY_ID.get(pattern)?.sync?.(true);
        invalidateBackground();
      });
      input.addEventListener('change', () => {
        _persistBackgroundEffectControls();
        if (control.key === 'emojiKitchenLikelihood') reselectThemeEmojiAssets(pattern);
      });
      group.append(label, input);
      if (number) group.append(number);
      if (control.help) {
        const help = document.createElement('small');
        help.id = id + '-help';
        help.textContent = control.help;
        input.setAttribute('aria-describedby', help.id);
        number?.setAttribute('aria-describedby', help.id);
        group.append(help);
      }
    }
    host.append(group);
  }
}


export function applyBackgroundEffectControls(values) {
  setBackgroundEffectControlValues(values);
  if (typeof document !== 'undefined') _renderBackgroundEffectControls();
}


export function applyBgEffectColor(color) {
  backgroundEffectCache.clear();
  document.documentElement.style.setProperty('--bg-effect-color', color || '');
  invalidateBackground();
}

export function applyBgEffectIntensity(v) {
  backgroundEffectCache.clear();
  // v is 0..1. Default 1 (full intensity) when missing.
  const n = (v === undefined || v === null || isNaN(v)) ? 1 : Math.max(0, Math.min(1, Number(v)));
  document.documentElement.style.setProperty('--bg-effect-intensity', String(n));
  invalidateBackground();
}

export function applyBgEffectSize(v) {
  backgroundEffectCache.clear();
  // v is a multiplier 0.3..2.5. Default 1 when missing.
  const n = (v === undefined || v === null || isNaN(v)) ? 1 : Math.max(0.2, Math.min(3, Number(v)));
  document.documentElement.style.setProperty('--bg-effect-size', String(n));
  document.documentElement.style.setProperty('--clanker-grid-size', `${Math.round(32 * n)}px`);
  document.documentElement.style.setProperty('--clanker-route-size', `${Math.round(160 * n)}px`);
  invalidateBackground();
}

/** Toggle the global "frosted glass" look — applies a translucent + blurred
 *  treatment to every panel, sidebar, modal, dropdown, and popover via CSS
 *  rules scoped to `body.theme-frosted`. */
export function applyFrostedGlass(on) {
  document.body.classList.toggle('theme-frosted', !!on);
}

// T17: dots paints with `--bg-effect-intensity`, so its intensity control must
// stay discoverable. Size has no visible effect on the fixed dots tile, and
// "none" has neither — hide only the controls that cannot do anything.

function _activeBgPattern() {
  const active = BACKGROUNDS.find(entry => document.body.classList.contains(entry.bodyClass));
  return active ? active.id : 'none';
}

function _syncBgPatternControlVisibility(pattern) {
  const ig = document.getElementById('theme-bg-intensity-group');
  const sg = document.getElementById('theme-bg-size-group');
  if (ig) ig.style.display = pattern === 'none' ? 'none' : '';
  if (sg) sg.style.display = pattern === 'none' || BACKGROUND_BY_ID.get(pattern)?.scalable === false ? 'none' : '';
}

export function applyBgPattern(pattern, config = {}) {
  const p = pattern || 'none';
  const entry = BACKGROUND_BY_ID.get(p);
  if (entry?.usesEmoji() && canRenderThemeEmoji()) prepareThemeEmojiCatalog();
  const force = config.force === true;
  const samePattern = _activeBgPattern() === p;
  for (const background of BACKGROUNDS) background.sync?.(background.id === p);
  // A live owner of this pattern, in its current variant, is kept as it is.
  const owner = activeBackground();
  const owned = !entry?.create || (!!owner && (!entry.variant || owner.variant === entry.variant()));
  if (!force && samePattern && owned) {
    _syncBgPatternControlVisibility(p);
    _renderBackgroundEffectControls(p);
    return;
  }
  backgroundEffectCache.clear();
  document.body.classList.remove(...BACKGROUND_CLASSES);
  disposeBackground();
  if (p !== 'none') document.body.classList.add('bg-pattern-' + p);
  if (entry?.create) mountBackgroundCanvas(entry, entry.create(entry));
  _syncBgPatternControlVisibility(p);
  _renderBackgroundEffectControls(p);
}

// The picker lists what the registry offers.
function _populateBackgroundPicker(select) {
  const selected = select.value;
  select.replaceChildren(...BACKGROUND_PICKER.map(({ id, label, hidden }) => {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = label;
    option.hidden = option.disabled = hidden;
    return option;
  }));
  select.value = selected;
}

function _renderDeliverableMotion(message = '') {
  const control = document.getElementById('deliverable-reduced-motion');
  const status = document.getElementById('deliverable-reduced-motion-status');
  const ready = _deliverableMotion && _deliverableMotion.owner === _themeOwner && _deliverableMotion.account === _themeAccountId
    && _deliverableMotion.generation === _themeHydrationGeneration;
  if (control) { control.disabled = !ready || _deliverableMotion.saving; control.checked = ready ? _deliverableMotion.value : false; }
  if (status) status.textContent = message;
}
async function _loadDeliverableMotion(owner, account, generation) {
  if (!account) { _renderDeliverableMotion('Sign in to use this preference.'); return; }
  const readEpoch = ++_deliverableMotionReadEpoch;
  try {
    const response = await fetch('/api/prefs/deliverable_reduced_motion', {credentials:'same-origin',cache:'no-store'});
    if (!response.ok) throw new Error('Preference unavailable');
    const data = await response.json();
    if (_themeOwner !== owner || _themeAccountId !== account || _themeHydrationGeneration !== generation || readEpoch !== _deliverableMotionReadEpoch || _deliverableMotion?.saving) return;
    if (data.account_id !== account || typeof data.value !== 'boolean') throw new Error('Preference unavailable');
    _deliverableMotion = {owner,account,generation,value:data.value,saving:false}; _renderDeliverableMotion();
  } catch (_) {
    if (_themeOwner === owner && _themeAccountId === account && _themeHydrationGeneration === generation && readEpoch === _deliverableMotionReadEpoch) _renderDeliverableMotion('Preference unavailable; try again after signing in.');
  }
}
function _refreshDeliverableMotion(account) {
  if (!account || account !== _themeAccountId || !_themeOwner) return;
  const state = _deliverableMotion;
  if (state?.saving) { state.refreshAfterSave = true; return; }
  _deliverableMotion = null;
  _renderDeliverableMotion('Refreshing…');
  void _loadDeliverableMotion(_themeOwner, account, _themeHydrationGeneration);
}
function _bindDeliverableMotion() {
  const control = document.getElementById('deliverable-reduced-motion');
  if (!control || control.dataset.motionBound === '1') return;
  control.dataset.motionBound = '1';
  control.addEventListener('change', async () => {
    const state = _deliverableMotion;
    if (!state || state.saving || state.owner !== _themeOwner || state.account !== _themeAccountId || state.generation !== _themeHydrationGeneration) { _renderDeliverableMotion(); return; }
    const next = control.checked; ++_deliverableMotionReadEpoch; state.saving = true; _renderDeliverableMotion('Saving…');
    try {
      const response = await fetch('/api/prefs/deliverable_reduced_motion', {method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({value:next,expected_account_id:state.account})});
      if (!response.ok) throw new Error('Save failed');
      const data = await response.json();
      if (_deliverableMotion !== state || _themeOwner !== state.owner || _themeAccountId !== state.account || _themeHydrationGeneration !== state.generation) return;
      if (data.account_id !== state.account || data.value !== next) throw new Error('Save failed');
      state.value = next; state.saving = false; _renderDeliverableMotion('Saved for this account.');
    } catch (_) {
      if (_deliverableMotion === state && _themeOwner === state.owner && _themeAccountId === state.account && _themeHydrationGeneration === state.generation) { state.saving = false; _renderDeliverableMotion('Could not save; the previous preference remains active.'); }
    } finally {
      if (_deliverableMotion === state && !state.saving && state.refreshAfterSave) {
        state.refreshAfterSave = false; _refreshDeliverableMotion(state.account);
      }
    }
  });
}

/** Capture before any await. Null means the authenticated theme is not ready.
 * The returned frozen value does not follow later theme or account changes. */
export function captureDeliverableAppearance(options = {}) {
  const applied = _appliedDeliverableTheme;
  if (!_themeOwner || !_themeAccountId || _themeOwner !== _themeAccountId || !applied || applied.owner !== _themeOwner) return null;
  const explicitMotion = typeof options.outputReducedMotion === 'boolean';
  const preference = _deliverableMotion;
  if (!explicitMotion && (!preference || preference.owner !== _themeOwner || preference.account !== _themeAccountId || preference.generation !== _themeHydrationGeneration)) return null;
  const roles = readDeliverableThemeRoles(document);
  if (!roles) return null;
  const family = getComputedStyle(document.documentElement).getPropertyValue('--font-family').trim();
  return projectDeliverableAppearance(applied.snapshot, roles, { outputReducedMotion: explicitMotion ? options.outputReducedMotion : preference.value, fontFamily: family });
}

function normalizeStoredTheme(raw) {
  if (!_isPlainObject(raw)) return null;
  if (raw.accountId && raw.accountId !== _themeOwner) return null;
  const snapshot = normalizeThemeSnapshot(raw, { accountId: _themeOwner });
  if (!snapshot) return null;
  if (raw && raw.version !== THEME_SNAPSHOT_VERSION) {
    console.info('Saved theme is preserved. Explicit browser preference conversion: .clanker/tools/browser-storage.mjs (see browser-storage.md).');
  }
  return snapshot;
}

export function getSaved() {
  return _browserTheme() || normalizeStoredTheme(Storage.getJSON(_themeOwnerKey(), null));
}

export function save(name, colors, opts) {
  const source = { name, colors, ...(opts || {}), accountId: _themeOwner };
  const snapshot = normalizeThemeSnapshot(source, { name, accountId: _themeOwner, preserveExplicit: true });
  if (!snapshot) return null;
  _appliedDeliverableTheme = { owner: _themeOwner, snapshot };
  _themeSaveRevision++;
  if (_browserTheme()) {
    Storage.setJSON(_browserThemeKey(), snapshot);
  } else {
    Storage.setJSON(_themeOwnerKey(), snapshot);
    if (_themeAccountId) {
      Storage.setJSON(_pendingThemeKey(), snapshot);
      _renderThemeScope();
      _syncToServer(snapshot);
    }
  }
  return snapshot;
}

function _syncToServer(snapshot, { initialize = false } = {}) {
  const accountId = _themeAccountId;
  const generation = _themeHydrationGeneration;
  const revision = _themeSaveRevision;
  const current = () => accountId === _themeAccountId && generation === _themeHydrationGeneration;
  if (!accountId) return;
  const serialized = JSON.stringify(snapshot);
  _themeSaveQueue = _themeSaveQueue.then(async () => {
    if (!current() || (revision !== _themeSaveRevision && (initialize || JSON.stringify(Storage.getJSON(_pendingThemeKey(accountId), null)) !== serialized))) return;
    const response = await fetch('/api/prefs/theme', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ value:snapshot, expected_account_id:accountId, ...(initialize ? {initialize:true} : {}) }),
      signal:AbortSignal.timeout(10000),
    });
    if (!response.ok || !current()) return;
    const result = await response.json();
    if (!current() || result.account_id !== accountId) return;
    if (JSON.stringify(Storage.getJSON(_pendingThemeKey(accountId), null)) === serialized) {
      Storage.remove(_pendingThemeKey(accountId));
      _renderThemeScope();
    }
    if (initialize && !Storage.getJSON(_pendingThemeKey(accountId), null)) {
      const accepted = normalizeStoredTheme(result.value);
      if (accepted) {
        Storage.setJSON(_themeOwnerKey(accountId), accepted);
        if (!_browserTheme()) _applySnapshot(accepted);
      }
    }
    if (accountId !== achievementOwner()) return;
    const themeDigest = await activityDigest(snapshot);
    if (current()) await recordPresentation('theme.preference.saved', { confirmed:true, themeDigest }, { accountId, kind:'R' });
  }).catch(error => console.warn('Theme sync failed:', error));
}

export function applyThemeIdentity(name) {
  const clankerPalette = CLANKER_IDENTITIES.includes(name);
  setBackgroundPaletteFull(clankerPalette);
  // toggle writes nothing when the class is already in the wanted state
  for (const identity of CLANKER_IDENTITIES) document.body.classList.toggle('theme-' + identity, identity === name);
  if (clankerPalette) {
    document.documentElement.style.setProperty('color-scheme', name === 'clanker-light' ? 'light' : 'dark');
  } else {
    document.documentElement.style.removeProperty('color-scheme');
  }
}

function _getThemeOptions(name, source = {}) {
  const snapshot = normalizeThemeSnapshot({ name, colors: source.colors || THEMES[name], ...source }, { name });
  if (!snapshot) return {
    font: DEFAULT_FONT, density: DEFAULT_DENSITY, layout: { edgeHardness: DEFAULT_EDGE_HARDNESS }, bgPattern: 'none',
    bgEffectColor: '', bgEffectIntensity: 1, bgEffectSize: 1,
    bgEffectControls: {}, frosted: false,
  };
  return {
    font: snapshot.typography.font,
    density: snapshot.typography.density,
    layout: { ...snapshot.layout },
    bgPattern: snapshot.background.pattern,
    bgEffectColor: snapshot.background.effectColor,
    bgEffectIntensity: snapshot.background.effectIntensity,
    bgEffectSize: snapshot.background.effectSize,
    bgEffectControls: copyBackgroundEffectControlValues(snapshot.background.controls),
    appearanceByEffect: snapshot.background.appearanceByEffect,
    frosted: snapshot.background.frosted,
  };
}

function _syncBackgroundEffectPercentValues() {
  const sliders = [
    ['theme-bg-intensity', 'Intensity'],
    ['theme-bg-size', 'Size'],
  ];
  for (const [id, sourceLabel] of sliders) {
    const slider = document.getElementById(id);
    const label = slider?.closest('.theme-fd-group')?.querySelector('label.theme-fd-label');
    if (!slider || !label) continue;

    let name = label.querySelector('[data-theme-value-name]');
    let output = label.querySelector('output');
    if (!name) {
      name = document.createElement('span');
      name.dataset.themeValueName = '';
      name.textContent = sourceLabel;
      if (!output) output = document.createElement('output');
      label.replaceChildren(name, output);
    } else if (!output) {
      output = document.createElement('output');
      label.append(output);
    }

    label.classList.add('theme-effect-control-label');
    label.htmlFor = slider.id;
    output.setAttribute('for', slider.id);
    output.setAttribute('aria-hidden', 'true');
    const numericValue = Number(slider.value);
    const percent = `${Number.isFinite(numericValue) ? numericValue : 0}%`;
    output.textContent = percent;
    slider.setAttribute('aria-valuetext', percent);
  }
}

function _syncThemeControls(name, colors, opts) {
  const values = {
    'theme-font-select': opts.font,
    'theme-density-select': opts.density,
    'theme-edge-hardness': String(opts.layout.edgeHardness),
    'theme-bg-pattern-select': opts.bgPattern,
    'theme-bg-effect-color': opts.bgEffectColor || colors.fg || '#9cdef2',
    'theme-bg-intensity': String(Math.round(opts.bgEffectIntensity * 100)),
    'theme-bg-size': String(Math.round(opts.bgEffectSize * 100)),
  };
  // The page ships the picker with "Solid" only; the registry fills it before a value is set.
  const picker = document.getElementById('theme-bg-pattern-select');
  if (picker && picker.options.length !== BACKGROUND_PICKER.length) _populateBackgroundPicker(picker);
  for (const [id, value] of Object.entries(values)) {
    const el = document.getElementById(id);
    if (el) el.value = value;
  }
  _syncBackgroundEffectPercentValues();
  _setEdgeHardnessMode(opts.layout.useDefaultHardness);
  const font = document.getElementById('theme-font-select');
  if (font) {
    font.disabled = false;
    font.title = '';
  }
  const frosted = document.getElementById('theme-frosted-toggle');
  if (frosted) frosted.checked = opts.frosted;
  if (document.getElementById('clr-bg')) syncPickers(colors);
  document.querySelectorAll('.theme-swatch').forEach(sw => {
    sw.classList.toggle('active', sw.dataset.theme === name);
  });
}

export function applyTheme(name, providedColors = null, config = {}) {
  const builtIn = Object.prototype.hasOwnProperty.call(THEMES, name);
  const custom = builtIn ? null : _loadCustomThemes();
  const colors = builtIn ? (providedColors || THEMES[name]) : (providedColors || custom[name]);
  if (!colors) return null;
  const optionSource = config.storedOptions || (builtIn ? {} : (custom[name] || colors));
  const snapshot = normalizeThemeSnapshot({ name, colors, ...optionSource }, { name, accountId: _themeOwner });
  if (!snapshot) return null;
  const normalizedColors = snapshot.colors;
  const opts = {
    ...snapshot.background,
    bgPattern: snapshot.background.pattern,
    bgEffectColor: snapshot.background.effectColor,
    bgEffectIntensity: snapshot.background.effectIntensity,
    bgEffectSize: snapshot.background.effectSize,
    bgEffectControls: snapshot.background.controls,
    font: snapshot.typography.font,
    density: snapshot.typography.density,
    layout: { ...snapshot.layout },
  };
  _appliedDeliverableTheme = { owner: _themeOwner, snapshot };
  applyThemeIdentity(name);
  applyColors(normalizedColors);
  applyFontDensity(opts.font, opts.density);
  applyEdgeHardness(opts.layout.edgeHardness);
  applyBgEffectColor(opts.bgEffectColor);
  applyBgEffectIntensity(opts.bgEffectIntensity);
  applyBgEffectSize(opts.bgEffectSize);
  applyBackgroundEffectControls(opts.bgEffectControls);
  applyFrostedGlass(opts.frosted);
  applyBgPattern(opts.bgPattern);
  if (THEME_EMOJI_CANVAS_IDS[opts.bgPattern]) reselectThemeEmojiAssets(opts.bgPattern);
  _syncThemeControls(name, normalizedColors, opts);
  if (config.persist !== false) save(name, normalizedColors, opts);
  return { colors: normalizedColors, opts, snapshot };
}

async function _loadFromServer(account) {
  try {
    const res = await fetch('/api/prefs/theme', { credentials:'same-origin', cache:'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    return data.account_id === account ? data : null;
  } catch { return null; }
}

function _applySnapshot(snapshot, persist = false) {
  const normalized = normalizeThemeSnapshot(snapshot, { accountId: _themeOwner });
  if (!normalized) return null;
  return applyTheme(normalized.name, normalized.colors, {
    persist,
    storedOptions: normalized,
  });
}

async function _hydrateForAccount(detail = {}) {
  const username = String(detail.username || '').trim();
  const accountId = String(detail.accountId || detail.account_id || '').trim();
  const owner = accountId || username;
  const generation = ++_themeHydrationGeneration;
  setThemeEmojiAuthority(generation);
  const previousOwner = _themeOwner;
  _themeOwner = owner || null;
  _themeAccountId = accountId || null;
  _loginThemePreference = null;
  _renderThemeScope();
  _deliverableMotion = null;
  _bindDeliverableMotion(); _renderDeliverableMotion('Loading account preference…');
  void _loadDeliverableMotion(owner, accountId, generation);
  invalidateThemeEmojiCatalogue();

  const local = getSaved();
  if (local || !owner) {
    _applySnapshot(local || { name: DEFAULT_THEME });
    initThemeUI();
  } else if (previousOwner && previousOwner !== owner) {
    _applySnapshot({ name: DEFAULT_THEME, bgPattern: 'none' });
  }
  if (!accountId) return;
  const current = () => generation === _themeHydrationGeneration && _themeOwner === owner;
  const customThemes = fetch('/api/prefs/custom-themes', { credentials: 'same-origin' })
    .then(response => response.ok ? response.json() : null).catch(() => null);
  const beforeRead = _themeSaveRevision;
  const hydration = (async () => {
    const remote = await _loadFromServer(accountId);
    if (!current()) return;
    _loginThemePreference = remote?.can_publish_login === true ? {enabled:remote.login_enabled === true} : null;
    _renderThemeScope();
    if (beforeRead === _themeSaveRevision) {
      const value = remote?.value;
      const saved = typeof value === 'string' && Object.hasOwn(THEMES, value) ? {name:value} : value;
      const supported = [2, THEME_SNAPSHOT_VERSION].includes(saved?.version)
        || (saved?.version == null && typeof saved?.name === 'string');
      const snapshot = supported ? normalizeStoredTheme(saved) : null;
      const pending = normalizeStoredTheme(Storage.getJSON(_pendingThemeKey(), null));
      if (pending) {
        _syncToServer(pending);
      } else if (snapshot) {
        Storage.setJSON(_themeOwnerKey(owner), snapshot);
        if (!_browserTheme() && JSON.stringify(local) !== JSON.stringify(snapshot)) _applySnapshot(snapshot);
        void activityDigest(snapshot).then(themeDigest => {
          if (current()) return recordPresentation('theme.settings.loaded', { rehydrated:true, themeDigest }, { accountId });
        }).catch(() => {});
      } else if (remote && saved == null) {
        const cachedDefault = normalizeStoredTheme(Storage.getJSON(_themeOwnerKey(), null));
        if (cachedDefault) _syncToServer(cachedDefault, {initialize:true});
        else if (!local) _applySnapshot({ name: DEFAULT_THEME });
      } else if (!local) {
        _applySnapshot({ name: DEFAULT_THEME });
      }
      if (!local) initThemeUI();
    }
    const catalogue = await customThemes;
    if (!current()) return;
    if (catalogue?.account_id === accountId && _isPlainObject(catalogue.value)) {
      Storage.setJSON(_customThemeStorageKey(owner), catalogue.value);
      initThemeUI();
    }
    document.dispatchEvent(new CustomEvent('openclank:theme-account-hydrated', {
      detail: { username, accountId: owner, generation },
    }));
  })();
  _themeHydrationPromise = hydration;
  await hydration;
  if (_themeHydrationPromise === hydration) _themeHydrationPromise = null;
}

// init.js emits both legacy and context events during boot. They describe one
// owner transition, so share the in-flight request and avoid duplicate local
// resets/network reads. A changed owner still starts a fresh generation.
function _requestAccountHydration(detail = {}) {
  const username = String(detail.username || '').trim();
  const owner = String(detail.accountId || detail.account_id || username).trim();
  const key = `${owner}\u0000${username}`;
  if (_themeHydrationRequest?.key === key) return _themeHydrationRequest.promise;
  const promise = _hydrateForAccount(detail);
  _themeHydrationRequest = { key, promise };
  promise.then(() => {
    if (_themeHydrationRequest?.promise === promise) _themeHydrationRequest = null;
  }, () => {
    if (_themeHydrationRequest?.promise === promise) _themeHydrationRequest = null;
  });
  return promise;
}

// The theme controls have one DOM owner.  During the Settings rollout the
// existing popup shell remains in the document for legacy callers, but its
// live control tree is reparented into Settings → Appearance.  This keeps
// every color input/listener/ID unique while old launchers still work.
function _mountThemeSettingsSurface() {
  const popup = document.getElementById('theme-popup');
  const host = document.getElementById('settings-theme-controls');
  const modal = document.getElementById('theme-modal');
  if (!popup || !host || !modal) return false;
  if (popup.parentElement !== host) host.appendChild(popup);
  modal.classList.add('settings-theme-bridge');
  modal.classList.add('hidden');
  if (modal.dataset.settingsThemeObserver !== '1') {
    modal.dataset.settingsThemeObserver = '1';
    new MutationObserver(() => {
      if (modal.classList.contains('hidden')) return;
      modal.classList.add('hidden');
      if (window.settingsModule?.open) window.settingsModule.open('appearance');
    }).observe(modal, { attributes: true, attributeFilter: ['class'] });
  }
  return true;
}

function _renderThemeScope(message = '') {
  const override = document.getElementById('theme-browser-override');
  const login = document.getElementById('theme-login-enabled');
  const browser = Boolean(_browserTheme());
  if (override) {
    override.disabled = !_themeAccountId;
    override.checked = browser;
  }
  const loginOption = document.getElementById('theme-login-option');
  if (loginOption) loginOption.hidden = !_loginThemePreference;
  if (login) {
    login.disabled = !_loginThemePreference || _loginThemePreference.saving === true;
    login.checked = _loginThemePreference?.enabled === true;
  }
  const status = document.getElementById('theme-scope-status');
  if (status) {
    if (message) status.textContent = message;
    else if (!_themeAccountId) status.textContent = 'Sign in to sync your theme.';
    else if (browser) status.textContent = 'Theme changes apply to this browser.';
    else if (Storage.getJSON(_pendingThemeKey(), null)) status.textContent = 'Saved in this browser. Account sync pending.';
    else status.textContent = 'Theme changes update the account default.';
  }
}

function _bindThemeScope() {
  const override = document.getElementById('theme-browser-override');
  if (override && !override.dataset.bound) {
    override.dataset.bound = 'true';
    override.addEventListener('change', () => {
      if (!_themeAccountId) return _renderThemeScope();
      if (override.checked) {
        const snapshot = normalizeStoredTheme(Storage.getJSON(_browserThemeKey(), null))
          || getSaved() || _appliedDeliverableTheme?.snapshot || normalizeThemeSnapshot();
        if (!Storage.getJSON(_customThemeStorageKey(_themeOwner, true), null)) {
          Storage.setJSON(_customThemeStorageKey(_themeOwner, true), _loadCustomThemes());
        }
        Storage.setJSON(_browserThemeKey(), snapshot);
      }
      Storage.setJSON(_browserThemeEnabledKey(), override.checked);
      _applySnapshot(getSaved() || {name: DEFAULT_THEME});
      _renderThemeScope();
      initThemeUI();
    });
  }
  const login = document.getElementById('theme-login-enabled');
  if (login && !login.dataset.bound) {
    login.dataset.bound = 'true';
    login.addEventListener('change', async () => {
      const preference = _loginThemePreference;
      const account = _themeAccountId;
      if (!preference || preference.saving || !account) return _renderThemeScope();
      const enabled = login.checked;
      preference.saving = true;
      _renderThemeScope('Saving sign-in appearance…');
      try {
        const response = await fetch('/api/prefs/publish_login_theme', {
          method:'PUT', credentials:'same-origin', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({value:enabled, expected_account_id:account}),
        });
        const data = await response.json();
        if (!response.ok || data.account_id !== account || data.value !== enabled) throw new Error('Save failed');
        if (_loginThemePreference !== preference) return;
        preference.enabled = enabled;
        preference.saving = false;
        _renderThemeScope('Sign-in appearance saved.');
      } catch {
        if (_loginThemePreference !== preference) return;
        preference.saving = false;
        _renderThemeScope('Could not save the sign-in appearance.');
      }
    });
  }
  _renderThemeScope();
}


function syncPickers(colors) {
  document.getElementById('clr-bg').value = colors.bg;
  document.getElementById('clr-fg').value = colors.fg;
  document.getElementById('clr-panel').value = colors.panel;
  document.getElementById('clr-border').value = colors.border;
  document.getElementById('clr-red').value = colors.red;
  syncAdvancedPickers(colors);
}


function syncAdvancedPickers(colors) {
  const adv = colors.advanced || {};
  const defaults = computeAdvancedDefaults(colors);
  for (const { key } of ADV_KEYS) {
    const el = document.getElementById('adv-' + key);
    if (el) el.value = adv[key] || defaults[key];
  }
}

export function initThemeUI() {
  _mountThemeSettingsSurface();
  _bindThemeScope();
  // Attach the in-house color picker to every color input in the theme panel.
  // Safe to call repeatedly — the picker marks inputs it's already wrapped.
  try { initColorPickers(document); } catch (e) { console.warn('Color picker init failed', e); }

  // Populate the advanced color inputs with their computed defaults right now.
  // BUG FIX: without this, untouched inputs sat at the browser-default `#000000`
  // until the user clicked a swatch; the first edit of ANY advanced input then
  // tripped readAdvanced() into storing every other `#000000` as an override —
  // e.g. editing Chat Bubble Border turned Sidebar Bg pure black.
  try {
    const saved = getSaved();
    if (saved && saved.colors) {
      syncAdvancedPickers(saved.colors);
    }
  } catch (e) { console.warn('syncAdvancedPickers on init failed', e); }
  // Wire up theme tabs (Themes / Customize)
  const themeTabs = document.getElementById('theme-tabs');
  if (themeTabs && themeTabs.dataset.themeTabsBound !== '1') {
    themeTabs.dataset.themeTabsBound = '1';
    themeTabs.addEventListener('click', (e) => {
      const tab = e.target.closest('.admin-tab');
      if (!tab) return;
      const targetId = tab.dataset.tab;
      themeTabs.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.theme-tab-panel').forEach(p => p.style.display = 'none');
      const panel = document.getElementById(targetId);
      if (panel) panel.style.display = '';
      // Show the opacity slider only on the Customize tab.
      const opWrap = document.getElementById('theme-opacity-wrap');
      if (opWrap) opWrap.classList.toggle('hidden', targetId !== 'theme-tab-customize');
      // Restore full opacity / blur on every other tab. The slider's effect
      // is meant to be Customize-only — peeking at the page while tweaking
      // colors — so swapping back to Themes (or Schedule) should look
      // exactly like the rest of the app's modals again.
      const popup = document.getElementById('theme-popup');
      if (popup) {
        if (targetId === 'theme-tab-customize') {
          // Reapply the Peek toggle's current state.
          if (opWrap && opWrap._apply) opWrap._apply();
        } else {
          popup.style.removeProperty('opacity');
          popup.style.removeProperty('background');
          popup.style.removeProperty('backdrop-filter');
          popup.style.removeProperty('-webkit-backdrop-filter');
          popup.querySelectorAll('.admin-card').forEach(c => {
            c.style.removeProperty('background');
            c.style.removeProperty('backdrop-filter');
            c.style.removeProperty('-webkit-backdrop-filter');
          });
        }
      }
    });
  }


  // Wire the "Peek" opacity toggle — fades the theme modal so the user can
  // see the page behind it while tweaking colors on the Customize tab.
  // On/off only (no slider); starts off, lives in the title bar, and is
  // cleared when the user swaps to Themes / Schedule.
  (function _wireOpacityToggle() {
    const toggle = document.getElementById('theme-opacity-wrap');
    const popup = document.getElementById('theme-popup');
    if (!toggle || !popup || toggle.dataset.bound === '1') return;
    toggle.dataset.bound = '1';
    const PEEK = 55; // % opacity when peeking
    const apply = (on) => {
      const cards = popup.querySelectorAll('.admin-card');
      if (on) {
        // Fade the modal + each inner card via color-mix — never element
        // opacity, so text, controls and swatches stay sharp.
        const bgMix    = `color-mix(in srgb, var(--bg)    ${PEEK}%, transparent)`;
        const panelMix = `color-mix(in srgb, var(--panel) ${PEEK}%, transparent)`;
        popup.style.setProperty('background', bgMix, 'important');
        popup.style.setProperty('backdrop-filter', 'none', 'important');
        popup.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
        popup.style.removeProperty('opacity');
        cards.forEach(c => {
          c.style.setProperty('background', panelMix, 'important');
          c.style.setProperty('backdrop-filter', 'none', 'important');
          c.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
        });
      } else {
        popup.style.removeProperty('opacity');
        popup.style.removeProperty('background');
        popup.style.removeProperty('backdrop-filter');
        popup.style.removeProperty('-webkit-backdrop-filter');
        cards.forEach(c => {
          c.style.removeProperty('background');
          c.style.removeProperty('backdrop-filter');
          c.style.removeProperty('-webkit-backdrop-filter');
        });
      }
    };
    // Expose so the tab-switch handler can reapply when returning to Customize.
    toggle._apply = () => apply(toggle.classList.contains('active'));
    toggle.addEventListener('click', () => {
      const on = !toggle.classList.contains('active');
      toggle.classList.toggle('active', on);
      toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
      apply(on);
    });
  })();

  const grid = document.getElementById('themeGrid');
  if (!grid) return;

  const saved = _appliedDeliverableTheme?.owner === _themeOwner ? _appliedDeliverableTheme.snapshot : getSaved();
  const activeName = saved ? saved.name : DEFAULT_THEME;
  const customThemes = _loadCustomThemes();

  // Render preset swatches
  grid.innerHTML = Object.entries(THEMES).map(([name, c]) => `
    <div class="theme-swatch${name === activeName ? ' active' : ''}" data-theme="${name}">
      <div class="theme-swatch-colors">
        <span style="background:${c.bg}"></span>
        <span style="background:${c.panel}"></span>
        <span style="background:${c.fg}"></span>
        <span style="background:${c.red}"></span>
      </div>
      <span data-i18n-key="theme.preset.${name}">${THEME_LABELS[name]}</span>
    </div>
  `).join('');

  // Render custom theme swatches into separate card
  const userGrid = document.getElementById('themeUserGrid');
  const userCard = document.getElementById('themeUserCard');
  const customEntries = Object.entries(customThemes);
  if (customEntries.length > 0 && userGrid && userCard) {
    userCard.style.display = '';
    userGrid.innerHTML = customEntries.map(([name, c]) => `
      <div class="theme-swatch${name === activeName ? ' active' : ''}" data-theme="${name}" data-custom="1">
        <div class="theme-swatch-colors">
          <span style="background:${c.bg}"></span>
          <span style="background:${c.panel}"></span>
          <span style="background:${c.fg}"></span>
          <span style="background:${c.red}"></span>
        </div>
        <span class="theme-swatch-name" data-i18n-skip>${name}</span>
        <button type="button" class="theme-delete-btn" data-delete="${name}" title="Delete theme"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
    `).join('');
  } else if (userCard) {
    userCard.style.display = 'none';
  }

  // Helper: save with current font/density/bgPattern from UI selects
  function _getOpts() {
    const opts = {};
    const fs = document.getElementById('theme-font-select');
    const ds = document.getElementById('theme-density-select');
    const eh = document.getElementById('theme-edge-hardness');
    const ps = document.getElementById('theme-bg-pattern-select');
    const ec = document.getElementById('theme-bg-effect-color');
    const es = document.getElementById('theme-bg-intensity');
    const sz = document.getElementById('theme-bg-size');
    if (fs) opts.font = fs.value;
    if (ds) opts.density = ds.value;
    if (eh) opts.layout = { edgeHardness: _normalizeEdgeHardness(eh.value), useDefaultHardness: eh.disabled };
    if (ps) opts.bgPattern = ps.value;
    if (ec) opts.bgEffectColor = ec.value;
    if (es) opts.bgEffectIntensity = parseFloat(es.value) / 100;
    if (sz) opts.bgEffectSize = parseFloat(sz.value) / 100;
    opts.bgEffectControls = copyBackgroundEffectControlValues();
    opts.appearanceByEffect = getSaved()?.background.appearanceByEffect;
    const fr = document.getElementById('theme-frosted-toggle');
    if (fr) opts.frosted = !!fr.checked;
    return opts;
  }
  function _saveFull(name, colors) {
    const opts = _getOpts();
    save(name, colors, opts);
    // Keep the named custom-library entry identical to the active snapshot so
    // switching away and back loses nothing (T03).
    const ct = _loadCustomThemes();
    if (name && ct[name]) _writeCustomThemeEntry(name, colors, opts);
  }

  // Click handlers for all swatches (preset + custom) across both grids
  const allGrids = [grid, userGrid].filter(Boolean);
  allGrids.forEach(g => {
    g.querySelectorAll('.theme-swatch').forEach(sw => {
      sw.addEventListener('click', (e) => {
        if (e.target.closest('.theme-delete-btn')) return;
        const name = sw.dataset.theme;
        const colors = sw.dataset.custom ? customThemes[name] : THEMES[name];
        if (!colors) return;
        applyTheme(name, colors);
      });
    });
    g.querySelectorAll('.theme-delete-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const name = btn.dataset.delete;
        if (uiModule && uiModule.styledConfirm) {
          if (!await uiModule.styledConfirm(`Delete theme "${name}"?`, { confirmText: 'Delete', danger: true })) return;
        }
        deleteCustomTheme(name);
      });
    });
  });

  // Init color pickers from current theme and apply syntax colors
  const currentColors = THEMES[activeName] || customThemes[activeName] || (saved ? saved.colors : THEMES[DEFAULT_THEME]);

  // Reference colors for per-picker reset (the theme you started from)
  const refName = saved ? saved.name : DEFAULT_THEME;
  const refColors = THEMES[refName] || customThemes[refName] || currentColors;
  const refDefaults = computeAdvancedDefaults(refColors);

  // Sync reset button visibility based on whether color differs from reference
  function syncResetButtons() {
    document.querySelectorAll('.color-reset-btn[data-reset]').forEach(btn => {
      const key = btn.dataset.reset;
      const picker = document.getElementById(pickerIds[key]);
      if (picker && refColors[key]) {
        btn.classList.toggle('changed', picker.value.toLowerCase() !== refColors[key].toLowerCase());
      }
    });
    document.querySelectorAll('.color-reset-btn[data-reset-adv]').forEach(btn => {
      const key = btn.dataset.resetAdv;
      const picker = document.getElementById('adv-' + key);
      const ref = refDefaults[key] || '';
      if (picker && ref) {
        btn.classList.toggle('changed', picker.value.toLowerCase() !== ref.toLowerCase());
      }
    });
  }

  // Color picker live updates.
  // NOTE: do NOT clone the input. attachColorPicker installed a value-getter
  // override + a mousedown handler on this exact element; cloning would orphan
  // both. Use a one-time bind flag instead.
  const pickerIds = { bg: 'clr-bg', fg: 'clr-fg', panel: 'clr-panel', border: 'clr-border', red: 'clr-red' };
  Object.entries(pickerIds).forEach(([key, id]) => {
    const el = document.getElementById(id);
    if (!el || el.dataset.themeBound === '1') return;
    el.dataset.themeBound = '1';
    el.addEventListener('input', () => {
      // Capture the OLD basic palette before we read the new picker values.
      // Used below to decide which advanced pickers carry a real user-set
      // override (value differs from the OLD computed default) vs. ones
      // that are just stale-default and should auto-refresh.
      const _oldColors = {};
      Object.entries(pickerIds).forEach(([k, pid]) => {
        // Picker value HAS already changed (input fired) for the one the
        // user touched. For that one, reading the current value gives the
        // NEW color, which is fine — _oldDefaults uses the rest. We use
        // computeAdvancedDefaults({...new}) once for the new defaults, and
        // the CSS variables for the OLD defaults.
      });
      const _rs = getComputedStyle(document.documentElement);
      _oldColors.bg     = (_rs.getPropertyValue('--bg')    || '').trim();
      _oldColors.fg     = (_rs.getPropertyValue('--fg')    || '').trim();
      _oldColors.panel  = (_rs.getPropertyValue('--panel') || '').trim();
      _oldColors.border = (_rs.getPropertyValue('--border')|| '').trim();
      _oldColors.red    = (_rs.getPropertyValue('--red')   || '').trim();
      const _oldDefaults = computeAdvancedDefaults(_oldColors);

      const colors = {};
      Object.entries(pickerIds).forEach(([k, pid]) => {
        colors[k] = document.getElementById(pid).value;
      });

      // Build the advanced override map: only pickers whose value differs
      // from the OLD default count as user-set. Untouched pickers (still
      // matching the old default) get auto-updated to the NEW default so
      // they keep tracking the basic palette (e.g. Send Btn follows Accent).
      const _newDefaults = computeAdvancedDefaults(colors);
      const _adv = {};
      let _hasAdv = false;
      // Normalize color strings to lowercase 6-char hex so getComputedStyle
      // values (which keep whatever was set — could be #abc, #ABCDEF, or
      // rgb()) compare correctly against color-input pickers (always
      // #rrggbb lowercase). Without this, every advanced picker reads as
      // "user-set" and we'd revert to the v161 bug.
      const _norm = (raw) => {
        let h = String(raw || '').trim().toLowerCase();
        if (!h) return '';
        // rgb(r,g,b) or rgba(r,g,b,a)
        const rgb = h.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
        if (rgb) {
          const hx = n => Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, '0');
          return '#' + hx(rgb[1]) + hx(rgb[2]) + hx(rgb[3]);
        }
        if (h[0] !== '#') h = '#' + h;
        // Expand #rgb → #rrggbb
        if (/^#[0-9a-f]{3}$/.test(h)) {
          return '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
        }
        return h;
      };
      for (const { key } of ADV_KEYS) {
        const pEl = document.getElementById('adv-' + key);
        if (!pEl) continue;
        if (_norm(pEl.value) !== _norm(_oldDefaults[key])) {
          _adv[key] = pEl.value;
          _hasAdv = true;
        } else {
          // Untouched — slide to the new default so it tracks the new palette.
          pEl.value = _newDefaults[key];
        }
      }
      if (_hasAdv) colors.advanced = _adv;
      applyColors(colors);
      // Commit the complete state transaction before any UI reinit so a
      // re-render can never reapply the previous stored snapshot (T02).
      // _saveFull also writes the named custom-library entry (T03).
      const _activeSaved = getSaved();
      const _activeName = _activeSaved && _activeSaved.name;
      const _customMap = _loadCustomThemes();
      if (_activeName && _customMap && _customMap[_activeName]) {
        _saveFull(_activeName, colors);
      } else {
        _saveFull('custom', colors);
      }
      _flashAutosaved();
      grid.querySelectorAll('.theme-swatch').forEach(s => s.classList.remove('active'));
      syncResetButtons();
    });
  });

  // Save custom theme — inline input
  const saveNameInputOld = document.getElementById('theme-save-name');
  const saveGoBtnOld = document.getElementById('theme-save-go');
  const saveError = document.getElementById('theme-save-error');
  if (saveGoBtnOld && saveNameInputOld) {
    const newGoBtn = saveGoBtnOld.cloneNode(true);
    saveGoBtnOld.parentNode.replaceChild(newGoBtn, saveGoBtnOld);
    const newNameInput = saveNameInputOld.cloneNode(true);
    saveNameInputOld.parentNode.replaceChild(newNameInput, saveNameInputOld);
    const doSave = () => {
      saveError.style.display = 'none';
      const name = newNameInput.value.trim();
      if (!name) { saveError.textContent = 'Enter a name.'; saveError.style.display = 'block'; return; }
      const slug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
      if (!slug) { saveError.textContent = 'Invalid name.'; saveError.style.display = 'block'; return; }
      if (THEMES[slug]) { saveError.textContent = 'Cannot overwrite a built-in theme.'; saveError.style.display = 'block'; return; }
      const colors = {};
      const pickerIds2 = { bg: 'clr-bg', fg: 'clr-fg', panel: 'clr-panel', border: 'clr-border', red: 'clr-red' };
      Object.entries(pickerIds2).forEach(([k, pid]) => { colors[k] = document.getElementById(pid).value; });
      const adv = {};
      const defaults = computeAdvancedDefaults(colors);
      let hasAdv = false;
      for (const { key } of ADV_KEYS) {
        const el = document.getElementById('adv-' + key);
        if (el && el.value !== defaults[key]) { adv[key] = el.value; hasAdv = true; }
      }
      if (hasAdv) colors.advanced = adv;
      const opts = _getOpts();
      const result = saveCustomTheme(slug, colors, opts);
      if (result === 'limit') { saveError.textContent = 'Max ' + MAX_CUSTOM_THEMES + ' custom themes. Delete one first.'; saveError.style.display = 'block'; return; }
      if (result !== 'ok') { saveError.textContent = 'Invalid theme: ' + result; saveError.style.display = 'block'; return; }
      save(slug, colors, opts);
      newNameInput.value = '';
      _flashAutosaved('Theme saved');
      uiModule.showToast?.('Theme saved');
      const prevHtml = newGoBtn.innerHTML;
      newGoBtn.disabled = true;
      newGoBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg><span>Saved</span>';
      setTimeout(() => {
        newGoBtn.disabled = false;
        newGoBtn.innerHTML = prevHtml;
      }, 1200);
    };
    newGoBtn.addEventListener('click', doSave);
    newNameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSave(); });
  }

  // Reset button
  const resetBtn = document.getElementById('theme-reset-btn');
  if (resetBtn) {
    const newReset = resetBtn.cloneNode(true);
    resetBtn.parentNode.replaceChild(newReset, resetBtn);
    newReset.addEventListener('click', () => {
      const colors = THEMES[DEFAULT_THEME];
      // Persist through the same owner-bound save path so server hydration
      // cannot restore the old theme (T05).
      applyTheme(DEFAULT_THEME, colors, { persist: true });
    });
  }

  // Advanced section toggle
  const advToggle = document.getElementById('theme-adv-toggle');
  const advSection = document.getElementById('themeAdvanced');
  if (advToggle && advSection) {
    const newToggle = advToggle.cloneNode(true);
    advToggle.parentNode.replaceChild(newToggle, advToggle);
    newToggle.addEventListener('click', () => {
      advSection.classList.toggle('hidden');
      newToggle.classList.toggle('open');
      // Rows not bound yet (advanced color inputs) get the hover-highlight too.
      initThemeZoneHighlight();
    });
  }
  // Wire hover-highlights on color rows so the user sees which UI zone
  // each input edits.
  initThemeZoneHighlight();

  // Advanced color picker live updates
  function readCurrentColors() {
    const pickerIds2 = { bg: 'clr-bg', fg: 'clr-fg', panel: 'clr-panel', border: 'clr-border', red: 'clr-red' };
    const c = {};
    Object.entries(pickerIds2).forEach(([k, pid]) => { c[k] = document.getElementById(pid).value; });
    return c;
  }

  function readAdvanced() {
    const adv = {};
    const base = readCurrentColors();
    const defaults = computeAdvancedDefaults(base);
    let hasOverrides = false;
    for (const { key } of ADV_KEYS) {
      const el = document.getElementById('adv-' + key);
      if (!el) continue;
      const v = (el.value || '').toLowerCase();
      // Skip empty or never-populated inputs so we don't accidentally store
      // them as overrides (and then write '#000000' to the CSS var).
      if (!v || !/^#[0-9a-f]{6}$/.test(v)) continue;
      if (v !== (defaults[key] || '').toLowerCase()) {
        adv[key] = el.value;
        hasOverrides = true;
      }
    }
    return hasOverrides ? adv : undefined;
  }

  for (const { key } of ADV_KEYS) {
    const el = document.getElementById('adv-' + key);
    if (!el || el.dataset.themeBound === '1') continue;
    el.dataset.themeBound = '1';
    el.addEventListener('input', () => {
      const base = readCurrentColors();
      base.advanced = readAdvanced();
      applyColors(base);
      // Commit before any UI reinit (T02); _saveFull writes the named
      // library entry with complete options (T03).
      const _activeSaved = getSaved();
      const _activeName = _activeSaved && _activeSaved.name;
      const _customMap = _loadCustomThemes();
      if (_activeName && _customMap && _customMap[_activeName]) {
        _saveFull(_activeName, base);
      } else {
        _saveFull('custom', base);
      }
      _flashAutosaved();
      grid.querySelectorAll('.theme-swatch').forEach(s => s.classList.remove('active'));
      syncResetButtons();
    });
  }

  // Clear advanced overrides button
  const advClearBtn = document.getElementById('theme-adv-clear');
  if (advClearBtn) {
    const newClear = advClearBtn.cloneNode(true);
    advClearBtn.parentNode.replaceChild(newClear, advClearBtn);
    newClear.addEventListener('click', () => {
      const base = readCurrentColors();
      delete base.advanced;
      applyColors(base);
      _saveFull('custom', base);
      syncAdvancedPickers(base);
      syncResetButtons();
    });
  }

  // Per-picker reset buttons (base colors)
  document.querySelectorAll('.color-reset-btn[data-reset]').forEach(btn => {
    const newBtn = btn.cloneNode(true);
    btn.parentNode.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', () => {
      const key = newBtn.dataset.reset;
      const picker = document.getElementById(pickerIds[key]);
      if (picker && refColors[key]) {
        picker.value = refColors[key];
        picker.dispatchEvent(new Event('input'));
      }
    });
  });

  // Effect color reset button
  document.querySelectorAll('.color-reset-btn[data-reset-effect]').forEach(btn => {
    const newBtn = btn.cloneNode(true);
    btn.parentNode.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', () => {
      const ec = document.getElementById('theme-bg-effect-color');
      if (ec) {
        const fg = currentColors.fg || '#9cdef2';
        ec.value = fg;
        applyBgEffectColor('');
        const s = getSaved(); if (s) _saveFull(s.name, s.colors);
      }
    });
  });

  // Per-picker reset buttons (advanced colors)
  document.querySelectorAll('.color-reset-btn[data-reset-adv]').forEach(btn => {
    const newBtn = btn.cloneNode(true);
    btn.parentNode.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', () => {
      const key = newBtn.dataset.resetAdv;
      const picker = document.getElementById('adv-' + key);
      if (picker) {
        picker.value = refDefaults[key] || computeAdvancedDefaults(refColors)[key];
        picker.dispatchEvent(new Event('input'));
      }
    });
  });

  // Initial sync of reset button visibility
  syncResetButtons();

  // Font, density, background pattern controls
  const _initialOptions = _getThemeOptions(activeName, saved || {});
  const _initFont = _initialOptions.font;
  const _initDensity = _initialOptions.density;
  const _initPattern = _initialOptions.bgPattern;
  const _initEffectColor = _initialOptions.bgEffectColor;
  const _initEffectIntensity = _initialOptions.bgEffectIntensity;
  const _initEffectSize = _initialOptions.bgEffectSize;
  const _initFrosted = _initialOptions.frosted;
  const fontSelect = document.getElementById('theme-font-select');
  const densitySelect = document.getElementById('theme-density-select');
  const patternSelect = document.getElementById('theme-bg-pattern-select');
  if (patternSelect) _populateBackgroundPicker(patternSelect);

  if (fontSelect) {
    const nf = fontSelect.cloneNode(true); fontSelect.parentNode.replaceChild(nf, fontSelect);
    nf.value = _initFont;
    nf.addEventListener('change', () => {
      applyFontDensity(nf.value, document.getElementById('theme-density-select').value);
      const s = getSaved();
      _saveFull(s?.name || DEFAULT_THEME, s?.colors || THEMES[DEFAULT_THEME]);
    });
    // Fetch custom fonts from local folder and populate dropdown
    const fontOwner = _themeOwner;
    fetch('/api/fonts/custom', { credentials: 'same-origin' })
      .then(r => r.json())
      .then(data => {
        if (document.getElementById('theme-font-select') !== nf || _themeOwner !== fontOwner) return;
        const selectedFont = getSaved()?.typography.font || nf.value || _initFont;
        _customFonts = data.fonts || {};
        const families = Object.keys(_customFonts);
        nf.querySelectorAll('option[data-custom-font]').forEach(o => o.remove());
        for (const fam of families) {
          const opt = document.createElement('option');
          opt.value = fam;
          opt.textContent = fam;
          opt.dataset.customFont = '1';
          nf.appendChild(opt);
        }
        // Restore the current choice after options are populated, then reapply
        // it so a late-loaded custom font is not left on fallback.
        // Density and backgrounds are untouched (T07).
        nf.value = selectedFont;
        if (_customFonts[selectedFont] && !FONT_MAP[selectedFont]) {
          const densityEl = document.getElementById('theme-density-select');
          applyFontDensity(selectedFont, densityEl ? densityEl.value : _initDensity);
        }
      })
      .catch(e => console.warn('Custom fonts fetch failed:', e));
  }
  if (densitySelect) {
    const nd = densitySelect.cloneNode(true); densitySelect.parentNode.replaceChild(nd, densitySelect);
    nd.value = _initDensity;
    nd.addEventListener('change', () => {
      applyFontDensity(document.getElementById('theme-font-select').value, nd.value);
      const s = getSaved(); if (s) _saveFull(s.name, s.colors);
    });
  }
  const edgeHardnessSlider = document.getElementById('theme-edge-hardness');
  if (edgeHardnessSlider) {
    const nh = edgeHardnessSlider.cloneNode(true); edgeHardnessSlider.parentNode.replaceChild(nh, edgeHardnessSlider);
    nh.value = String(_initialOptions.layout.edgeHardness);
    _setEdgeHardnessMode(_initialOptions.layout.useDefaultHardness);
    const toggle = document.getElementById('theme-edge-hardness-default');
    if (toggle) toggle.onchange = () => {
      _setEdgeHardnessMode(toggle.checked);
      applyEdgeHardness(nh.value);
      const s = getSaved();
      if (s) _saveFull(s.name, s.colors);
    };
    nh.addEventListener('input', () => {
      applyEdgeHardness(nh.value);
      _syncEdgeHardnessValue();
    });
    nh.addEventListener('change', () => {
      applyEdgeHardness(nh.value);
      _syncEdgeHardnessValue();
      const s = getSaved(); if (s) _saveFull(s.name, s.colors);
    });
  }
  const textSizeSelect = document.getElementById('theme-text-size-select');
  if (textSizeSelect) {
    const nts = textSizeSelect.cloneNode(true); textSizeSelect.parentNode.replaceChild(nts, textSizeSelect);
    let initScale = DEFAULT_UI_SCALE;
    try { initScale = localStorage.getItem(UI_SCALE_KEY) || DEFAULT_UI_SCALE; } catch (e) {}
    nts.value = initScale;
    applyUiScale(initScale);
    nts.addEventListener('change', () => {
      applyUiScale(nts.value);
      try { localStorage.setItem(UI_SCALE_KEY, nts.value); } catch (e) {}
    });
  }
  if (patternSelect) {
    const np = patternSelect.cloneNode(true); patternSelect.parentNode.replaceChild(np, patternSelect);
    np.value = _initPattern;
    np.addEventListener('change', () => {
      const saved = getSaved();
      const previous = _activeBgPattern();
      if ((previous === STARFIELD_PATTERN) !== (np.value === STARFIELD_PATTERN)) {
        const previousBucket = previous === STARFIELD_PATTERN ? 'starfield' : 'other';
        const nextBucket = np.value === STARFIELD_PATTERN ? 'starfield' : 'other';
        const { bgEffectColor, bgEffectIntensity, bgEffectSize } = _getOpts();
        const appearance = { ...saved?.background.appearanceByEffect, [previousBucket]: {
          effectColor: bgEffectColor, effectIntensity: bgEffectIntensity, effectSize: bgEffectSize,
        } };
        const name = saved?.name || DEFAULT_THEME;
        const next = appearance[nextBucket] || (nextBucket === 'starfield' ? STARFIELD_APPEARANCE : {
          effectColor: THEME_DEFAULT_EFFECT_COLOR[name] || '',
          effectIntensity: THEME_DEFAULT_INTENSITY[name] ?? 1,
          effectSize: THEME_DEFAULT_SIZE[name] ?? 1,
        });
        const picker = document.getElementById('theme-bg-effect-color');
        const intensity = document.getElementById('theme-bg-intensity');
        const size = document.getElementById('theme-bg-size');
        if (picker) picker.value = next.effectColor || saved?.colors.fg || '#9cdef2';
        if (intensity) intensity.value = String(Math.round(next.effectIntensity * 100));
        if (size) size.value = String(Math.round(next.effectSize * 100));
        _syncBackgroundEffectPercentValues();
        applyBgEffectColor(next.effectColor);
        applyBgEffectIntensity(next.effectIntensity);
        applyBgEffectSize(next.effectSize);
        applyBgPattern(np.value);
        const opts = { ..._getOpts(), appearanceByEffect: appearance };
        const colors = saved?.colors || THEMES[name];
        save(name, colors, opts);
        if (_loadCustomThemes()[name]) _writeCustomThemeEntry(name, colors, opts);
      } else {
        applyBgPattern(np.value);
        if (saved) _saveFull(saved.name, saved.colors);
      }
    });
  }

  const effectColorPicker = document.getElementById('theme-bg-effect-color');
  if (effectColorPicker && effectColorPicker.dataset.themeBound !== '1') {
    effectColorPicker.dataset.themeBound = '1';
    effectColorPicker.value = _initEffectColor || currentColors.fg || '#9cdef2';
    effectColorPicker.addEventListener('input', () => {
      applyBgEffectColor(effectColorPicker.value);
      const s = getSaved(); if (s) _saveFull(s.name, s.colors);
    });
  }

  const intensitySlider = document.getElementById('theme-bg-intensity');
  if (intensitySlider && intensitySlider.dataset.themeBound !== '1') {
    intensitySlider.dataset.themeBound = '1';
    intensitySlider.value = String(Math.round(_initEffectIntensity * 100));
    intensitySlider.addEventListener('input', () => {
      _syncBackgroundEffectPercentValues();
      applyBgEffectIntensity(parseFloat(intensitySlider.value) / 100);
      const s = getSaved(); if (s) _saveFull(s.name, s.colors);
    });
  }

  const sizeSlider = document.getElementById('theme-bg-size');
  if (sizeSlider && sizeSlider.dataset.themeBound !== '1') {
    sizeSlider.dataset.themeBound = '1';
    sizeSlider.value = String(Math.round(_initEffectSize * 100));
    sizeSlider.addEventListener('input', () => {
      _syncBackgroundEffectPercentValues();
      applyBgEffectSize(parseFloat(sizeSlider.value) / 100);
      const s = getSaved(); if (s) _saveFull(s.name, s.colors);
    });
  }
  _syncBackgroundEffectPercentValues();

  const frostedToggle = document.getElementById('theme-frosted-toggle');
  if (frostedToggle && frostedToggle.dataset.themeBound !== '1') {
    frostedToggle.dataset.themeBound = '1';
    frostedToggle.checked = _initFrosted;
    frostedToggle.addEventListener('change', () => {
      applyFrostedGlass(frostedToggle.checked);
      const s = getSaved(); if (s) _saveFull(s.name, s.colors);
    });
  }

  // --- Color Harmony Generator (inside Advanced section) ---
  const harmonyGenBtnEl = document.getElementById('harmony-generate-btn');
  const harmonyAccentEl = document.getElementById('harmony-accent');
  // Bound once, on the element itself. A clone would be attached to the color
  // picker again on every call, and the picker keeps every input it attached.
  const _harmonyHex = document.getElementById('harmony-accent-hex');
  if (harmonyAccentEl && _harmonyHex) _harmonyHex.textContent = harmonyAccentEl.value || '#e06c75';
  if (harmonyAccentEl && harmonyAccentEl.dataset.themeBound !== '1') {
    harmonyAccentEl.dataset.themeBound = '1';
    try { attachColorPicker(harmonyAccentEl); } catch (_) {}
    harmonyAccentEl.addEventListener('input', () => {
      const type = document.getElementById('harmony-type').value;
      const mode = document.getElementById('harmony-mode').value;
      const colors = generateHarmonyColors(harmonyAccentEl.value, type, mode);
      const prev = document.getElementById('harmony-preview');
      if (prev) prev.innerHTML = [colors.bg, colors.panel, colors.fg, colors.border, colors.red].map(c => `<span style="background:${c}"></span>`).join('');
      // Sync the hex chip beside the picker.
      const hex = document.getElementById('harmony-accent-hex');
      if (hex) hex.textContent = harmonyAccentEl.value;
    });
  }
  if (harmonyGenBtnEl) {
    const newGen = harmonyGenBtnEl.cloneNode(true);
    harmonyGenBtnEl.parentNode.replaceChild(newGen, harmonyGenBtnEl);
    newGen.addEventListener('click', () => {
      const accent = document.getElementById('harmony-accent').value;
      const type = document.getElementById('harmony-type').value;
      const mode = document.getElementById('harmony-mode').value;
      const colors = generateHarmonyColors(accent, type, mode);
      // Clear Clanker identity alongside the custom palette so no stale
      // identity class survives the transition (T06).
      applyThemeIdentity('custom');
      applyColors(colors);
      syncPickers(colors);
      _saveFull('custom', colors);
      grid.querySelectorAll('.theme-swatch').forEach(s => s.classList.remove('active'));
      const prev = document.getElementById('harmony-preview');
      if (prev) prev.innerHTML = [colors.bg, colors.panel, colors.fg, colors.border, colors.red].map(c => `<span style="background:${c}"></span>`).join('');
    });
  }
  // --- Import / Export ---
  const exportBtnEl = document.getElementById('theme-export-btn');
  const importBtnEl = document.getElementById('theme-import-btn');
  const importAreaEl = document.getElementById('theme-import-area');
  const importActionsEl = document.getElementById('theme-import-actions');
  const importGoEl = document.getElementById('theme-import-go');
  const importCancelEl = document.getElementById('theme-import-cancel');

  function exportCurrentTheme() {
    const cur = getSaved();
    const opts = _getOpts();
    const colors = readCurrentColors();
    colors.advanced = readAdvanced() || cur?.colors?.advanced || {};
    // Resolve untouched and hidden controls as well as explicit overrides.
    opts.bgEffectControls = Object.fromEntries([...BACKGROUND_EFFECT_CONTROLS].map(([pattern, controls]) => [
      pattern, Object.fromEntries(controls.map(control => [control.key, getBackgroundEffectControlValue(pattern, control.key, control.default)])),
    ]));
    const payload = { name:cur?.name || DEFAULT_THEME, colors, ...opts,
      textSize:document.getElementById('theme-text-size-select')?.value || DEFAULT_UI_SCALE,
      deliverableReducedMotion:_deliverableMotion?.value ?? null,
      reducedMotion:window.matchMedia('(prefers-reduced-motion: reduce)').matches };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {type:'application/json'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'open-clank-theme-settings.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  if (exportBtnEl) exportBtnEl.onclick = exportCurrentTheme;
  const advancedExport = document.getElementById('advanced-export-theme');
  if (advancedExport) advancedExport.onclick = exportCurrentTheme;

  if (importBtnEl && importAreaEl && importActionsEl) {
    const newImp = importBtnEl.cloneNode(true);
    importBtnEl.parentNode.replaceChild(newImp, importBtnEl);
    newImp.addEventListener('click', () => {
      importAreaEl.classList.toggle('hidden');
      importActionsEl.classList.toggle('hidden');
      importAreaEl.value = '';
      saveError.style.display = 'none';
    });
  }

  if (importGoEl && importAreaEl) {
    const newGo = importGoEl.cloneNode(true);
    importGoEl.parentNode.replaceChild(newGo, importGoEl);
    newGo.addEventListener('click', () => {
      saveError.style.display = 'none';
      let parsed;
      try { parsed = JSON.parse(importAreaEl.value.trim()); }
      catch { saveError.textContent = 'Invalid JSON.'; saveError.style.display = 'block'; return; }
      let colors = parsed.colors || parsed;
      const name = parsed.name || 'imported';
      const required = ['bg', 'fg', 'panel', 'border', 'red'];
      const missing = required.filter(k => !colors[k]);
      if (missing.length) { saveError.textContent = 'Missing: ' + missing.join(', '); saveError.style.display = 'block'; return; }
      const hexRe = /^#[0-9a-fA-F]{6}$/;
      for (const k of required) {
        if (!hexRe.test(colors[k])) { saveError.textContent = 'Bad hex for ' + k; saveError.style.display = 'block'; return; }
      }
      const colorData = { bg: colors.bg, fg: colors.fg, panel: colors.panel, border: colors.border, red: colors.red };
      if (colors.advanced && typeof colors.advanced === 'object') colorData.advanced = colors.advanced;
      const slug = name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '') || 'imported';
      const opts = {};
      if (parsed.font) opts.font = parsed.font;
      if (parsed.density) opts.density = parsed.density;
      if (parsed.layout?.edgeHardness !== undefined) {
        opts.layout = { ...parsed.layout, edgeHardness: _normalizeEdgeHardness(parsed.layout.edgeHardness) };
      }
      if (parsed.bgPattern) opts.bgPattern = parsed.bgPattern;
      if (parsed.bgEffectColor) opts.bgEffectColor = parsed.bgEffectColor;
      if (parsed.bgEffectControls && typeof parsed.bgEffectControls === 'object') opts.bgEffectControls = parsed.bgEffectControls;
      if (parsed.bgEffectIntensity !== undefined) opts.bgEffectIntensity = Number(parsed.bgEffectIntensity);
      if (parsed.bgEffectSize !== undefined) opts.bgEffectSize = Number(parsed.bgEffectSize);
      if (parsed.frosted !== undefined) opts.frosted = !!parsed.frosted;
      const result = saveCustomTheme(slug, colorData, opts);
      if (result === 'limit') { saveError.textContent = 'Max ' + MAX_CUSTOM_THEMES + ' custom themes. Delete one first.'; saveError.style.display = 'block'; return; }
      if (result !== 'ok') { saveError.textContent = 'Invalid theme: ' + result; saveError.style.display = 'block'; return; }
      // Apply identity, colors and options together so no stale Clanker
      // identity class survives the transition (T06).
      applyTheme(slug, colorData, { persist: true, storedOptions: { ...colorData, ...opts } });
      importAreaEl.classList.add('hidden');
      importActionsEl.classList.add('hidden');
    });
  }

  if (importCancelEl && importAreaEl && importActionsEl) {
    const newCancel = importCancelEl.cloneNode(true);
    importCancelEl.parentNode.replaceChild(newCancel, importCancelEl);
    newCancel.addEventListener('click', () => {
      importAreaEl.classList.add('hidden');
      importActionsEl.classList.add('hidden');
      importAreaEl.value = '';
      saveError.style.display = 'none';
    });
  }

  // Theme popup now uses standard modal frame (not draggable)
}

// ── Zone highlighter ───────────────────────────────────────────────────
// Maps each color input id to a selector for the part of the UI it affects.
// When the user hovers the color row, we overlay a translucent box on the
// matching elements so it's obvious what's being edited.
const _THEME_ZONE_MAP = {
  'clr-bg':            'body',
  'clr-fg':            '.msg .body, .chat-input-bar',
  'clr-panel':         '.sidebar',
  'clr-border':        '.chat-input-bar, .sidebar, .msg .body',
  'clr-red':           '.send-btn, .icon-rail-btn.active',
  'theme-bg-effect-color': 'body',
  'adv-userBubbleBg':  '.msg.msg-user .body',
  'adv-aiBubbleBg':    '.msg.msg-ai .body',
  'adv-bubbleBorder':  '.msg .body',
  'adv-sidebarBg':     '.sidebar',
  'adv-sectionAccent': '.sidebar h4',
  'adv-brandColor':    '#sidebar-brand-btn',
  'adv-inputBg':       '#message',
  'adv-inputBorder':   '.chat-input-bar',
  'adv-sendBtnBg':     '.send-btn',
  'adv-sendBtnHover':  '.send-btn',
  'adv-codeBg':        'pre, code',
  'adv-codeFg':        'pre code, p code',
  'adv-toggleBg':      '.mode-toggle, .admin-switch',
  'adv-toggleActive':  '.mode-toggle-btn.active, .admin-switch input:checked + .admin-slider',
  'adv-accentPrimary': '.send-btn, .icon-rail-btn.active',
  'adv-accentError':   '.toast.error',
};

function _showThemeZoneHighlight(selector) {
  _clearThemeZoneHighlight();
  if (!selector) return;
  let els;
  try { els = document.querySelectorAll(selector); }
  catch { return; }
  els.forEach(el => {
    // Skip elements inside the theme modal — highlighting itself is noise.
    if (el.closest && el.closest('#theme-modal')) return;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const overlay = document.createElement('div');
    overlay.className = 'theme-zone-highlight';
    overlay.style.top    = (r.top - 2) + 'px';
    overlay.style.left   = (r.left - 2) + 'px';
    overlay.style.width  = (r.width + 4) + 'px';
    overlay.style.height = (r.height + 4) + 'px';
    document.body.appendChild(overlay);
  });
}

function _clearThemeZoneHighlight() {
  document.querySelectorAll('.theme-zone-highlight').forEach(el => el.remove());
}

let _flashTimer = null;
function _flashAutosaved(label = 'Auto-saved') {
  let pill = document.getElementById('theme-autosaved-pill');
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'theme-autosaved-pill';
    pill.className = 'theme-autosaved-pill';
    pill.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg><span></span>';
    // Anchor inside the customize tab so it floats with the form.
    const customizeTab = document.getElementById('theme-tab-customize');
    (customizeTab || document.body).appendChild(pill);
  }
  const labelEl = pill.querySelector('span');
  if (labelEl) labelEl.textContent = label;
  pill.classList.add('visible');
  clearTimeout(_flashTimer);
  _flashTimer = setTimeout(() => pill.classList.remove('visible'), 1100);
}

// Wire hover-to-highlight on every color row inside the theme modal. Each row
// is bound once and the modal has one observer, however often this runs.
export function initThemeZoneHighlight() {
  const root = document.getElementById('theme-tab-customize');
  if (!root) return;
  root.querySelectorAll('.color-row').forEach(row => {
    if (row.dataset.zoneBound === '1') return;
    const input = row.querySelector('input[type="color"]');
    const sel = input && _THEME_ZONE_MAP[input.id];
    if (!sel) return;
    row.dataset.zoneBound = '1';
    row.addEventListener('mouseenter', () => _showThemeZoneHighlight(sel));
    row.addEventListener('mouseleave', _clearThemeZoneHighlight);
    // Also trigger when the picker actually opens (input focus)
    input.addEventListener('focus', () => _showThemeZoneHighlight(sel));
    input.addEventListener('blur', _clearThemeZoneHighlight);
  });
  // Clear highlight when the modal closes.
  const modal = document.getElementById('theme-modal');
  if (modal && modal.dataset.zoneObserver !== '1') {
    modal.dataset.zoneObserver = '1';
    new MutationObserver(() => {
      if (modal.classList.contains('hidden')) _clearThemeZoneHighlight();
    }).observe(modal, { attributes: true, attributeFilter: ['class'] });
  }
}

// Generic draggable helper for fixed-position elements
// Thin wrapper around the shared makeWindowDraggable helper. Existing
// callers pass (el, handle) — `el` is what gets moved, `handle` is the
// drag handle. No fullscreen support (none of these consumers wanted it).
export function makeDraggable(el, handle) {
  if (!el || !handle) return;
  const dockTarget = (el.closest && el.closest('.modal')) || el;
  const dragOptions = {
    content: el,
    header: handle,
    // Don't start a window-drag when the user grabs an interactive control
    // in the header — e.g. the theme opacity slider now lives next to the
    // title, and dragging its thumb must move the slider, not the window.
    skipSelector: 'button, input, select, .theme-opacity-wrap',
  };
  if (dockTarget && dockTarget.id === 'theme-modal') {
    dragOptions.onEnterFullscreen = () => {
      snapModalToZone(dockTarget, {
        name: 'fullscreen',
        rect: {
          left: 0,
          top: 0,
          width: window.innerWidth || document.documentElement.clientWidth || 0,
          height: window.innerHeight || document.documentElement.clientHeight || 0,
        },
      });
    };
  }
  makeWindowDraggable(dockTarget, dragOptions);
}

// Toggle the popup
export function togglePopup() {
  const modal = document.getElementById('theme-modal');
  if (!modal) return;
  if (document.getElementById('settings-theme-controls')?.contains(document.getElementById('theme-popup'))) {
    if (window.settingsModule?.open) {
      if (document.getElementById('settings-modal')?.classList.contains('hidden')) {
        window.settingsModule.open('appearance');
      } else {
        window.settingsModule.close?.();
      }
      return;
    }
  }
  const visible = !modal.classList.contains('hidden');
  if (visible) {
    modal.classList.add('hidden');
  } else {
    modal.classList.remove('hidden');
  }
}

export function closePopup() {
  const modal = document.getElementById('theme-modal');
  if (!modal) return;
  if (document.getElementById('settings-theme-controls')?.contains(document.getElementById('theme-popup'))) {
    window.settingsModule?.close?.();
    return;
  }
  const content = modal.querySelector('.modal-content');
  if (content && !content.classList.contains('modal-closing')) {
    content.classList.add('modal-closing');
    content.addEventListener('animationend', () => {
      modal.classList.add('hidden');
      content.classList.remove('modal-closing');
    }, { once: true });
    setTimeout(() => { if (!modal.classList.contains('hidden')) { modal.classList.add('hidden'); content.classList.remove('modal-closing'); } }, 250);
  } else {
    modal.classList.add('hidden');
  }
}

// Expose for app.js wiring + AI ui_control
export function getCustomThemes() { return _loadCustomThemes(); }

const themeModule = { initThemeUI, togglePopup, closePopup, makeDraggable,
                       THEMES, applyTheme, applyThemeIdentity, applyColors, applyFontDensity, applyEdgeHardness, applyBgPattern,
                       applyBgEffectColor, applyBgEffectIntensity, applyBgEffectSize,
                       applyFrostedGlass,
                       save, getSaved, saveCustomTheme, deleteCustomTheme,
                       getCustomThemes, normalizeThemeSnapshot, themeStorageKey };

export default themeModule;

// Init on DOM ready, with server-side sync fallback
async function _initWithSync() {
  // Auth is intentionally resolved here as well as by init.js. This closes
  // the window where an account switch could leave the prior account's theme
  // visible while an old response is still in flight.
  // On the full shell, init.js owns this lookup and dispatches the two legacy
  // compatibility events. Await its shared promise so a fast theme module
  // cannot start a second hydration/network pair before those events arrive.
  if (window.__odysseusAuthContextPromise) {
    const context = await window.__odysseusAuthContextPromise;
    if (context?.username || context?.accountId) {
      if (!_themeHydrationGeneration) await _requestAccountHydration(context);
      return;
    }
  }
  try {
    const response = await fetch('/api/auth/status', { credentials: 'same-origin' });
    const auth = response.ok ? await response.json() : null;
    if (auth?.username || auth?.account_id) {
      await _requestAccountHydration({ username: auth.username, accountId: auth.account_id });
      return;
    }
  } catch (_) { /* anonymous/offline boot uses the local snapshot */ }
  if (!_themeHydrationGeneration) await _requestAccountHydration({});
}

function _startThemeInit() {
  if (_themeInitPromise) return _themeInitPromise;
  _themeInitPromise = _initWithSync();
  return _themeInitPromise;
}

if (typeof document !== 'undefined' && document.documentElement.dataset.publicLoginTheme !== 'true') {
  window.addEventListener('online', () => {
    if (!_themeAccountId) return;
    const pending = normalizeStoredTheme(Storage.getJSON(_pendingThemeKey(), null));
    if (pending) _syncToServer(pending);
  });
  window.addEventListener('storage', event => {
    if (!_themeOwner || ![_themeOwnerKey(), _browserThemeKey(), _browserThemeEnabledKey()].includes(event.key)) return;
    _applySnapshot(getSaved() || {name: DEFAULT_THEME});
    initThemeUI();
  });
  document.addEventListener('openclank:buddy-winter-changed', () => {
    reselectThemeEmojiAssets('clanker-emoji-drift');
  });
  document.addEventListener('openclank:deliverable-motion-refresh', event => {
    _refreshDeliverableMotion(event.detail?.accountID);
  });
  document.addEventListener('openclank:auth-user-ready', event => {
    _requestAccountHydration(event.detail || {});
  });
  document.addEventListener('openclank:auth-context-changed', event => {
    _requestAccountHydration(event.detail || {});
  });
}

if (typeof document !== 'undefined' && document.documentElement.dataset.publicLoginTheme !== 'true') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => _startThemeInit(), { once: true });
  } else {
    _startThemeInit();
  }
}

export function applyCanonicalLoginTheme(projection) {
  let choice;
  try { choice = JSON.parse(projection); } catch { /* Bundled fallback. */ }
  const name = typeof choice?.name === 'string' && Object.hasOwn(THEMES, choice.name) ? choice.name : DEFAULT_THEME;
  const pattern = choice?.pattern === 'none' || BACKGROUND_CLASSES.includes('bg-pattern-' + choice?.pattern)
    ? choice.pattern : THEME_DEFAULT_PATTERN[name] || 'none';
  const bounded = (value, lower, upper) => typeof value === 'number' && value >= lower && value <= upper ? value : undefined;
  const colors = Object.fromEntries(['bg','fg','panel','border','red'].flatMap(role => {
    const color = themeColor(choice?.colors?.[role]);
    return color ? [[role, color]] : [];
  }));
  const advanced = Object.fromEntries(Object.entries(choice?.advanced || {}).filter(([, value]) => themeColor(value)));
  applyTheme(name, colors, { persist:false, storedOptions:{
    advanced,
    typography: {
      font: Object.hasOwn(FONT_MAP, choice?.font) ? choice.font : DEFAULT_FONT,
      density: ['compact','comfortable','spacious'].includes(choice?.density) ? choice.density : DEFAULT_DENSITY,
    },
    layout: { edgeHardness: bounded(choice?.edgeHardness, 0, 100) },
    background: {
      pattern, controls: choice?.controls, effectColor: themeColor(choice?.effectColor) || undefined,
      effectIntensity: bounded(choice?.effectIntensity, 0, 1), effectSize: bounded(choice?.effectSize, 0.2, 5),
      frosted: typeof choice?.frosted === 'boolean' ? choice.frosted : undefined,
    },
  } });
}
