// Coordinates are CSS pixels. The background owner handles clearing, scaling and time.
import { releaseCanvas } from './surfaceBudget.js';
import { nativeEmojiSprite, releaseNativeSprites } from './drift-sprites.js';
const TAU = 2 * Math.PI;
const LEGACY_LIMIT = 240;
const LIMIT = 720;
const EMOJI = ['⭐', '✨', '🌟', '☄️', '💫', '🪐'];
const ASCII = ['*', '+', 'x', '#', '.', 'o'];
const DEFAULT_PALETTE = ['#ffc642', '#65d8ff', '#aee35b', '#ff7477', '#f477bd', '#bf9af1'];
const WHITE = ['#ffffff'];

// Periodic gradient noise sampled once. Adjacent rays sample the same field.
const NOISE = new Float32Array(512);
for (let i = 0; i < NOISE.length; i++) {
  const x = i / 16, j = Math.floor(x), t = x - j;
  const gradient = n => Math.sin((n % 32) * 91.37 + 7.1);
  const blend = t * t * t * (t * (t * 6 - 15) + 10);
  NOISE[i] = 2 * ((1 - blend) * t * gradient(j) + blend * (t - 1) * gradient(j + 1));
}
function noise(x) {
  const sample = x * 16, base = Math.floor(sample);
  return NOISE[base & 511] + (sample - base) * (NOISE[(base + 1) & 511] - NOISE[base & 511]);
}

const SATELLITES = 20;
const clamp01 = n => Math.min(1, Math.max(0, n));
const wrap = (n, period) => n - Math.floor(n / period) * period;

// Draw the distant light or accretion disk once. Both cache and scale independently
// of the moving particles; the only per-frame center draw is a small image.
function paintCore(canvas, hole, palette) {
  const ctx = canvas.getContext('2d');
  const unit = canvas.width / 2;
  const first = palette[0], last = palette[Math.min(2, palette.length - 1)];
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(unit, unit);
  ctx.scale(unit, unit);
  function halo(x, y, rx, ry, stops) {
    ctx.save();
    ctx.translate(x, y); ctx.scale(rx, ry);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const [t, color] of stops) grad.addColorStop(t, color);
    ctx.fillStyle = grad; ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  if (hole) {
    ctx.rotate(-.17);
    // A lensed back arc rises over the shadow; the near edge crosses in front.
    ctx.globalAlpha = .42;
    halo(0, 0, .95, .64, [[0,'transparent'],[.38,'transparent'],[.56,last],[.615,first],[1,'transparent']]);
    ctx.globalAlpha = 1;
    halo(0, 0, .42, .42, [[0,'#020205'],[.72,'#050509'],[.88,'#0b0b12'],[.92,last],[.94,'#fff'],[.955,first],[1,'transparent']]);
    ctx.globalAlpha = .65;
    halo(0, .065, .97, .155, [[0,first],[.3,last],[.56,first],[1,'transparent']]);
    ctx.globalAlpha = .92;
    halo(-.03, .059, .88, .029, [[0,'#fff'],[.29,first],[.57,last],[1,'transparent']]);
  } else {
    ctx.globalAlpha = .28;
    halo(0, 0, 1, 1, [[0,first],[.22,last],[.43,first],[1,'transparent']]);
    ctx.globalAlpha = .72;
    const flare = [[0,'#fff'],[.13,first],[1,'transparent']];
    halo(0, 0, .83, .038, flare);
    halo(0, 0, .031, .42, flare);
    ctx.globalAlpha = 1;
    halo(0, 0, .23, .23, [[0,'#fff'],[.14,'#fff'],[.32,first],[.59,last],[1,'transparent']]);
  }
  ctx.restore();
}

