// Property-test helper: seeded generation, shrinking by halving, no dependency.
//
//   forAll({ seed: 1, runs: 200, generate: random => ({ w: random.int(1, 8000), ... }) },
//          value => { assert(...); });
//
// A generated value is a number, an array, or a plain object of those. When
// the property throws, each number is moved toward zero by a half, a quarter,
// an eighth ... of itself and each array loses a half, a quarter ... of its
// items, for as long as the property still throws; the error names the seed,
// the run and the smallest failing value.

export function randomSource(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const random = {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    float: (min, max) => min + next() * (max - min),
    pick: list => list[Math.floor(next() * list.length)],
    array: (length, item) => Array.from({ length }, () => item(random)),
  };
  return random;
}

// Smaller candidates for one value, most aggressive first.
function* shrinks(value) {
  if (typeof value === 'number') {
    if (value === 0 || !Number.isFinite(value)) return;
    // 0, then value minus a half, a quarter, an eighth ... of itself: taking
    // the first that still fails at least halves the distance to the boundary.
    yield 0;
    if (Number.isInteger(value)) { for (let step = Math.trunc(value / 2); step !== 0; step = Math.trunc(step / 2)) yield value - step; }
    else { yield Math.trunc(value); for (let step = value / 2, n = 0; n < 20; step /= 2, n++) yield value - step; }
  } else if (Array.isArray(value)) {
    for (let cut = Math.ceil(value.length / 2); cut >= 1; cut = Math.floor(cut / 2)) { yield value.slice(0, value.length - cut); yield value.slice(cut); }
    for (let i = 0; i < value.length; i++) for (const smaller of shrinks(value[i])) yield value.with(i, smaller);
  } else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) for (const smaller of shrinks(value[key])) yield { ...value, [key]: smaller };
  }
}

const failure = (property, value) => { try { property(value); return null; } catch (error) { return error; } };

export function shrink(value, property, accept = () => true) {
  let current = value, error = failure(property, value), steps = 0, progressed = true;
  while (progressed && steps < 10000) {
    progressed = false;
    for (const candidate of shrinks(current)) {
      if (!accept(candidate)) continue;
      const next = failure(property, candidate);
      if (next) { current = candidate; error = next; steps++; progressed = true; break; }
    }
  }
  return { value: current, error, steps };
}

// accept(value) keeps shrinking inside the generator's domain (for example
// "width is at least 1"); values it refuses are not tried.
export function forAll({ seed = 1, runs = 100, generate, accept = () => true }, property) {
  const random = randomSource(seed);
  for (let run = 0; run < runs; run++) {
    const value = generate(random);
    if (!failure(property, value)) continue;
    const smallest = shrink(value, property, accept);
    const error = new Error(`property failed (seed ${seed}, run ${run}); smallest failing value ${JSON.stringify(smallest.value)} after ${smallest.steps} shrink steps; first failing value ${JSON.stringify(value)}: ${smallest.error.message}`);
    error.counterexample = smallest.value;
    error.original = value;
    throw error;
  }
  return runs;
}
