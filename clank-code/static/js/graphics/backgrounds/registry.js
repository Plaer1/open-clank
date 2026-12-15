// The one table of backgrounds. Everything else is derived from it: the body
// classes, the picker, the control schemas, the mount, and (through the
// generated registry.json beside this file) the server's allow-list, control
// bounds and the agent's tool text.
//
// Adding a background: one renderer module beside this file and one entry
// below, then `node tests/graphics_background_registry.mjs --write`.
//
//   id             stored in users' preferences: never rename
//   label          picker text
//   picker         'shown' | 'hidden' (still valid for saved themes, not offered) | 'absent' (CSS-only extras)
//   create         renderer factory (contract: ../background-canvas.js); none for a CSS-only pattern
//   controls       control schema (./controls.js); keys are stored in preferences
//   frameBudget    paints per second; a divisor of 60 (60, 30, 20, 15), because any other value is
//                  rounded down by whole display frames (24 became 20 on a 60 Hz screen)
//   surfaceBudget  backing-store class (BACKGROUND_SURFACE_BUDGETS)
//   layer          canvas z-index: -1 sits behind the shell in the isolated body, 0 is the older stacking
//   emoji          true, or a function, when the renderer draws theme emoji artwork
//   variant        () => string; the renderer is remounted when the value changes
//   sync           (active) => void; body state that follows the pattern and its controls
//   scalable       false when the Size control has no visible effect (the fixed dots tile)
// Derived per entry: bodyClass `bg-pattern-<id>`, canvasId `<id>-canvas`.
import { BACKGROUND_EFFECT_CONTROLS, getBackgroundEffectControlValue, normalizeBackgroundControls } from './controls.js';
import { THEME_EMOJI_CANVAS_IDS } from './emoji-pool.js';
import * as routefield from './clanker-routefield.js';
import * as keneWeave from './clanker-kene-weave.js';
import * as lcars from './clanker-lcars.js';
import * as gemDrift from './clanker-gem-drift.js';
import * as emojiDrift from './clanker-emoji-drift.js';
import * as codeRain from './code-rain.js';
import * as starfield from './clanker-starfield.js';
import * as synapse from './synapse.js';
import * as rain from './rain.js';
import * as constellations from './constellations.js';
import * as perlinFlow from './perlin-flow.js';
import * as petals from './petals.js';
import * as sparkles from './sparkles.js';
import * as embers from './embers.js';

const TABLE = [
  { id: 'clanker-routefield', label: 'Clanker Signal Routes', create: routefield.create, controls: routefield.controls },
  { id: 'clanker-kene-weave', label: 'Shipibo Kene-Inspired Signal Weave', create: keneWeave.create,
    controls: keneWeave.keneWeaveControls, frameBudget: 20 },
  { id: 'clanker-signal-weave', label: 'Signal Loom', create: keneWeave.create,
    controls: keneWeave.signalWeaveControls, frameBudget: 20 },
  { id: 'clanker-lcars', label: 'Clanker LCARS', picker: 'hidden', create: lcars.create, controls: lcars.controls,
    variant: lcars.variant, sync: lcars.sync },
  { id: 'clanker-gem-drift', label: 'Clanker Gem Drift', picker: 'hidden', create: gemDrift.create,
    controls: gemDrift.controls, frameBudget: 20 },
  { id: 'clanker-emoji-drift', label: 'Clanker Emoji Drift', create: emojiDrift.create, controls: emojiDrift.controls,
    surfaceBudget: 'artwork', emoji: true },
  { id: 'clanker-matrix-rain', label: 'Clanker Matrix Rain', create: codeRain.create, controls: codeRain.matrixRainControls,
    surfaceBudget: 'artwork', emoji: () => getBackgroundEffectControlValue('clanker-matrix-rain', 'splashEmojiMix', false) },
  { id: 'clanker-emoji-rain', label: 'Clanker Emoji Rain', create: codeRain.create, controls: codeRain.emojiRainControls,
    surfaceBudget: 'artwork', emoji: true },
  // 60: fast streaks need every display frame, and this is the cheapest canvas to draw
  // (measured; see .clanker/robonotes/ui-overhaul/frame-clock-and-backgrounds.md).
  { id: 'clanker-starfield', label: 'Clanker Starfield', create: starfield.create, controls: starfield.controls,
    frameBudget: 60, surfaceBudget: 'hd' },
  { id: 'clanker-sweep', label: 'Clanker Sweep', picker: 'absent' },
  { id: 'clanker-blueprint', label: 'Clanker Blueprint', picker: 'absent' },
  { id: 'dots', label: 'Dots', scalable: false },
  { id: 'synapse', label: 'Synapse', create: synapse.create, layer: 0 },
  { id: 'rain', label: 'Rain', create: rain.create, surfaceBudget: 'streak' },
  { id: 'constellations', label: 'Constellations', create: constellations.create, layer: 0 },
  { id: 'perlin-flow', label: 'Perlin Flow', create: perlinFlow.create, layer: 0 },
  { id: 'petals', label: 'Petals', create: petals.create, layer: 0 },
  { id: 'sparkles', label: 'Sparkles', create: sparkles.create, layer: 0 },
  { id: 'embers', label: 'Embers', create: embers.create, layer: 0 },
];

