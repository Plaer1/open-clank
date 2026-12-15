// S25 LCARS renderer — historical Radar Ripples conversions live in workspace tools;
// Composition: asymmetric rounded elbow
// rails near the margins, segmented bars, small status tiles and coordinated
// pulses/stepped scans. Center stays open for readable applets. No concentric
// rings. Palette is theme-relative (gold/blue in Clanker) with low-alpha
// cyan/lilac secondary detail. Reduced motion is composed static art.
import { LCARS_SCANNER_CONTROLS, createLcarsScanner } from '../lcars-scanner.js';
import { createLcarsStatusSweep } from '../lcars-status-sweep.js';
import { CLANKER_ADVANCED_SETTINGS, getBackgroundEffectControlValue } from './controls.js';
import { clankerNoise } from './shared.js';

const LCARS_VISUAL_MODE_CONTROL = {
  key: 'visualMode', label: 'Mode', type: 'select', default: 'classic',
  options: [
    { value: 'classic', label: 'Classic' },
    { value: 'status-sweep', label: 'Status Sweep' },
  ],
};
const LCARS_STATUS_SWEEP_CONTROLS = [
  {
    key: 'statusSweepSpeed', label: 'Sweep speed', min: 25, max: 400, step: 5,
    default: 100, unit: '%', advanced: true,
    showWhen: { key: 'visualMode', value: '__legacy__' },
  },
  {
    key: 'statusSweepDirection', label: 'Sweep direction', type: 'select', default: 'ltr',
    options: [
      { value: 'ltr', label: 'Left to right' },
      { value: 'rtl', label: 'Right to left' },
    ],
    advanced: true,
    showWhen: { key: 'visualMode', value: 'status-sweep' },
  },
];
const LCARS_IMMEDIATE_CONTROL_KEYS = new Set(['mode', 'sweepStyle', 'scanSpeed']);
const LCARS_SHARED_SWEEP_KEYS = new Set(['mode', 'sweepStyle', 'scanSpeed', 'beamWidth', 'scanRange', 'sweepBrightness', 'gridDetail']);
export const controls = [
  LCARS_VISUAL_MODE_CONTROL,
  CLANKER_ADVANCED_SETTINGS,
  ...LCARS_SCANNER_CONTROLS.map(control => ({
    ...control,
    advanced: !LCARS_IMMEDIATE_CONTROL_KEYS.has(control.key),
    ...(LCARS_SHARED_SWEEP_KEYS.has(control.key) ? {} : { showWhen: { key: 'visualMode', value: 'classic' } }),
  })),
  ...LCARS_STATUS_SWEEP_CONTROLS,
];

/** 'status-sweep' or 'classic': the two renderers behind the one pattern id. */
export function variant() {
  return getBackgroundEffectControlValue('clanker-lcars', 'visualMode', 'classic') === 'status-sweep' ? 'status-sweep' : 'classic';
}

const STATUS_SWEEP_CLASS = 'bg-mode-lcars-status-sweep';

/** Keep the body's Status Sweep state in step with the pattern and its mode control. */
export function sync(active) {
  const statusSweep = active && variant() === 'status-sweep';
  document.body.classList.toggle(STATUS_SWEEP_CLASS, statusSweep);
  if (!statusSweep) {
    document.body.classList.remove('bg-lcars-sweep-canvas-ready');
    document.body.style.removeProperty('--clanker-lcars-sweep-duration');
    document.body.style.removeProperty('--clanker-lcars-sweep-direction');
  }
}