// Sections of a turning tube. Fixed mesh size independent of viewport, density
// and symmetry. Reuse the previous section to connect the longitudinal ribs.
function drawTunnel(ctx, time, span, aperture, colors, grid, opacity, previous, current) {
  const clock = time * .16, phase = wrap(clock, 1);
  ctx.lineWidth = 1.1;
  for (let ring = 0; ring < 12; ring++) {
    const z = (ring + phase) / 12;
    const radius = aperture + span * z * z;
    const spin = .35 * time + 2.8 * z;
    const cx = radius * .13 * Math.sin(time * .25 + z * 4);
    const cy = radius * .11 * Math.cos(time * .22 + z * 4);
    ctx.strokeStyle = colors[(12 + ring - (Math.floor(clock) % colors.length) + colors.length) % colors.length];
    ctx.globalAlpha = opacity * .37 * Math.min(1, z * 7, (1-z) * 10);
    ctx.beginPath();
    for (let i = 0; i < SATELLITES; i++) {
      const a = TAU * i / SATELLITES + spin;
      const r = radius * (1 + .12 * Math.cos(3 * a - spin) + .05 * Math.sin(5 * a + z));
      const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a) * .87;
      current[2*i] = x; current[2*i+1] = y;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    if (grid && ring > 0) {
      for (let i = 0; i < SATELLITES; i += 2) {
        ctx.moveTo(previous[2*i], previous[2*i+1]);
        ctx.lineTo(current[2*i], current[2*i+1]);
      }
    }
    ctx.stroke();
    [current, previous] = [previous, current];
  }
}

