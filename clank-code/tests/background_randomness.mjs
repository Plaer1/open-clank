import test from 'node:test';
import assert from 'node:assert/strict';
import { pickThemeEmojiAssetId, sampleThemeEmojiCatalogueIds } from '../static/js/graphics/backgrounds/emoji-pool.js';
import { createJunctionRainScene } from '../static/js/graphics/junction-rain.js';
import { shuffleBackground } from '../static/js/graphics/backgrounds/shared.js';

test('rain drains a deck before reuse and avoids repeats across cycles', () => {
  const entries = Array.from({length: 64}, (_, i) => 'g:' + i);
  const pool = { type: 'unified', entries: entries.slice() };
  let last;
  for (let cycle = 0; cycle < 6; cycle++) {
    const draw = entries.map(() => pickThemeEmojiAssetId(pool));
    assert.notEqual(draw[0], last);
    assert.deepEqual(new Set(draw), new Set(entries));
    last = draw.at(-1);
  }
  assert.deepEqual(pool.entries, entries);
});

test('split selection honors both extremes, singleton and empty pools', () => {
  const pool = { type:'split', kitchen:['k'], google:['g'], likelihood:0 };
  assert.equal(pickThemeEmojiAssetId(pool), 'g');
  pool.likelihood = 1;
  assert.equal(pickThemeEmojiAssetId(pool), 'k');
  pool.kitchen = [];
  assert.equal(pickThemeEmojiAssetId(pool), 'g');
  pool.google = [];
  assert.equal(pickThemeEmojiAssetId(pool), null);
});

test('catalogue draws are bounded, unique and skip malformed entries', () => {
  const entries = Array.from({length: 50000}, (_, i) => ({id: String(i), kind: i%2 ? 'google' : 'kitchen'}));
  let reads = 0;
  const catalogue = new Proxy(entries, { get(a,k) { if (k !== 'length') reads++; return a[k]; } });
  assert.equal(new Set(sampleThemeEmojiCatalogueIds(catalogue,null,64)).size,64);
  assert.equal(reads,64);
  const filtered = sampleThemeEmojiCatalogueIds(entries,'google',32);
  assert.equal(new Set(filtered).size,32);
  assert.ok(filtered.every(id => Number(id)%2 === 1));
  assert.deepEqual(sampleThemeEmojiCatalogueIds([null,{}, {id:'a'}],null,5),['a']);
});

test('reduced variety can include the end of the character set', () => {
  const options = { width:100, height:100, mode:'emoji', emojiCharset:'abcd', controls:{charVariety:.5} };
  const scene = createJunctionRainScene({...options, random:() => 0});
  assert.deepEqual(scene.variety,['b','c']);
  assert.deepEqual(scene.charset,['a','b','c','d']);
  assert.deepEqual(shuffleBackground([1,2,3],()=>.9999), [1,2,3]);
});