export function create() {
  if (variant() === 'status-sweep') {
    return {
      variant: 'status-sweep',
      build:() => createLcarsStatusSweep(), resizeScene:() => {},
      draw:(ctx, frame) => {
        const controls = {};
        for (const key of LCARS_SHARED_SWEEP_KEYS) controls[key] = getBackgroundEffectControlValue('clanker-lcars', key);
        controls.statusSweepDirection = getBackgroundEffectControlValue('clanker-lcars', 'statusSweepDirection', 'ltr');
        frame.scene.draw(ctx, { ...frame, controls });
        document.body.classList.add('bg-lcars-sweep-canvas-ready');
      },
    };
  }
  return {
    variant: 'classic',
    build: ({ size, safeBounds }) => {
      const { left, top, right, bottom, width, height } = safeBounds;
      const scanner = createLcarsScanner();
      // Rail thickness tracks the margin inset so laptop/large/mobile all keep
      // a readable open center. Elbow radius is generous — the rounded outer
      // corner is the LCARS signature.
      const rail = Math.max(9, Math.min(26, safeBounds.inset * .82)) * Math.max(.65, size);
      const radius = rail * .92;
      // Asymmetric arm lengths: the top-left and bottom-right elbows are the
      // dominant frame; the opposite corners are quieter, shorter elbows.
      const armLongH = width * .30;
      const armLongV = height * .34;
      const armShortH = width * .17;
      const armShortV = height * .19;
      // Elbow = two capsules meeting at the outer corner (rounded on both).
      const elbows = [
        { x: left, y: top, dirX: 1, dirY: 1, armH: armLongH, armV: armLongV, colorIndex: 0, accentIndex: 1, primary: true },
        { x: right, y: bottom, dirX: -1, dirY: -1, armH: armLongH * .92, armV: armLongV * .86, colorIndex: 1, accentIndex: 0, primary: true },
        { x: right, y: top, dirX: -1, dirY: 1, armH: armShortH, armV: armShortV, colorIndex: 1, accentIndex: 0, primary: false },
        { x: left, y: bottom, dirX: 1, dirY: -1, armH: armShortH * .84, armV: armShortV * 1.08, colorIndex: 0, accentIndex: 1, primary: false },
      ].map(elbow => ({
        ...elbow,
        rail,
        radius,
        // Normalized capsule origins so draw() does not recompute sign cases.
        hx: elbow.dirX > 0 ? elbow.x : elbow.x - elbow.armH,
        hy: elbow.dirY > 0 ? elbow.y : elbow.y - rail,
        vx: elbow.dirX > 0 ? elbow.x : elbow.x - rail,
        vy: elbow.dirY > 0 ? elbow.y : elbow.y - elbow.armV,
      }));

      // Segmented bars sit just inside the long elbows. Gaps between segments
      // are the LCARS "discrete channel" look; pulses travel across them.
      const barGap = 4 * size;
      const barH = rail * .62;
      const makeBar = (y, x0, x1, seed, colorIndex) => {
        const segments = [];
        let cursor = x0;
        let index = 0;
        while (cursor < x1 - barH) {
          const noise = clankerNoise(seed + index * 17);
          const segW = Math.min(x1 - cursor, barH * (1.6 + noise * 3.4));
          segments.push({
            x: cursor,
            y,
            w: segW,
            h: barH,
            colorIndex: (colorIndex + index) % 6,
            // Per-segment alpha band keeps the bar low-contrast overall.
            alphaBand: .34 + (index % 3) * .1,
            // Pulse phase seed (0..1) — coordinated pulses share the bar clock.
            phase: clankerNoise(seed + index * 31 + 7),
          });
          cursor += segW + barGap;
          index += 1;
        }
        return { y, x0, x1, segments, seed, barH };
      };
      const bars = [
        makeBar(top + rail * 1.35, left + armLongH * .55, right - armShortH * 1.1, 11, 0),
        makeBar(bottom - rail * 1.35 - barH, left + armShortH * .7, right - armLongH * .48, 29, 1),
      ];

      // Small status tiles: rounded chips with a tiny level indicator. Placed
      // near the elbows, never in the center third of the composition.
      const tile = Math.max(10, rail * 1.15);
      const tiles = [
        { x: left + armLongH * .30, y: top + rail * 2.4, w: tile * 2.2, h: tile, colorIndex: 1, level: .62, phase: .12 },
        { x: left + armLongH * .30 + tile * 2.6, y: top + rail * 2.4, w: tile * 1.5, h: tile, colorIndex: 0, level: .38, phase: .58 },
        { x: right - armShortH * .55, y: bottom - rail * 2.4 - tile, w: tile * 1.9, h: tile, colorIndex: 1, level: .71, phase: .33 },
        { x: right - armShortH * .55, y: bottom - rail * 2.4 - tile * 2.3, w: tile * 1.3, h: tile, colorIndex: 0, level: .25, phase: .81 },
      ];

      // Quiet stepped scans: thin highlight strips that move in discrete steps
      // along a bar rather than sweeping continuously.
      const scans = bars.map((bar, index) => ({
        barIndex: index,
        stepCount: Math.max(6, bar.segments.length * 2),
        speed: 0.55 + index * 0.22,
        thickness: bar.barH * .38,
      }));

      return {
        elbows,
        bars,
        tiles,
        scans,
        rail,
        radius,
        barH,
        tile,
        safeBounds: { left, top, right, bottom, width, height },
        scanner,
        scannerState: scanner.state,
        scannerControls: {},
        motionTime: 0,
        motionLastTime: null,
      };
    },
    draw: (ctx, { time, reduced, scene, intensity, size, colors, outline }) => {
      const scannerControls = scene.scannerControls || (scene.scannerControls = {});
      for (const control of LCARS_SCANNER_CONTROLS) {
        scannerControls[control.key] = getBackgroundEffectControlValue(
          'clanker-lcars', control.key, control.default,
        );
      }
      // Existing rail pulses, tile breathing and stepped highlights share an
      // integrated clock with the scanner speed. Zero holds their exact phase;
      // changing speed therefore cannot recompute or jump the composition.
      const clockTime = Number.isFinite(Number(time)) ? Number(time) : 0;
      if (reduced) {
        scene.motionLastTime = null;
      } else {
        const elapsed = scene.motionLastTime == null ? 0 : Math.min(120, Math.max(0, clockTime - scene.motionLastTime));
        scene.motionLastTime = clockTime;
        scene.motionTime = (scene.motionTime || 0) + elapsed * (scannerControls.scanSpeed / 100);
      }
      // Reduced motion is a composed static art piece, pinned independently
      // from the paused interactive phase retained for a later resume.
      const renderTime = reduced ? 0 : (scene.motionTime || 0);
      const primary = colors[0];
      const accent = colors[1];
      const lilac = colors[5] || colors[1];
      // Low-alpha secondary cyan/lilac details. Cyan is the primary hue read
      // back at low alpha; lilac is the palette's lilac slot.
      const cyanDetail = primary;
      const drawCapsule = (x, y, w, h, r, color, alpha) => {
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, w, h, r);
        } else {
          // Ordinary fallback for engines without roundRect.
          ctx.rect(x, y, w, h);
        }
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fill();
      };

      // ── Elbow rails ──
      for (const elbow of scene.elbows) {
        const baseAlpha = intensity * (elbow.primary ? .30 : .20);
        const edgeAlpha = intensity * (elbow.primary ? .46 : .30);
        // Horizontal capsule arm.
        drawCapsule(elbow.hx, elbow.hy, elbow.armH, elbow.rail, elbow.rail / 2,
          colors[elbow.colorIndex], baseAlpha);
        // Vertical capsule arm.
        drawCapsule(elbow.vx, elbow.vy, elbow.rail, elbow.armV, elbow.rail / 2,
          colors[elbow.colorIndex], baseAlpha);
        // Inner accent stripe along the primary elbows (low-alpha gold/blue).
        if (elbow.primary) {
          const stripe = elbow.rail * .28;
          drawCapsule(
            elbow.dirX > 0 ? elbow.hx + elbow.rail * .5 : elbow.hx + elbow.rail * .5,
            elbow.dirY > 0 ? elbow.hy + elbow.rail - stripe : elbow.hy,
            Math.max(6, elbow.armH - elbow.rail * .5), stripe, stripe / 2,
            colors[elbow.accentIndex], edgeAlpha * .55,
          );
          drawCapsule(
            elbow.dirX > 0 ? elbow.vx + elbow.rail - stripe : elbow.vx,
            elbow.dirY > 0 ? elbow.vy + elbow.rail * .5 : elbow.vy + elbow.rail * .5,
            stripe, Math.max(6, elbow.armV - elbow.rail * .5), stripe / 2,
            colors[elbow.accentIndex], edgeAlpha * .55,
          );
        }
        // Low-alpha cyan/lilac detail caps at the arm ends (quiet secondary).
        const endR = elbow.rail * .5;
        ctx.beginPath();
        ctx.arc(
          elbow.dirX > 0 ? elbow.hx + elbow.armH - endR : elbow.hx + endR,
          elbow.hy + endR, endR * .62, 0, Math.PI * 2,
        );
        ctx.fillStyle = cyanDetail;
        ctx.globalAlpha = intensity * .16;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(
          elbow.vx + endR,
          elbow.dirY > 0 ? elbow.vy + elbow.armV - endR : elbow.vy + endR,
          endR * .62, 0, Math.PI * 2,
        );
        ctx.fillStyle = lilac;
        ctx.globalAlpha = intensity * .14;
        ctx.fill();
      }

      // ── Segmented bars + coordinated pulses ──
      // One shared pulse clock per bar so connected segments light in sequence
      // (coordinated pulses through connected segments, no expanding rings).
      const pulsePeriod = 5200;
      for (const bar of scene.bars) {
        for (const segment of bar.segments) {
          drawCapsule(segment.x, segment.y, segment.w, segment.h, segment.h / 2,
            colors[segment.colorIndex], intensity * segment.alphaBand * .62);
        }
        // Coordinated pulse: a phase-locked highlight stepping across segments.
        const clock = ((renderTime / pulsePeriod) + bar.seed * .017) % 1;
        const pulseIndex = Math.floor(clock * bar.segments.length);
        const pulseSegment = bar.segments[pulseIndex];
        if (pulseSegment) {
          drawCapsule(pulseSegment.x, pulseSegment.y, pulseSegment.w, pulseSegment.h,
            pulseSegment.h / 2, accent, intensity * .34);
          // Quiet low-alpha cyan wash on the pulse segment.
          drawCapsule(pulseSegment.x, pulseSegment.y, pulseSegment.w, pulseSegment.h,
            pulseSegment.h / 2, cyanDetail, intensity * .10);
        }
      }

      // ── Status tiles ──
      for (const tile of scene.tiles) {
        drawCapsule(tile.x, tile.y, tile.w, tile.h, tile.h * .32,
          colors[tile.colorIndex], intensity * .22);
        // Level indicator: a short bar inside the tile whose length is the
        // tile's designed level, with a gentle breathing highlight.
        const breathe = reduced ? 1 : 1 + Math.sin(renderTime / 2400 + tile.phase * Math.PI * 2) * .12;
        const levelW = (tile.w - tile.h * .55) * Math.max(.12, Math.min(1, tile.level * breathe));
        drawCapsule(
          tile.x + tile.h * .28,
          tile.y + tile.h * .34,
          levelW,
          tile.h * .32,
          tile.h * .16,
          colors[(tile.colorIndex + 1) % colors.length],
          intensity * .52,
        );
        // Low-alpha lilac tick at the tile's far edge.
        drawCapsule(
          tile.x + tile.w - tile.h * .38,
          tile.y + tile.h * .22,
          tile.h * .16,
          tile.h * .56,
          tile.h * .08,
          lilac,
          intensity * .18,
        );
      }

      // ── Quiet stepped scans ──
      // Discrete steps along the bar — not a continuous sweep. Each step is a
      // short highlight strip in a segment slot.
      for (const scan of scene.scans) {
        const bar = scene.bars[scan.barIndex];
        if (!bar || !bar.segments.length) continue;
        const step = reduced
          ? Math.floor(scan.stepCount * .38)
          : Math.floor((renderTime / 2800 * scan.speed) % scan.stepCount);
        const progress = step / scan.stepCount;
        const x = bar.x0 + (bar.x1 - bar.x0) * progress;
        const w = Math.min(bar.barH * 1.4, bar.x1 - x);
        if (w <= 0) continue;
        drawCapsule(x, bar.y + (bar.barH - scan.thickness) / 2, w, scan.thickness,
          scan.thickness / 2, cyanDetail, intensity * .20);
      }

      // Scanner state is bounded and lives inside this scene; theme.js keeps
      // the existing canvas/RAF owner while the helper draws the quiet band.
      if (scene.scanner?.draw) {
        scene.scanner.draw(ctx, {
          time: clockTime,
          reduced,
          bounds: scene.safeBounds,
          size,
          intensity,
          colors,
          controls: scannerControls,
        });
      }

      // Resting outline ticks at the elbow corners — quiet secondary structure.
      ctx.globalAlpha = intensity * .12;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1 * size;
      for (const elbow of scene.elbows) {
        const cx = elbow.dirX > 0 ? elbow.x + elbow.rail * .5 : elbow.x - elbow.rail * .5;
        const cy = elbow.dirY > 0 ? elbow.y + elbow.rail * .5 : elbow.y - elbow.rail * .5;
        ctx.beginPath();
        ctx.moveTo(cx - elbow.rail * .28, cy);
        ctx.lineTo(cx + elbow.rail * .28, cy);
        ctx.moveTo(cx, cy - elbow.rail * .28);
        ctx.lineTo(cx, cy + elbow.rail * .28);
        ctx.stroke();
      }
    },
  };
}
