// Clanker Matrix Rain and Clanker Emoji Rain: junction rain drawn through the
// graphics consumer (WebGL2 or the Canvas2D batch backend).
import { hexToRgb } from '../../color/hex.js';
import { recordPresentation, achievementOwner } from '../../achievementProducer.js';
import { nativeEmojiSprite, releaseNativeSprites } from '../drift-sprites.js';
import { createJunctionRainScene, stepJunctionRain } from '../junction-rain.js';
import {
  BACKGROUND_EFFECT_CONTROLS, CLANKER_ADVANCED_SETTINGS, CLANKER_EMOJI_POOL_CONTROLS,
  backgroundEffectControlValues, getBackgroundEffectControlValue, withClankerAdvancedSettings,
} from './controls.js';
import {
  canRenderThemeEmoji, clearThemeEmojiAssetAssignments, pickThemeEmojiAssetId, requestThemeEmojiAssetPool,
  themeEmojiCatalogPromise, themeEmojiCatalogueEpoch,
} from './emoji-pool.js';

const CODE_RAIN_CONTROLS = [
  { key: 'splashQuantity', label: 'Quantity', min: .3, max: 4, step: .1, default: 4, unit: 'x' },
  { key: 'splashRainSpeed', label: 'Rain speed', min: .1, max: 4, step: .01, default: .33, unit: 'x' },
  { key: 'splashRainFlicker', label: 'Flicker', min: 0, max: 1, step: .01, default: .27 },
  { key: 'splashRainSpread', label: 'Spread', min: 0, max: 4, step: .05, default: 1, unit: 'x' },
  { key: 'splashRainDown', label: 'Rain downward', type: 'toggle', default: true },
  { key: 'splashRainReverseChance', label: 'Reverse chance', min: 0, max: 100, step: .1, default: 0, unit: '%' },
  { key: 'splashRainWaves', label: 'Spawn in waves', type: 'toggle', default: false },
  { key: 'splashCharVariety', label: 'Character variety', min: .05, max: 1, step: .05, default: 1 },
  { key: 'splashMinOpacity', label: 'Minimum opacity', min: .02, max: 1, step: .02, default: .2 },
  { key: 'splashMaxOpacity', label: 'Maximum opacity', min: .02, max: 1, step: .02, default: 1 },
  { key: 'splashSizeVariance', label: 'Size variance', min: 0, max: 1.4, step: .05, default: .45 },
  // S24: full-palette rain stays on; this control only adds extra variation
  // on top of the palette (T14: label promises "extra palette variation", not
  // that disabling it removes color from the rain).
  { key: 'splashColorVarianceEnabled', label: 'Extra palette variation', type: 'toggle', default: false },
  { key: 'splashColorVariance', label: 'Extra palette variation amount', min: 0, max: 1, step: .05, default: .32 },
  // S24: separate rare-effect toggle. Default ON. Sampled once per spawn at
  // 1/10,000 — never the coarse reverse-chance slider.
  { key: 'splashRareUpward', label: 'Rare upward drop (1 in 10,000)', type: 'toggle', default: true },
];

