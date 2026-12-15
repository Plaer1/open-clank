// Reviewed pixel-statistics goldens. A capture (PNG from context.screenshot)
// is reduced to a few statistics; a golden stores those with tolerances and a
// review mark. Byte-identical screenshots are not used: animated scenes and
// font rasterisation differ between runs while the statistics stay put.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// PNG as Chromium writes it: 8-bit RGB or RGBA, not interlaced.
export function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let offset = 8, width = 0, height = 0, channels = 0;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error(`unsupported PNG: depth ${body[8]}, colour type ${body[9]}, interlace ${body[12]}`);
    } else if (type === 'IDAT') data.push(body);
    offset += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = new Uint8Array(width * height * 3);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? line[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - upLeft);
        predicted = a <= b && a <= c ? left : b <= c ? up : upLeft;
      }
      line[x] = (line[x] + predicted) & 255;
    }
    for (let x = 0; x < width; x++) pixels.set(line.subarray(x * channels, x * channels + 3), (y * width + x) * 3);
    previous = line;
  }
  return { width, height, pixels };
}

const hex = (r, g, b) => `#${[r, g, b].map(value => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
const channelsOf = colour => [1, 3, 5].map(index => parseInt(colour.slice(index, index + 2), 16));
const distance = (a, b) => Math.max(...channelsOf(a).map((value, index) => Math.abs(value - channelsOf(b)[index])));

// ground: the single most common colour, exact.
// coverage: share of pixels that are not the ground colour.
// strength: mean distance from the ground colour (largest channel difference,
//   0..255) over all pixels; it moves with faint effects that coverage and
//   brightness barely register.
// tint: mean colour of the pixels that are not ground (the colour of the effect).
// edgeDensity: share of pixels whose brightness differs from the pixel to the
//   right or below by more than 2/255.
// meanLuminance: mean of 0.2126 R + 0.7152 G + 0.0722 B on the stored sRGB
//   values, 0..1 (a brightness figure, not linear-light luminance).
// dominant: the five most common colours after rounding each channel to 16
//   levels, with their shares; kept for the reviewer, not compared.
export function imageStatistics({ width, height, pixels }) {
  const total = width * height;
  const exact = new Map();
  const buckets = new Map();
  const luma = new Float32Array(total);
  let lumaSum = 0;
  for (let i = 0; i < total; i++) {
    const r = pixels[i * 3], g = pixels[i * 3 + 1], b = pixels[i * 3 + 2];
    luma[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    lumaSum += luma[i];
    const colour = r << 16 | g << 8 | b;
    exact.set(colour, (exact.get(colour) || 0) + 1);
    const key = (r >> 4) << 8 | (g >> 4) << 4 | (b >> 4);
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  const byCount = (a, b) => b[1] - a[1] || a[0] - b[0];
  const groundKey = [...exact].sort(byCount)[0][0];
  const ground = [groundKey >> 16, (groundKey >> 8) & 255, groundKey & 255];
  const dominant = [...buckets].sort(byCount).slice(0, 5).map(([key, count]) => ({
    colour: hex((key >> 8) * 17, ((key >> 4) & 15) * 17, (key & 15) * 17), share: Number((count / total).toFixed(4)) }));
  let covered = 0, edges = 0, deviation = 0;
  const tint = [0, 0, 0];
  for (let i = 0; i < total; i++) {
    const r = pixels[i * 3], g = pixels[i * 3 + 1], b = pixels[i * 3 + 2];
    const away = Math.max(Math.abs(r - ground[0]), Math.abs(g - ground[1]), Math.abs(b - ground[2]));
    if (away) { covered++; deviation += away; tint[0] += r; tint[1] += g; tint[2] += b; }
    const x = i % width;
    if ((x + 1 < width && Math.abs(luma[i] - luma[i + 1]) > 2 / 255) || (i + width < total && Math.abs(luma[i] - luma[i + width]) > 2 / 255)) edges++;
  }
  return { width, height, ground: hex(...ground), coverage: Number((covered / total).toFixed(5)), strength: Number((deviation / total).toFixed(4)),
    edgeDensity: Number((edges / total).toFixed(5)), meanLuminance: Number((lumaSum / total).toFixed(4)),
    tint: covered ? hex(tint[0] / covered, tint[1] / covered, tint[2] / covered) : null, dominant };
}

// A tolerance is three times the spread seen between the samples of a scene,
// or 30% of the value, or the floor below, whichever is largest. The floors
// matter only for values at or near zero.
export const TOLERANCE_FLOOR = { coverage: 0.0005, strength: 0.005, edgeDensity: 0.0005, meanLuminance: 0.01, groundDistance: 8, tintDistance: 16 };
const MEASURES = ['coverage', 'strength', 'edgeDensity', 'meanLuminance'];

// Mean statistics of several samples of one scene, with its tolerances.
export function goldenFrom(name, samples, capture = {}) {
  const mean = key => Number((samples.reduce((sum, sample) => sum + sample[key], 0) / samples.length).toFixed(5));
  const spread = key => Math.max(...samples.map(sample => sample[key])) - Math.min(...samples.map(sample => sample[key]));
  const tints = samples.map(sample => sample.tint).filter(Boolean);
  const tintSpread = tints.length ? Math.max(...tints.map(tint => distance(tint, tints[0]))) : 0;
  const statistics = { width: samples[0].width, height: samples[0].height, ground: samples[0].ground, tint: tints[0] || null, dominant: samples[0].dominant };
  const tolerances = { groundDistance: TOLERANCE_FLOOR.groundDistance, tintDistance: Math.max(TOLERANCE_FLOOR.tintDistance, 3 * tintSpread) };
  for (const key of MEASURES) {
    statistics[key] = mean(key);
    tolerances[key] = Number(Math.max(TOLERANCE_FLOOR[key], 3 * spread(key), key === 'meanLuminance' ? 0 : 0.3 * statistics[key]).toFixed(5));
  }
  return { name, reviewed: false, reviewNote: '', capture, statistics, tolerances };
}

// Returns the list of differences; empty means the capture matches. However
// wide a tolerance is, a measure may not fall below a quarter of its golden
// value: a pattern that has mostly gone is always a difference.
export function compareToGolden(golden, actual) {
  const { statistics: expected, tolerances } = golden;
  const problems = [];
  if (actual.width !== expected.width || actual.height !== expected.height) problems.push(`size ${actual.width}x${actual.height}, golden ${expected.width}x${expected.height}`);
  if (distance(actual.ground, expected.ground) > tolerances.groundDistance) problems.push(`ground colour ${actual.ground}, golden ${expected.ground} within ${tolerances.groundDistance}/255 per channel`);
  for (const key of MEASURES) {
    const low = key === 'meanLuminance' ? expected[key] - tolerances[key] : Math.max(expected[key] - tolerances[key], expected[key] / 4);
    if (actual[key] < low || actual[key] > expected[key] + tolerances[key]) problems.push(`${key} ${actual[key]}, golden ${expected[key]} +/- ${tolerances[key]}`);
  }
  if (expected.tint && actual.tint && distance(actual.tint, expected.tint) > tolerances.tintDistance) problems.push(`tint ${actual.tint}, golden ${expected.tint} within ${tolerances.tintDistance}/255 per channel`);
  return problems;
}

export const goldenPath = (directory, name) => path.join(directory, `${name.replace(/[^a-z0-9.-]+/gi, '_')}.json`);
export function writeGolden(directory, golden) {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(goldenPath(directory, golden.name), `${JSON.stringify(golden, null, 1)}\n`);
}
// A golden counts only after a person has looked at the capture and set
// "reviewed": true in its file; until then the check fails and says so.
export function checkGolden(directory, name, actual, { allowUnreviewed = false } = {}) {
  const file = goldenPath(directory, name);
  if (!fs.existsSync(file)) return [`no golden at ${file}`];
  const golden = JSON.parse(fs.readFileSync(file, 'utf8'));
  const problems = compareToGolden(golden, actual);
  if (golden.reviewed !== true && !allowUnreviewed) problems.push(`golden ${name} is not reviewed (set "reviewed": true in ${file} after looking at its capture)`);
  return problems;
}