function defineBackground(entry) {
  const emoji = entry.emoji || false;
  return Object.freeze({
    picker: 'shown',
    create: null,
    frameBudget: 30,
    surfaceBudget: 'standard',
    layer: -1,
    ...entry,
    bodyClass: `bg-pattern-${entry.id}`,
    canvasId: entry.create ? `${entry.id}-canvas` : null,
    controls: normalizeBackgroundControls(entry.controls || []),
    emoji: !!emoji,
    usesEmoji: typeof emoji === 'function' ? emoji : () => !!emoji,
  });
}

export const BACKGROUNDS = Object.freeze(TABLE.map(defineBackground));
export const BACKGROUND_BY_ID = new Map(BACKGROUNDS.map(entry => [entry.id, entry]));
export const BACKGROUND_CLASSES = Object.freeze(BACKGROUNDS.map(entry => entry.bodyClass));
/** Picker rows in order: `none` first, then every entry that is not 'absent'. */
export const BACKGROUND_PICKER = Object.freeze([
  { id: 'none', label: 'Solid', hidden: false },
  ...BACKGROUNDS.filter(entry => entry.picker !== 'absent')
    .map(entry => ({ id: entry.id, label: entry.label, hidden: entry.picker === 'hidden' })),
]);

for (const entry of BACKGROUNDS) {
  if (BACKGROUND_EFFECT_CONTROLS.has(entry.id)) throw new Error(`duplicate background id ${entry.id}`);
  BACKGROUND_EFFECT_CONTROLS.set(entry.id, entry.controls);
  if (entry.emoji) THEME_EMOJI_CANVAS_IDS[entry.id] = entry.canvasId;
}

/**
 * What the server needs, as plain data (written to registry.json):
 * ids, picker state and, per control, the accepted values.
 *   toggle -> {type:'toggle'}; select -> {type:'select', options}
 *   range  -> {type:'range', min, max}; a snapping range adds step (only whole steps are valid)
 */
export function backgroundServerRegistry() {
  return {
    generatedFrom: 'static/js/graphics/backgrounds/registry.js',
    patterns: BACKGROUNDS.map(entry => ({
      id: entry.id,
      label: entry.label,
      picker: entry.picker,
      canvas: !!entry.create,
      controls: Object.fromEntries(entry.controls.map(control => [control.key,
        control.type === 'toggle' ? { type: 'toggle' }
          : control.type === 'select' ? { type: 'select', options: control.options.map(option => String(option.value)) }
            : control.snap ? { type: 'range', min: control.min, max: control.max, step: control.step }
              : { type: 'range', min: control.min, max: control.max }])),
    })),
  };
}