// Rain uses complete emoji sequences and stable catalogue asset IDs.
const CLANKER_MATRIX_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@#$%^&*()_+-=[]{}|;:,.<>?/~`';
const CLANKER_RAIN_EMOJI_CHARS = [
  '😀😃😄😁😆😅😂🤣🥲😊😇🙂🙃😉😌😍🥰😘😗😙😚😋😛😝😜🤪🤨🧐🤓😎🥸🤩🥳😏😒😞😔😟😕🙁😣😖😫😩🥺😢😭😤😠😡🤬🤯😳🥵🥶😱😨😰😥😓🤗🤔🫣🤭🫢🫡🤫🫠🤥😶🫥😐🫤😑🙄😯😦😧😮😲🥱😴🤤😪😮‍💨😵😵‍💫🤐🥴🤢🤮🤧😷🤒🤕🤑🤠😈👿👹👺🤡💩👻💀☠👽👾🤖🎃🙈🙉🙊😺😸😹😻😼😽🙀😿😾💋💌💘💝💖💗💓💞💕💟❣💔❤️‍🔥❤️‍🩹❤🩷🧡💛💚💙🩵💜🤎🖤🩶🤍💯💢💥💫💦💨🕳💬👁‍🗨🗨🗯💭💤',
  '🐵🐒🦍🦧🐶🐕🦮🐕‍🦺🐩🐺🦊🦝🐱🐈🐈‍⬛🦁🐯🐅🐆🐴🫎🫏🐎🦄🦓🦌🦬🐮🐂🐃🐄🐷🐖🐗🐽🐏🐑🐐🐪🐫🦙🦒🐘🦣🦏🦛🐭🐁🐀🐹🐰🐇🐿🦫🦔🦇🐻🐻‍❄🐨🐼🦥🦦🦨🦘🦡🐾🦃🐔🐓🐣🐤🐥🐦🐧🕊🦅🦆🦢🦉🦤🪶🦩🦚🦜🪽🐦‍⬛🪿🐸🐊🐢🦎🐍🐲🐉🦕🦖🐳🐋🐬🦭🐟🐠🐡🦈🐙🐚🪸🪼🐌🦋🐛🐜🐝🪲🐞🦗🪳🕷🕸🦂🦟🪰🪱🦠💐🌸💮🪷🏵🌹🥀🌺🌻🌼🌷🪻🌱🪴🌲🌳🌴🌵🌾🌿☘🍀🍁🍂🍃🪹🪺🍄🌰🦀🦞🦐🦑',
  '🍇🍈🍉🍊🍋🍌🍍🥭🍎🍏🍐🍑🍒🍓🫐🥝🍅🫒🥥🥑🍆🥔🥕🌽🌶🫑🥒🥬🥦🧄🧅🥜🫘🌰🫚🫛🍞🥐🥖🫓🥨🥯🥞🧇🧀🍖🍗🥩🥓🍔🍟🍕🌭🥪🌮🌯🫔🥙🧆🥚🍳🥘🍲🫕🥣🥗🍿🧈🧂🥫🍱🍘🍙🍚🍛🍜🍝🍠🍢🍣🍤🍥🥮🍡🥟🥠🥡🦪🍦🍧🍨🍩🍪🎂🍰🧁🥧🍫🍬🍭🍮🍯🍼🥛☕🫖🍵🍶🍾🍷🍸🍹🍺🍻🥂🥃🫗🥤🧋🧃🧉🧊🥢🍽🍴🥄🔪🫙🏺',
].join('');

function clankerGraphemes(value) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(segmenter.segment(value), part => part.segment);
  }
  return Array.from(value);
}

function clankerCodeRainPattern(mode) {
  return mode === 'emoji' ? 'clanker-emoji-rain' : 'clanker-matrix-rain';
}

const clankerCodeRainControlsCache = new Map();

