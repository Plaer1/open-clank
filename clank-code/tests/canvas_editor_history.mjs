// Image editor history bounds (static/js/editor/state.js, imageScene.js): undo
// and redo snapshots are full pixel copies, so they are bounded by steps and by
// bytes. Run: node --test tests/canvas_editor_history.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEditorHistory, createEditorState } from '../static/js/editor/state.js';
import { IMAGE_HISTORY_MAX_BYTES, imageSnapshotBytes, releaseLayerCanvases } from '../static/js/editor/imageScene.js';

const pixels = bytes => ({ data: { length: bytes } });
function historyOf(options) {
  const state = createEditorState();
  let serial = 0;
  let bytes = 100;
  const history = createEditorHistory({ state, capture: () => ({ serial: ++serial, layers: [{ imageData: pixels(bytes), masks: [] }] }),
    restore: () => {}, sizeOf: imageSnapshotBytes, ...options });
  return { state, history, size(value) { bytes = value; } };
}

test('undo steps are bounded by count: the oldest goes first', () => {
  const { state, history } = historyOf({ limit: 5 });
  for (let i = 0; i < 12; i++) history.save(`edit ${i}`);
  assert.deepEqual(state.undoStack.map(snapshot => snapshot.serial), [8, 9, 10, 11, 12]);
});

test('undo and redo together are bounded by bytes; the newest step always stays', () => {
  const { state, history, size } = historyOf({ limit: 20, maxBytes: 1000 });
  for (let i = 0; i < 20; i++) history.save();
  assert.equal(state.undoStack.length, 10, '10 steps of 100 bytes fit 1000 bytes');
  assert.equal(state.undoStack.reduce((sum, snapshot) => sum + imageSnapshotBytes(snapshot), 0), 1000);
  size(400);
  history.save();
  assert.deepEqual(state.undoStack.map(imageSnapshotBytes), [100, 100, 100, 100, 100, 100, 400], 'four old steps made room for one large step');
  size(5000);
  history.save();
  assert.deepEqual(state.undoStack.map(imageSnapshotBytes), [5000], 'one step larger than the whole budget is still kept');
  // Redo snapshots count against the same budget.
  size(300);
  history.save(); history.save();
  assert.equal(history.undo(), true);
  const held = [...state.undoStack, ...state.redoStack].reduce((sum, snapshot) => sum + imageSnapshotBytes(snapshot), 0);
  assert.ok(state.redoStack.length === 1 && state.undoStack.length >= 1);
  assert.equal(history.redo(), true);
  assert.ok([...state.undoStack, ...state.redoStack].reduce((sum, snapshot) => sum + imageSnapshotBytes(snapshot), 0) <= Math.max(1000, held));
});

test('without a byte budget only the step limit applies (the default of 20)', () => {
  const { state, history, size } = historyOf({});
  size(10 ** 9);
  for (let i = 0; i < 25; i++) history.save();
  assert.equal(state.undoStack.length, 20);
});

test('the image scene budget is 512 MiB and counts layers, masks and the wand selection', () => {
  assert.equal(IMAGE_HISTORY_MAX_BYTES, 512 * 1024 * 1024);
  assert.equal(imageSnapshotBytes({ wand: { imageData: pixels(7) }, layers: [
    { imageData: pixels(100), masks: [{ imageData: pixels(10) }, { imageData: null }] }, { imageData: null, masks: [] }] }), 117);
  assert.equal(imageSnapshotBytes({ layers: [] }), 0);
  assert.equal(imageSnapshotBytes(null), 0);
});

test('releaseLayerCanvases frees layer, mask, cache and inpaint canvases', () => {
  const canvas = () => ({ width: 64, height: 64 });
  const layer = { canvas: canvas(), masks: [{ canvas: canvas() }], _adjCache: canvas(), _adjFinal: null, inpaintSource: { ai: canvas(), base: canvas(), mask: canvas() } };
  releaseLayerCanvases([layer, { canvas: canvas() }]);
  const all = [layer.canvas, layer.masks[0].canvas, layer._adjCache, layer.inpaintSource.ai, layer.inpaintSource.base, layer.inpaintSource.mask];
  assert.deepEqual(all.map(item => item.width + item.height), [0, 0, 0, 0, 0, 0]);
});
