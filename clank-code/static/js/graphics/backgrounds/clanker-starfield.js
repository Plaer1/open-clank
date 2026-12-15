// Clanker Starfield: perspective or parallel star streaks (renderer core in ../starfield.js).
import { hexToRgb } from '../../color/hex.js';
import { backgroundEffectCache, backgroundPaletteIsFull } from '../background-canvas.js';
import { createStarfieldRenderer } from '../starfield.js';
import {
  CLANKER_ADVANCED_SETTINGS, backgroundEffectControlValues, backgroundEffectControlsFor,
  getBackgroundEffectControlValue,
} from './controls.js';

const _starfieldPerspective = { key: 'projection', value: 'perspective' };
const _starfieldSymmetryVisible = read => read('projection') === 'perspective' && read('symmetry') !== 'none';
const _starfieldCenterVisible = read => read('projection') === 'perspective' || read('center') !== 'stars' || read('tunnelBackground') !== 'none';

export const appearanceDefaults = Object.freeze({ effectColor: '#62C7E8', effectIntensity: .2, effectSize: 1.8 });

export const controls = [
  { key: 'projection', label: 'Projection', type: 'select', default: 'parallel',
    options: [{ value: 'perspective', label: 'Perspective' }, { value: 'parallel', label: 'Parallel streaks' }] },
  { key: 'direction', label: 'Travel direction', type: 'select', default: 'inward',
    options: [{ value: 'outward', label: 'Outward' }, { value: 'inward', label: 'Inward' }] },
  { key: 'flightTilt', label: 'Toward or away', min: -90, max: 90, step: 1, default: 90, unit: '°', snap: true, numericInput: true,
    help: '0° travels across the screen. Positive angles come toward you. Negative angles move away.',
    showWhen: { key: 'projection', value: 'parallel' } },
  { key: 'heading', label: 'Direction around screen', min: 0, max: 359, step: 1, default: 0, unit: '°', snap: true, numericInput: true, wrap: 360,
    help: 'Turn the field around the center. This also steers when looking straight ahead or back.',
    showWhen: { key: 'projection', value: 'parallel' } },
  { key: 'speed', label: 'Speed', min: 0, max: 3, step: 0.05, default: 1, unit: '×' },
  { key: 'colorMode', label: 'Trail colors', type: 'select', default: 'theme',
    options: [{ value: 'theme', label: 'Theme colors' }, { value: 'white', label: 'White only' }] },
  { key: 'headStyle', label: 'Star heads', type: 'select', default: 'point',
    options: [{ value: 'point', label: 'Point' }, { value: 'emoji', label: 'Emoji' }, { value: 'ascii', label: 'ASCII' }] },
  { key: 'whiteTips', label: 'White tips', type: 'toggle', default: true },
  { key: 'center', label: 'Center effect', type: 'select', default: 'stars',
    options: [{ value: 'stars', label: 'Starfield' }, { value: 'light', label: 'Central light' }, { value: 'hole', label: 'Black hole' }] },
  { key: 'tunnelBackground', label: 'Tunnel background', type: 'select', default: 'none',
    options: [{ value: 'none', label: 'None' }, { value: 'rings', label: 'Rings' }, { value: 'grid', label: 'Tunnel grid' }] },
  { key: 'thickness', label: 'Streak thickness', min: 0.25, max: 3, step: 0.05, default: 1.05, unit: '×' },
  { key: 'trailLength', label: 'Trail length', min: 0.1, max: 5, step: 0.05, default: 1, unit: '×' },
  { key: 'twist', label: 'Twist', min: -1, max: 1, step: 0.02, default: 0.12, showWhen: _starfieldPerspective },
  { key: 'noise', label: 'Perlin noise', min: 0, max: 1, step: 0.02, default: 0, showWhen: _starfieldPerspective },
  { key: 'symmetry', label: 'Symmetry', type: 'select', default: 'none', showWhen: _starfieldPerspective,
    options: [{ value: 'none', label: 'None' }, { value: 'radial', label: 'Radial' }, { value: 'kaleidoscope', label: 'Kaleidoscope' }] },
  { key: 'orientation', label: 'Symmetry angle', min: -180, max: 180, step: 15, default: 0, unit: '°', snap: true, visibleWhen: _starfieldSymmetryVisible },
  { ...CLANKER_ADVANCED_SETTINGS, default: true },
  { key: 'density', label: 'Star density', min: 0.1, max: 6, step: 0.05, default: 2, unit: '×', advanced: true },
  { key: 'folds', label: 'Sectors', min: 2, max: 12, step: 1, default: 10, advanced: true, visibleWhen: _starfieldSymmetryVisible },
  { key: 'radialSpread', label: 'Radial spread', min: 0.25, max: 2, step: 0.05, default: 1, unit: '×', advanced: true, showWhen: _starfieldPerspective },
  { key: 'centerX', label: 'Center X', min: 0.05, max: 0.95, step: 0.05, default: 0.5, displayPercent: true, advanced: true, visibleWhen: _starfieldCenterVisible },
  { key: 'centerY', label: 'Center Y', min: 0.05, max: 0.95, step: 0.05, default: 0.5, displayPercent: true, advanced: true, visibleWhen: _starfieldCenterVisible },
  { key: 'animateTwist', label: 'Animate twist', type: 'toggle', default: false, advanced: true, showWhen: _starfieldPerspective },
  { key: 'animateNoise', label: 'Animate noise', type: 'toggle', default: false, advanced: true, showWhen: _starfieldPerspective },
  { key: 'animateSymmetry', label: 'Animate symmetry', type: 'toggle', default: true, advanced: true, visibleWhen: _starfieldSymmetryVisible },
];

export function create({ id: pattern }) {
  return {
    build: () => ({ render: createStarfieldRenderer(), settings: {}, seconds: 0 }),
    releaseScene: scene => scene.render.release(),
    resizeScene: () => {},
    draw(ctx, { scene, width, height, delta, intensity, size, colors }) {
      let ink = backgroundEffectCache.get(pattern);
      if (!ink) {
        const style = getComputedStyle(document.body);
        const role = name => style.getPropertyValue(name).trim();
        const bg = hexToRgb(role('--bg'));
        ink = {
          light: bg && .2126 * bg.r + .7152 * bg.g + .0722 * bg.b > 160,
          colors: backgroundPaletteIsFull() ? colors : [colors[0], role('--accent'), role('--fg')].filter(Boolean),
        };
        backgroundEffectCache.set(pattern, ink);
      }
      const settings = scene.settings;
      if (scene.controlValues !== backgroundEffectControlValues) {
        for (const control of backgroundEffectControlsFor(pattern)) {
          settings[control.key] = getBackgroundEffectControlValue(pattern, control.key);
        }
        scene.controlValues = backgroundEffectControlValues;
      }
      Object.assign(settings, { intensity, size, light: ink.light });
      // The Speed control scales the frame clock's delta (0 under reduced motion).
      scene.seconds += delta * .001 * settings.speed;
      scene.render(ctx, width, height, scene.seconds, settings, ink.colors);
    },
  };
}