function clankerCodeRainControls(mode) {
  const pattern = clankerCodeRainPattern(mode);
  const registry = BACKGROUND_EFFECT_CONTROLS.get(pattern);
  const artworkAvailable = canRenderThemeEmoji();
  const cached = clankerCodeRainControlsCache.get(mode);
  if (cached?.source === backgroundEffectControlValues && cached.registry === registry
      && cached.artworkAvailable === artworkAvailable) return cached.controls;
  const controls = {
    // Junction's registry quantity is 6.3 but its source clamp makes four
    // effective; the UI exposes that actual range. Down/rare-up stay host exceptions.
    quantity: getBackgroundEffectControlValue(pattern, 'splashQuantity', 4),
    speed: getBackgroundEffectControlValue(pattern, 'splashRainSpeed', .33),
    flicker: getBackgroundEffectControlValue(pattern, 'splashRainFlicker', .27),
    spread: getBackgroundEffectControlValue(pattern, 'splashRainSpread', 1),
    rainDown: getBackgroundEffectControlValue(pattern, 'splashRainDown', true),
    reverseChance: getBackgroundEffectControlValue(pattern, 'splashRainReverseChance', 0),
    rareUpward: getBackgroundEffectControlValue(pattern, 'splashRareUpward', true),
    waves: getBackgroundEffectControlValue(pattern, 'splashRainWaves', false),
    charVariety: getBackgroundEffectControlValue(pattern, 'splashCharVariety', 1),
    minOpacity: getBackgroundEffectControlValue(pattern, 'splashMinOpacity', .2),
    maxOpacity: getBackgroundEffectControlValue(pattern, 'splashMaxOpacity', 1),
    sizeVariance: getBackgroundEffectControlValue(pattern, 'splashSizeVariance', .45),
    colorVariance: getBackgroundEffectControlValue(pattern, 'splashColorVarianceEnabled', false)
      ? getBackgroundEffectControlValue(pattern, 'splashColorVariance', .32) : 0,
    emojiMix: mode === 'matrix' && getBackgroundEffectControlValue(pattern, 'splashEmojiMix', false),
    emojiRarity: getBackgroundEffectControlValue(pattern, 'splashEmojiRarity', 10000000),
    // The selected host mode is the programmatic source charset choice:
    // Junction's registry default is Katakana and the emoji pattern uses its
    // emoji charset without a parallel, divergent density implementation.
    charsetPreset: mode === 'emoji' ? 'emoji' : 'katakana',
  };
  controls.topologyKey = RAIN_TOPOLOGY_FIELDS.map(field => controls[field]).join(':');
  clankerCodeRainControlsCache.set(mode, { source: backgroundEffectControlValues, registry, artworkAvailable, controls });
  return controls;
}

// These values determine source scene construction. Motion-only controls stay
// live; source style rerolls whenever a drop recycles.
const RAIN_TOPOLOGY_FIELDS = [
  'quantity', 'charVariety', 'sizeVariance', 'minOpacity', 'maxOpacity', 'emojiMix', 'emojiRarity',
];

function buildClankerCodeRainScene({ width, height, size, mode, controls }) {
  return createJunctionRainScene({
    width,
    height,
    size,
    mode,
    controls,
    emojiCharset: CLANKER_RAIN_EMOJI_CHARS,
  });
}

function ensureCodeRainEmojiAssets(rain, controls) {
  const enabled = canRenderThemeEmoji() && (rain.mode === 'emoji' || controls.emojiMix);
  if (rain.emojiControls === controls && rain.emojiCatalogueEpoch === themeEmojiCatalogueEpoch
      && rain.emojiCatalogueRequest === themeEmojiCatalogPromise) return;
  rain.emojiControls = controls;
  rain.emojiCatalogueEpoch = themeEmojiCatalogueEpoch;
  rain.emojiCatalogueRequest = themeEmojiCatalogPromise;
  if (!enabled) {
    rain.themeEmojiLoadController?.abort();
    if (rain.themeEmojiAssetPool || rain.themeEmojiPoolLoading || rain.themeEmojiPoolRequestSignature) {
      rain.themeEmojiPoolRequestId = (rain.themeEmojiPoolRequestId || 0) + 1;
      rain.themeEmojiPoolRequestSignature = null;
      rain.themeEmojiPoolLoading = false;
      rain.themeEmojiAssetPool = null;
      rain.themeEmojiAssets = new Map();
      clearThemeEmojiAssetAssignments(rain);
    }
    return;
  }
  // applyBgPattern starts the catalogue request before mounting this owner.
  // Never initiate a catalogue/image request from the frame callback.
  if (!themeEmojiCatalogPromise) return;
  requestThemeEmojiAssetPool(rain, clankerCodeRainPattern(rain.mode));
}

function clankerCodeRainVaryColor(base, amount, sample) {
  // Junction `varyColor` changes RGB and carries alpha separately. Preserve
  // that separation because the WebGL glyph path accepts hex tint only.
  if (amount <= 0) return base || '#ffffff';
  const rgb = hexToRgb(base);
  if (!rgb) return base || '#ffffff';
  const shift = (sample * 2 - 1) * amount;
  const lift = shift > 0 ? 255 * shift : 0;
  const scale = 1 + Math.min(0, shift);
  const channel = value => Math.max(0, Math.min(255, Math.round(value * scale + lift)));
  return `#${[channel(rgb.r), channel(rgb.g), channel(rgb.b)]
    .map(value => value.toString(16).padStart(2, '0')).join('')}`;
}

