// Background control schemas and their saved values. Pure data and functions:
// importable without a document, so the registry can be read by Node tools.
//
// A control: { key, label, type: 'range' | 'toggle' | 'select', default,
//   min, max, step, snap, unit, options, advanced, showWhen, visibleWhen, help }.
// Keys and value shapes are stored in users' preferences: do not rename them.

export const CLANKER_ADVANCED_SETTINGS = {
  key: 'advancedSettings', label: 'Advanced settings', type: 'toggle', default: false,
};

export function withClankerAdvancedSettings(controls) {
  return [CLANKER_ADVANCED_SETTINGS, ...controls.map(control => ({ ...control, advanced: true }))];
}

export const CLANKER_EMOJI_POOL_CONTROLS = [
  { key: 'useOneEmojiPool', label: 'Use one emoji pool', type: 'toggle', default: true, advanced: true },
  {
    key: 'emojiKitchenLikelihood', label: 'Emoji Kitchen likelihood',
    min: 0, max: 100, step: 1, default: 50, unit: '%', advanced: true,
    showWhen: { key: 'useOneEmojiPool', value: false },
  },
];

/** Fill in type, bounds, step and default; drop malformed and duplicate keys. */
export function normalizeBackgroundControls(controls) {
  if (!Array.isArray(controls)) return [];
  const keys = new Set();
  return controls.filter(control => {
    if (!control || typeof control.key !== 'string' || keys.has(control.key)) return false;
    keys.add(control.key);
    return true;
  })
    .map(control => {
      const min = Number.isFinite(Number(control.min)) ? Number(control.min) : 0;
      const max = Math.max(min, Number.isFinite(Number(control.max)) ? Number(control.max) : 100);
      return {
        ...control,
        type: control.type === 'toggle' ? 'toggle' : control.type === 'select' ? 'select' : 'range',
        min,
        max,
        step: Number.isFinite(Number(control.step)) ? Number(control.step) : 1,
        default: control.type === 'toggle' ? !!control.default : control.type === 'select'
          ? String(control.default ?? control.options?.[0]?.value ?? '') : Math.min(max, Math.max(min,
          Number.isFinite(Number(control.default)) ? Number(control.default) : min)),
      };
    });
}

// pattern id -> normalized controls; filled by the registry.
export const BACKGROUND_EFFECT_CONTROLS = new Map();
// Replaced (never mutated) on every change, so renderers can compare identity.
export let backgroundEffectControlValues = {};

export function backgroundEffectControlsFor(pattern) {
  return BACKGROUND_EFFECT_CONTROLS.get(pattern) || [];
}

export function backgroundEffectControl(pattern, key) {
  return backgroundEffectControlsFor(pattern).find(control => control.key === key);
}

export function copyBackgroundEffectControlValues(values = backgroundEffectControlValues) {
  if (!values || typeof values !== 'object') return {};
  return Object.fromEntries(Object.entries(values)
    .filter(([, controls]) => controls && typeof controls === 'object')
    .map(([pattern, controls]) => [pattern, Object.fromEntries(
      Object.entries(controls).filter(([key]) => !!backgroundEffectControl(pattern, key)),
    )]));
}

export function normalizeBackgroundEffectControlValue(control, value) {
  if (control?.type === 'toggle') {
    if (value === undefined || value === null) return !!control.default;
    return value === true || value === 'true' || value === 1;
  }
  if (control?.type === 'select') {
    const choices = Array.isArray(control.options) ? control.options.map(option => String(option.value)) : [];
    const fallback = String(control.default ?? choices[0] ?? '');
    const candidate = String(value ?? fallback);
    return choices.includes(candidate) ? candidate : fallback;
  }
  const min = Number.isFinite(control?.min) ? control.min : 0;
  const max = Number.isFinite(control?.max) ? control.max : 100;
  const fallback = Number.isFinite(control?.default) ? control.default : min;
  const candidate = Number(value);
  const bounded = Math.min(max, Math.max(min, Number.isFinite(candidate) ? candidate : fallback));
  return control.snap ? min + Math.round((bounded - min) / control.step) * control.step : bounded;
}

export function getBackgroundEffectControlValue(pattern, key, fallback) {
  const control = backgroundEffectControl(pattern, key);
  if (!control) return fallback;
  const values = backgroundEffectControlValues[pattern] || {};
  // Preserve old Status Sweep speed without rewriting the stored snapshot.
  const value = pattern === 'clanker-lcars' && key === 'scanSpeed' && values.visualMode === 'status-sweep'
    && values.scanSpeed == null && values.statusSweepSpeed != null ? values.statusSweepSpeed : values[key];
  return normalizeBackgroundEffectControlValue(control, value);
}

export function setBackgroundEffectControlValue(pattern, key, value) {
  const control = backgroundEffectControl(pattern, key);
  if (!control) return;
  backgroundEffectControlValues = copyBackgroundEffectControlValues();
  backgroundEffectControlValues[pattern] = { ...backgroundEffectControlValues[pattern] };
  backgroundEffectControlValues[pattern][key] = normalizeBackgroundEffectControlValue(control, value);
}

export function setBackgroundEffectControlValues(values) {
  backgroundEffectControlValues = copyBackgroundEffectControlValues(values);
}