export function createStarfieldRenderer() {
  let seed = 0xa09f4c27;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const makeStar = () => ({
    phase: random(), angle: random(), rate: .08 + random() * .09,
    length: .042 + random() * .105, ink: Math.floor(random() * 6),
  });
  const stars = Array.from({length: LEGACY_LIMIT}, makeStar);
  // Draw times and positions are analytic so a suspended tab needs no simulation catch-up.
  const depthSeed = stars.map(() => random());
  while (stars.length < LIMIT) {
    stars.push(makeStar());
    depthSeed.push(random());
  }
  const tipSizes = new Float32Array(LIMIT);
  const glyphs = new Uint8Array(LIMIT);
  const emojiSprites = new Map(), asciiSprites = new Map();
  const points = new Float32Array(LIMIT * 8);
  const order = new Uint16Array(LIMIT), buckets = new Uint16Array(13), offsets = new Uint16Array(12);
  const groupOf = new Uint8Array(LIMIT);
  const cosines = new Float64Array(24), sines = new Float64Array(24);
  const previousRing = new Float32Array(SATELLITES * 2), currentRing = new Float32Array(SATELLITES * 2);
  let core, coreKey;

  // Free the cached center sprite; the next draw paints it again.
  drawStarfield.release = () => {
    releaseCanvas(core);
    releaseNativeSprites(emojiSprites);
    releaseNativeSprites(asciiSprites);
    core = null;
    coreKey = undefined;
  };
  return drawStarfield;
  function drawStarfield(ctx, width, height, time, settings, palette) {
    const { intensity, size, twist, noise: disturbance, symmetry, folds, center, colorMode } = settings;
    if (!(width > 0 && height > 0 && intensity > 0)) return;
    const colors = colorMode === 'white' ? WHITE : palette?.length ? palette : DEFAULT_PALETTE;
    const inks = Math.min(6, colors.length);
    const parallel = settings.projection === 'parallel';
    const mirrored = !parallel && symmetry === 'kaleidoscope';
    const sectors = parallel || symmetry === 'none' ? 1 : Math.min(12, Math.max(2, Math.round(folds)));
    const copies = mirrored ? 2 * sectors : sectors, wedge = TAU / copies;
    const scale = Math.min(width, height);
    const cx = width * (settings.centerX ?? .5), cy = height * (settings.centerY ?? .5);
    const hole = center === 'hole';
    const aperture = hole ? scale * .075 : scale * .006;
    const diag = Math.hypot(Math.max(cx, width-cx), Math.max(cy, height-cy));
    const span = diag * 1.03 - aperture;
    const baseCount = Math.min(LEGACY_LIMIT / 2, 60 + scale * .085 + intensity * 75);
    const rays = Math.max(1, Math.floor(baseCount * Math.min(6, settings.density ?? 2) / copies));
    const turn = twist * 2.1 + (settings.animateTwist ? .82 * Math.sin(time * .17) : 0);
    const flow = settings.animateNoise ? time * .23 : 0;
    const rotation = (settings.orientation ?? 0) * TAU / 360 + (settings.animateSymmetry && copies > 1 ? .36 * Math.sin(time * .16) : 0);
    const spread = settings.radialSpread ?? 1, length = settings.trailLength ?? 1;
    const sign = settings.direction === 'inward' ? -1 : 1;
    const heading = (settings.heading ?? 0) * TAU / 360;
    const tilt = (settings.flightTilt ?? 0) * TAU / 360;
    // Independent rotations leave a usable screen axis at the straight-ahead pole.
    const across = Math.cos(heading) * sign;
    const dx = across * Math.cos(tilt), dy = Math.sin(heading) * sign;
    const forward = across * Math.sin(tilt);
    const depthFlight = parallel && Math.abs(forward) > 1e-6;
    for (let k = 0; k < copies; k++) {
      const a = rotation + wedge * (mirrored && k % 2 ? k + 1 : k);
      cosines[k] = Math.cos(a); sines[k] = Math.sin(a);
    }
    let visible = 0;
    buckets.fill(0);
    for (let i = 0; i < rays; i++) {
      const star = stars[i];
      const phase = wrap(star.phase + sign * time * star.rate, 1);
      let depth = (parallel ? star.rate : phase) > (parallel ? .125 : .61) ? 1 : 0;
      let tipScale = 1;
      // The projected segments must each stay in one depth cycle. At either
      // boundary, taper the entire streak and tip before recycling the star.
      if (depthFlight) {
        // Project one common world-space flight direction. Recycle world lanes
        // outside the frustum; shifting a projected ray would move its focus.
        const incline = Math.abs(forward), near = 1 - .65*incline, far = 1 + .65*incline;
        const pace = star.rate * (star.rate > .125 ? 2.4 : 1.2);
        const z0 = near + depthSeed[i] * (far-near), dz = forward * pace * .9;
        const unwrapped = z0 - near - time*dz;
        const z = near + wrap(unwrapped, far-near);
        const firstPass = unwrapped >= 0 && unwrapped < far-near;
        const launchZ = firstPass ? z0 : dz > 0 ? far : near;
        const elapsed = firstPass ? time : (launchZ-z)/dz;
        const fade = clamp01(Math.min(z-near, far-z)/(.11*incline));
        if (fade < .012) continue;
        const laneSpeed = scale * pace;
        const duration = Math.min(star.length*3.2*length, (dz > 0 ? far-z : z-near)/Math.abs(dz));
        const vx = laneSpeed * dx, vy = laneSpeed * dy;
        const pad = .10*scale;
        const worldW = (2*Math.max(cx,width-cx) + 2*pad) * far;
        const worldH = (2*Math.max(cy,height-cy) + 2*pad) * far;
        // Spread starts across the view. For recycled stars use mid-flight
        // depth so receding and approaching populations have similar density.
        const distributionZ = firstPass ? z0 : 1;
        const x0 = (star.phase*(width+2*pad) - pad - cx)*distributionZ;
        const y0 = (star.angle*(height+2*pad) - pad - cy)*distributionZ;
        const worldX = wrap(x0 + elapsed*vx + worldW*.5, worldW) - worldW*.5;
        const worldY = wrap(y0 + elapsed*vy + worldH*.5, worldH) - worldH*.5;
        for (let j = 0; j < 4; j++) {
          const dt = duration * fade * (3-j)/3, perspective = 1/(z + dz*dt), p = visible*8 + j*2;
          points[p] = (worldX-vx*dt) * perspective;
          points[p+1] = (worldY-vy*dt) * perspective;
        }
        depth = z < 1 ? 1 : 0;
        tipScale = fade * Math.min(1.65, 1/z);
      } else if (parallel) {
        // Each lane wraps only beyond the visible rectangle, including the tail.
        const velocity = scale * star.rate * (depth ? 2.4 : 1.2);
        const tail = Math.max(1, velocity * star.length * 3.2 * length);
        const mx = Math.abs(dx) * tail + 2, my = Math.abs(dy) * tail + 2;
        const headX = wrap(star.phase * (width + 2*mx) + time * dx * velocity, width + 2*mx) - mx - cx;
        const headY = wrap(star.angle * (height + 2*my) + time * dy * velocity, height + 2*my) - my - cy;
        for (let j = 0; j < 4; j++) {
          const back = tail * (3-j) / 3, p = visible*8 + 2*j;
          points[p] = headX - dx * back; points[p+1] = headY - dy * back;
        }
      } else {
        const baseAngle = star.angle * wedge, latitude = star.angle * 7 + flow;
        for (let j = 0; j < 4; j++) {
          const z = clamp01(phase - sign * star.length * length * (3-j) / 3);
          const zz = z*z;
          // A horizon-crossing segment continues behind the shadow. Its tail
          // disappears before the star recycles, even on the longest trails.
          const rPhase = hole ? Math.max(0, z*(1+star.length*length) - star.length*length) : z;
          const radius = hole
            ? (aperture + span) * (spread === 1 ? rPhase*rPhase : Math.pow(rPhase, 2/spread))
            : aperture + span * (spread === 1 ? zz : Math.pow(z, 2/spread));
          let a = baseAngle + turn * zz;
          if (disturbance) a += disturbance * .53 * noise(latitude + z * 2.8);
          if (hole) a += 1.3 / (1 + 2.8 * (radius/aperture)**2);
          if (mirrored) a = wedge - Math.abs(wrap(a, 2*wedge) - wedge);
          const x = radius * Math.cos(a), y = radius * Math.sin(a);
          for (let k = 0; k < copies; k++) {
            const sy = mirrored && k % 2 ? -y : y, p = (visible+k)*8 + 2*j;
            points[p] = x*cosines[k] - sy*sines[k]; points[p+1] = x*sines[k] + sy*cosines[k];
          }
        }
      }
      if (hole && parallel) {
        const p = visible*8;
        // Pocket of capture in the plane of the sky. Detect passage on this
        // ray before lensing, retaining the tail up to the horizon crossing.
        const vx = points[p+6]-points[p], vy = points[p+7]-points[p+1];
        const dist = Math.hypot(vx,vy);
        let eaten = 0;
        for (let j = 0; j < 8; j += 2) {
          let x = points[p+j], y = points[p+j+1];
          if (sign < 0 && dist > .001) {
            const along = (x*vx + y*vy)/dist;
            const impact = (x*vy - y*vx)/dist;
            if (Math.abs(impact) < aperture && along >= 0) { x = y = 0; eaten++; }
          }
          const a = 1.3/(1 + 2.8*(x*x+y*y)/(aperture*aperture)), co = Math.cos(a), si = Math.sin(a);
          points[p+j] = x*co-y*si; points[p+j+1] = x*si+y*co;
        }
        if (eaten === 4) continue;
      }
      const group = depth * inks + star.ink % inks;
      for (let k = 0; k < copies; k++) {
        tipSizes[visible] = Math.min(1, tipScale);
        glyphs[visible] = i % ASCII.length;
        groupOf[visible++] = group;
      }
      buckets[group+1] += copies;
    }
    // Group once, instead of scanning every star again for each ink and segment.
    for (let i = 1; i <= 2*inks; i++) buckets[i] += buckets[i-1];
    offsets.set(buckets.subarray(0, 2*inks));
    for (let i = 0; i < visible; i++) order[offsets[groupOf[i]]++] = i * 8;

    ctx.save();
    ctx.translate(cx, cy);
    const opacity = Math.min(1, intensity);
    if (settings.tunnelBackground === 'grid' || settings.tunnelBackground === 'rings') {
      drawTunnel(ctx, sign*time, span, aperture, colors, settings.tunnelBackground === 'grid', opacity, previousRing, currentRing);
    }
    const radius = hole ? aperture * 2.5 : scale * .18;
    if (center !== 'stars') {
      const key = center + colors[0] + colors[Math.min(2, colors.length-1)];
      if (!core) {
        core = ctx.canvas.ownerDocument.createElement('canvas');
        core.width = core.height = 384;
      }
      if (key !== coreKey) { paintCore(core, hole, colors); coreKey = key; }
      ctx.globalAlpha = hole ? .7 + .3*opacity : .35 + .65*opacity;
      if (!hole) ctx.drawImage(core, -radius, -radius, radius*2, radius*2);
    }
    ctx.lineCap = 'round';
    const weight = Math.max(.25, size * (settings.thickness ?? 1));
    for (let depth = 0; depth < 2; depth++) {
      const stroke = (depth ? 1.85 : .85) * weight;
      const start = buckets[depth*inks], end = buckets[(depth+1)*inks];
      if (settings.light) {
        ctx.strokeStyle = '#272641'; ctx.lineWidth = stroke + 1.35; ctx.globalAlpha = opacity * .57;
        ctx.beginPath();
        for (let i = start; i < end; i++) {
          const p = order[i];
          ctx.moveTo(points[p], points[p+1]);
          for (let j = 2; j < 8; j += 2) ctx.lineTo(points[p+j], points[p+j+1]);
        }
        ctx.stroke();
      }
      for (let band = 0; band < 3; band++) {
        ctx.globalAlpha = opacity * (.42 + .23 * band);
        ctx.lineWidth = stroke * (.65 + .22 * band);
        for (let ink = 0; ink < inks; ink++) {
          const b = depth*inks + ink;
          if (buckets[b] === buckets[b+1]) continue;
          ctx.strokeStyle = colors[(ink + band) % colors.length];
          ctx.beginPath();
          for (let i = buckets[b]; i < buckets[b+1]; i++) {
            const p = order[i] + 2*band;
            ctx.moveTo(points[p], points[p+1]); ctx.lineTo(points[p+2], points[p+3]);
          }
          ctx.stroke();
        }
      }
      const headStyle = settings.headStyle;
      const tipDiameter = stroke * 1.08;
      if (headStyle === 'emoji' || headStyle === 'ascii') {
        const glyphSet = headStyle === 'emoji' ? EMOJI : ASCII;
        const sprites = headStyle === 'emoji' ? emojiSprites : asciiSprites;
        ctx.globalAlpha = opacity;
        for (let i = start; i < end; i++) {
          const index = order[i] / 8;
          const p = order[i] + 6;
          const diameter = tipDiameter * tipSizes[index];
          const side = diameter * 1.4;
          if (Math.abs(points[p] + cx - width / 2) > width / 2 + side ||
              Math.abs(points[p + 1] + cy - height / 2) > height / 2 + side) continue;
          const sprite = nativeEmojiSprite(sprites, glyphSet[glyphs[index]], 32);
          if (sprite) ctx.drawImage(sprite.image, points[p] - side / 2, points[p + 1] - side / 2, side, side);
        }
      } else if (settings.whiteTips !== false) {
        ctx.fillStyle = '#fff'; ctx.globalAlpha = opacity;
        ctx.beginPath();
        for (let i = start; i < end; i++) {
          const p = order[i] + 6;
          const head = tipDiameter * .5 * tipSizes[order[i]/8];
          ctx.moveTo(points[p]+head, points[p+1]); ctx.arc(points[p], points[p+1], head, 0, TAU);
        }
        ctx.fill();
      }
    }
    if (hole) {
      // Paint the opaque event horizon last so tips and trails vanish behind it.
      ctx.globalAlpha = 1;
      ctx.drawImage(core, -radius, -radius, radius*2, radius*2);
    }
    ctx.restore();
  };
}
