// The background registry is the one source of the pattern list. This file
// checks its invariants and that the generated registry.json (read by the
// server) agrees with it.  Regenerate:  node tests/graphics_background_registry.mjs --write
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BACKGROUNDS, BACKGROUND_BY_ID, BACKGROUND_CLASSES, BACKGROUND_PICKER, backgroundServerRegistry,
} from '../static/js/graphics/backgrounds/registry.js';
import { BACKGROUND_EFFECT_CONTROLS } from '../static/js/graphics/backgrounds/controls.js';
import { BACKGROUND_SURFACE_BUDGETS } from '../static/js/graphics/background-canvas.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jsonFile = path.join(root, 'static/js/graphics/backgrounds/registry.json');
const generated = `${JSON.stringify(backgroundServerRegistry(), null, 2)}\n`;

if (process.argv.includes('--write')) {
  fs.writeFileSync(jsonFile, generated);
  console.log(`wrote ${path.relative(root, jsonFile)}`);
}

test('registry.json is the current output of the registry', () => {
  assert.equal(fs.readFileSync(jsonFile, 'utf8'), generated,
    'static/js/graphics/backgrounds/registry.json is stale: run `node tests/graphics_background_registry.mjs --write`');
});

// Ids and control keys are stored in users' preferences. Changing this list is
// a data migration, not a refactor.
const STORED_IDS = ['clanker-routefield', 'clanker-kene-weave', 'clanker-signal-weave', 'clanker-lcars',
  'clanker-gem-drift', 'clanker-emoji-drift', 'clanker-matrix-rain', 'clanker-emoji-rain', 'clanker-starfield',
  'clanker-sweep', 'clanker-blueprint', 'dots', 'synapse', 'rain', 'constellations', 'perlin-flow', 'petals',
  'sparkles', 'embers'];

test('every stored pattern id is registered once, with derived class and canvas id', () => {
  assert.deepEqual(BACKGROUNDS.map(entry => entry.id), STORED_IDS);
  assert.equal(BACKGROUND_BY_ID.size, STORED_IDS.length);
  assert.deepEqual(BACKGROUND_CLASSES, STORED_IDS.map(id => `bg-pattern-${id}`));
  for (const entry of BACKGROUNDS) {
    assert.equal(entry.bodyClass, `bg-pattern-${entry.id}`);
    assert.equal(entry.canvasId, entry.create ? `${entry.id}-canvas` : null, entry.id);
    assert.ok(['shown', 'hidden', 'absent'].includes(entry.picker), entry.id);
    assert.ok(entry.label && typeof entry.label === 'string', entry.id);
    if (!entry.create) continue;
    assert.equal(typeof entry.create, 'function', entry.id);
    assert.ok(entry.frameBudget >= 10 && entry.frameBudget <= 60, `${entry.id} frame budget ${entry.frameBudget}`);
    assert.ok(entry.surfaceBudget in BACKGROUND_SURFACE_BUDGETS, `${entry.id} surface budget ${entry.surfaceBudget}`);
    assert.ok(entry.layer === 0 || entry.layer === -1, entry.id);
    assert.equal(BACKGROUND_EFFECT_CONTROLS.get(entry.id), entry.controls);
  }
});

test('the picker offers the registry in order and keeps retired patterns selectable but hidden', () => {
  assert.deepEqual(BACKGROUND_PICKER[0], { id: 'none', label: 'Solid', hidden: false });
  assert.deepEqual(BACKGROUND_PICKER.slice(1).map(row => row.id),
    STORED_IDS.filter(id => !['clanker-sweep', 'clanker-blueprint'].includes(id)));
  assert.deepEqual(BACKGROUND_PICKER.filter(row => row.hidden).map(row => row.id), ['clanker-lcars', 'clanker-gem-drift']);
});

test('control schemas are complete: bounded ranges, listed options, in-range defaults, unique keys', () => {
  for (const entry of BACKGROUNDS) {
    const keys = new Set();
    for (const control of entry.controls) {
      const where = `${entry.id}.${control.key}`;
      assert.ok(!keys.has(control.key), `duplicate ${where}`);
      keys.add(control.key);
      assert.ok(control.label, where);
      if (control.type === 'toggle') assert.equal(typeof control.default, 'boolean', where);
      else if (control.type === 'select') {
        assert.ok(control.options.length >= 2, where);
        assert.ok(control.options.some(option => String(option.value) === control.default), where);
      } else {
        assert.equal(control.type, 'range', where);
        assert.ok(control.min < control.max && control.step > 0, where);
        assert.ok(control.default >= control.min && control.default <= control.max, where);
        if (control.snap) assert.ok([control.min, control.max, control.step].every(Number.isInteger), `${where} snaps on whole numbers`);
      }
      for (const dependency of [control.showWhen?.key].filter(Boolean)) {
        assert.ok(entry.controls.some(other => other.key === dependency), `${where} depends on ${dependency}`);
      }
    }
  }
});