function acknowledgeRareRainPaint(drop, rain, alpha) {
  if (rain.publicLogin) return;
  if (!drop.rare || drop.direction >= 0) { drop._achievementPainted = false; return; }
  if (alpha <= 0 || drop._achievementPainted || document.visibilityState !== 'visible'
      || drop.x < 0 || drop.x > rain.width || drop.y < 0 || drop.y > rain.height) return;
  drop._achievementPainted = true;
  const accountId = achievementOwner();
  // The graphics owner submits this batch after the paint callback returns.
  requestAnimationFrame(() => {
    if (document.visibilityState !== 'visible' || !document.hasFocus() || !document.querySelector('[id^="clanker-"][id$="rain-canvas"]')) return;
    void recordPresentation('rain.droplet.painted', { directionUpward:true, rareDroplet:true,
      paintedInVisibleViewport:true, tabActive:true, effectActive:true }, { accountId });
  });
}

function appendClankerCodeRainGlyph(batch, drop, rain, controls, intensity, colors, font, sample = null) {
  const alpha = Math.min(1, intensity * drop.alpha);
  const y = sample ? sample.y : drop.y;
  const ch = sample ? sample.ch : drop.ch;
  const fontSize = drop.drawSize;
  if (sample ? sample.emoji : drop.emoji) {
    const imageY = y - fontSize;
    if (alpha <= 0 || y < 0 || imageY > rain.height || drop.x > rain.width) return;
    if (!sample && !drop.themeEmojiAssetAssigned && rain.themeEmojiAssetPool) {
      drop.emojiAssetId = pickThemeEmojiAssetId(rain.themeEmojiAssetPool);
      drop.themeEmojiAssetAssigned = true;
    }
    const asset = sample ? sample.asset : rain.themeEmojiAssets?.get(drop.emojiAssetId) || nativeEmojiSprite(rain.nativeSprites, ch);
    if (!sample) drop.paintedAsset = asset;
    if (!asset) return;
    const imageWidth = fontSize * (asset.aspectRatio || asset.width / asset.height);
    if (drop.x + imageWidth < 0) return;
    batch.sprite(asset.image, drop.x, imageY, imageWidth, fontSize, alpha);
    if (!sample) acknowledgeRareRainPaint(drop, rain, alpha);
    return;
  }
  if (y < -rain.fontSize * 4 || y > rain.height + rain.fontSize
      || drop.x < -rain.fontSize || drop.x > rain.width + rain.fontSize) return;
  // The canonical Open Clank palette is always distributed over drops. Optional
  // variation then mirrors Junction's `varyColor` on the selected base only.
  const paletteIndex = Math.floor(drop.paletteVariant * colors.length) % colors.length;
  const baseColor = colors[paletteIndex] || '#ffffff';
  const color = clankerCodeRainVaryColor(baseColor, controls.colorVariance, drop.colorShift);
  const glyph = rain.matrixGlyphs?.get(ch);
  if (glyph) {
    batch.sprite(glyph.source, drop.x + glyph.x * fontSize, y + glyph.y * fontSize,
      glyph.width * fontSize, glyph.height * fontSize, alpha, { color, cache:controls.colorVariance <= 0 });
  } else {
    batch.glyph(ch, drop.x, y, fontSize, 400, color, alpha, 'left', 'alphabetic', font, null);
  }
  if (!sample) acknowledgeRareRainPaint(drop, rain, alpha);
}

