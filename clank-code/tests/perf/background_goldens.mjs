// node --test tests/perf/background_goldens.mjs   (from clank-code/)
// Every background pattern on Clanker Dark and Clanker Light at 1280x800,
// captured as the composited page and compared with its reviewed golden in
// tests/perf/goldens/backgrounds/.
//
// Environment:
//   PERF_STATIC_ROOT=<path>|preimage   tree to serve /static/ from (default: live tree)
//   PERF_GOLDEN_UPDATE=1               write goldens (reviewed: false) instead of checking
//   PERF_GOLDEN_CAPTURES=<dir>         also save one PNG per golden there, for the review
//   PERF_GOLDEN_ALLOW_UNREVIEWED=1     compare against goldens nobody has reviewed yet
//   PERF_GOLDEN_FILTER=<text>          only names containing the text
//   PERF_GOLDEN_PART=i/n               only the i-th of n equal pieces of the list
//
// Scenes are seeded (Math.random) but advance with real time, so a capture is
// never the same frame twice. Each golden is the mean of three captures 700 ms
// apart from two seeds, and its tolerances are three times the spread seen
// between those six captures, never below the floors in golden.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { withPerfBrowser, APP_ROOT, LIVE_STATIC, PREIMAGE_STATIC } from './harness.mjs';
import { decodePng, imageStatistics, goldenFrom, writeGolden, checkGolden, compareToGolden, goldenPath } from './golden.mjs';
import { partOf } from './run.mjs';
import { PATTERNS, THEMES, THEME_HTML, THEME_READY, applyBackground } from './scenarios/backgrounds.mjs';

const DIRECTORY = path.join(APP_ROOT, 'tests/perf/goldens/backgrounds');
const SEEDS = [20261206, 77];
const SETTLE_MS = 2500;
const env = process.env;
const staticRoot = env.PERF_STATIC_ROOT === 'preimage' ? PREIMAGE_STATIC : env.PERF_STATIC_ROOT ? path.resolve(env.PERF_STATIC_ROOT) : LIVE_STATIC;
const cells = partOf(THEMES.flatMap(theme => PATTERNS.map(pattern => ({ theme, pattern, name: `${theme}__${pattern}` })))
  .filter(cell => cell.name.includes(env.PERF_GOLDEN_FILTER || '')), env.PERF_GOLDEN_PART || '');

async function capture(seed, each) {
  await withPerfBrowser({ html: THEME_HTML, staticRoot, probe: { seed } }, async context => {
    for (const cell of cells) {
      await context.load({ width: 1280, height: 800 }, THEME_READY);
      await applyBackground(context, cell.theme, cell.pattern);
      await context.delay(SETTLE_MS);
      const samples = [];
      let first = null;
      for (let i = 0; i < 3; i++) {
        if (i) await context.delay(700);
        const png = await context.screenshot();
        first ||= png;
        samples.push(imageStatistics(decodePng(png)));
      }
      each(cell, samples, first);
    }
  });
}

test('background goldens', { timeout: 900000 }, async () => {
  assert(cells.length > 0, 'PERF_GOLDEN_FILTER matches no golden');
  if (env.PERF_GOLDEN_UPDATE === '1') {
    const all = new Map();
    for (const seed of SEEDS) {
      await capture(seed, (cell, samples, png) => {
        all.set(cell.name, [...(all.get(cell.name) || []), ...samples]);
        if (env.PERF_GOLDEN_CAPTURES && seed === SEEDS[0]) {
          fs.mkdirSync(env.PERF_GOLDEN_CAPTURES, { recursive: true });
          fs.writeFileSync(path.join(env.PERF_GOLDEN_CAPTURES, `${cell.name}.png`), png);
        }
      });
    }
    for (const cell of cells) {
      writeGolden(DIRECTORY, goldenFrom(cell.name, all.get(cell.name),
        { theme: cell.theme, pattern: cell.pattern, viewport: '1280x800', seeds: SEEDS, settleMs: SETTLE_MS, samplesPerSeed: 3, sampleGapMs: 700 }));
    }
    return;
  }
  const problems = [];
  await capture(SEEDS[0], (cell, samples) => {
    const mean = goldenFrom(cell.name, samples).statistics;
    for (const problem of checkGolden(DIRECTORY, cell.name, mean, { allowUnreviewed: env.PERF_GOLDEN_ALLOW_UNREVIEWED === '1' })) problems.push(`${cell.name}: ${problem}`);
  });
  assert.deepEqual(problems, []);
});

// These two draw nothing in the bare fixture page (their capture equals the
// page with no pattern, pixel for pixel), so their goldens only say "blank".
const BLANK_IN_FIXTURE = ['clanker-sweep', 'clanker-blueprint'];

// No browser: the stored goldens themselves. A golden that would also accept
// the page with no pattern guards nothing.
test('every pattern golden rejects the blank page of its theme', () => {
  const read = name => JSON.parse(fs.readFileSync(goldenPath(DIRECTORY, name), 'utf8'));
  for (const theme of THEMES) {
    const blank = read(`${theme}__none`).statistics;
    assert.equal(blank.coverage, 0, `${theme} with no pattern is one flat colour`);
    for (const pattern of PATTERNS.filter(name => name !== 'none')) {
      const problems = compareToGolden(read(`${theme}__${pattern}`), blank);
      if (BLANK_IN_FIXTURE.includes(pattern)) assert.deepEqual(problems, [], `${theme} / ${pattern} now draws something: take it off BLANK_IN_FIXTURE`);
      else assert(problems.some(problem => problem.startsWith('coverage')), `${theme} / ${pattern} golden accepts a blank page`);
    }
  }
});
