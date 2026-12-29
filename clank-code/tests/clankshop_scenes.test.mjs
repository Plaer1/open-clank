import assert from 'node:assert/strict';
import test from 'node:test';
import {
  factoryBackdrop, factoryRobot, idleHousing, driftBackdrop, driftCityBackdrop,
  driftStorefronts, driftCar, driftPickup, driftHazard,
} from '../static/js/copal/clankshopScenes.js';

function checkScene(markup) {
  assert.match(markup, /<path\b/);
  assert.doesNotMatch(markup, /\b(?:NaN|Infinity|undefined)\b/);
  const ids = new Set();
  for (const [, id] of markup.matchAll(/\sid\s*=\s*["']([^"']*)["']/g)) {
    assert.ok(id && !ids.has(id), `Empty or duplicate SVG id "${id}"`);
    ids.add(id);
  }
  // Collect definitions first, since SVG allows forward references.
  for (const [, id] of markup.matchAll(/(?:\b(?:xlink:)?href\s*=\s*["']|url\(\s*["']?)#([^"')\s]+)/g)) {
    assert.ok(ids.has(id), `Missing SVG definition #${id}`);
  }
  return ids;
}

test('Workshop can draw multiple workers and coexist with either playfield', () => {
  const workers = ['idle', 'working', 'waiting', 'done'].map(state =>
    factoryRobot({ colour: '#e4ba54', room: 'intake', phase: 'charge', state }));
  const workshop = factoryBackdrop() + workers.join('');
  checkScene(workshop);
  checkScene(idleHousing());
  checkScene(workshop + idleHousing());
  checkScene(workshop + driftCityBackdrop() + driftBackdrop() + driftStorefronts() + driftCar());
});

test('Drift resolves both skylines, rotating storefronts and repeated gate art', () => {
  const gates = ['chip', 'coil', 'cell', 'star'].map(kind => driftPickup(kind) + driftHazard()).join('');
  const ids = checkScene(driftCityBackdrop() + driftBackdrop() + driftStorefronts() + driftCar() + gates.repeat(2));
  // paintRoadside changes href as the car moves past each storefront.
  for (let variant = 0; variant < 4; variant++) {
    assert.ok(ids.has(`cs-facade-${variant}`), `Missing storefront ${variant}`);
  }
});