function drawClankerCodeRain(batch, { time, intensity, colors, reduced, rain, controls }) {
  const previousTime = rain.lastTime;
  rain.lastTime = time;
  const deltaSeconds = previousTime == null ? 0 : Math.min(50, Math.max(0, time - previousTime)) / 1000;
  stepJunctionRain(rain, {
    controls,
    deltaSeconds,
    reduced,
  });
  ensureCodeRainEmojiAssets(rain, controls);
  // Read once per frame, not once per drop.
  rain.publicLogin = document.documentElement.dataset.publicLoginTheme === 'true';
  for (const drop of rain.drops) {
    for (const sample of drop.trail) {
      const distance = Math.abs(drop.y - sample.y) / drop.drawSize;
      // Fade in as the head clears this position, then fade out over four cells.
      const opacity = .65 * Math.min(1, distance) * Math.max(0, 1 - distance / 4);
      if (opacity > .015) appendClankerCodeRainGlyph(batch, drop, rain, controls, intensity * opacity, colors, 'monospace', sample);
    }
    appendClankerCodeRainGlyph(batch, drop, rain, controls, intensity, colors, 'monospace');
  }
}

export const matrixRainControls = [
  CLANKER_ADVANCED_SETTINGS,
  ...[
    ...CODE_RAIN_CONTROLS,
    { key: 'splashEmojiMix', label: 'Rare emoji mix', type: 'toggle', default: false },
    { key: 'splashEmojiRarity', label: 'Emoji rarity (1 in)', min: 1, max: 10000000, step: 1, default: 10000000, showWhen: { key: 'splashEmojiMix', value: true } },
    ...CLANKER_EMOJI_POOL_CONTROLS,
  ].map(control => ({ ...control, advanced: true })),
];
export const emojiRainControls = withClankerAdvancedSettings([
  ...CODE_RAIN_CONTROLS,
  ...CLANKER_EMOJI_POOL_CONTROLS,
]);

// One renderer for both rain ids.
export function create({ id }) {
  const mode = id === 'clanker-emoji-rain' ? 'emoji' : 'matrix';
  let matrixGlyphs = null;

  function ensureRain(scene, nextWidth, nextHeight, nextDpr, size, controls) {
    const existing = scene.documentState.rain;
    if (existing?.topologyKey === controls.topologyKey && existing.width === nextWidth
        && existing.height === nextHeight && existing.dpr === nextDpr && existing.effectSize === size) {
      return existing;
    }
    const rain = buildClankerCodeRainScene({
      width: nextWidth,
      height: nextHeight,
      size,
      mode,
      controls,
    });
    rain.nativeSprites = existing?.nativeSprites || new Map();
    rain.topologyKey = controls.topologyKey;
    rain.dpr = nextDpr;
    rain.effectSize = size;
    rain.themeEmojiRasterDimension = Math.min(128, Math.max(32,
      Math.ceil(rain.fontSize * Math.min(2.4, 1 + controls.sizeVariance) * nextDpr)));
    existing?.themeEmojiLoadController?.abort();
    scene.resetTopology({ documentState: { rain } });
    return rain;
  }

  let createGlyphCache = null;

  return {
    surface: 'graphics',
    // Native emoji sprites: one 48 px canvas per glyph of the charset in use, so
    // at most 446 (the emoji charset); released with the scene.
    releaseScene(rain) { releaseNativeSprites(rain?.nativeSprites); },
    contextRestored(rain) {
      releaseNativeSprites(rain?.nativeSprites);
      if (matrixGlyphs && createGlyphCache) { matrixGlyphs.dispose(); matrixGlyphs = createGlyphCache(document); }
    },
    draw(batch, { scene, width, height, dpr, reduced, size, intensity, colors }) {
      const controls = clankerCodeRainControls(mode);
      const rain = ensureRain(scene, width, height, dpr, size, controls);
      rain.matrixGlyphs = matrixGlyphs;
      drawClankerCodeRain(batch, { time: scene.phase, rain, controls, intensity, colors, reduced });
      return rain;
    },
    prepare({ invalidate, isDisposed }) {
      if (mode === 'matrix') {
        void import('../matrix-glyphs.js').then(({ createMatrixGlyphCache }) => {
          if (isDisposed()) return;
          createGlyphCache = createMatrixGlyphCache;
          matrixGlyphs = createMatrixGlyphCache(document);
          invalidate();
        }).catch(() => {
          // Keep the existing text renderer available if preparation cannot load.
        });
      }
      return () => { matrixGlyphs?.dispose(); matrixGlyphs = null; };
    },
  };
}
