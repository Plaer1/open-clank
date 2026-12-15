// The one mount for every registered background (graphics/backgrounds/registry.js).
// It owns the canvas, the window's single background owner slot, resize
// handling and teardown; frames, visibility and reduced motion come from the
// shared scene owner. A renderer only describes its scene:
//
//   renderer = entry.create(entry)
//     build(frame) -> scene       frame: width, height, dpr, safeBounds, intensity, size, outline, colors
//     draw(ctx, frame)            frame adds: time (ms of animation, 0 when reduced),
//                                 delta (clamped ms since the previous paint), reduced, scene
//     sceneKey?() -> string       control values that change topology; a new key rebuilds the scene
//     resizeScene?(scene, w, h)   keep one scene across resizes instead of rebuilding
//     releaseScene?(scene)        free renderer-owned resources when a scene is replaced or torn down
//     palette?: 'theme'           one effect color outside the Clanker themes (default: full palette)
//     variant?: string            recorded on the canvas; applyBgPattern remounts when it changes
//     surface?: 'graphics'        draw(batch, frame) through the graphics consumer (WebGL2 or Canvas2D
//                                 batch backend); frame.scene is the consumer's scene state and draw
//                                 returns the object to expose as canvas.__backgroundScene
//     prepare?({invalidate, isDisposed}) -> cleanup    optional asynchronous setup (graphics surface)
//     contextRestored?(scene)     drop canvas-backed caches after a lost 2D context came back (graphics
//                                 surface; a Canvas2D mount rebuilds its scene through releaseScene/build)
import { createSceneOwner, MAX_FRAME_STEP_MS } from './scene-owner.js';
import { createGraphicsConsumer } from './consumer.js';
import { artworkCanvasAllocation } from './resources.js';
import { SURFACE_CLASSES, releaseCanvas, surfaceBackingScale } from './surfaceBudget.js';

// The backing-store scale a full-viewport layer may use, per surface class
// (surfaceBudget.js SURFACE_CLASSES). CSS coordinates stay in viewport units
// even on ultrawide and Retina screens.
export const BACKGROUND_SURFACE_BUDGETS = Object.freeze(Object.fromEntries(Object.keys(SURFACE_CLASSES).map(
  name => [name, (width, height, pixelRatio) => surfaceBackingScale(name, width, height, pixelRatio)])));

// A burst of window resize events becomes one geometry update, this long after the last event.
const RESIZE_SETTLE_MS = 96;

// ── Effect configuration read from the theme's custom properties ──

const effectConfigCache = new Map();
let fullPaletteTheme = false;

/** Renderer-private derived style (keyed by pattern id) lives beside the shared config. */
export const backgroundEffectCache = effectConfigCache;
export function clearBackgroundEffectConfig() { effectConfigCache.clear(); }
export function setBackgroundPaletteFull(enabled) { fullPaletteTheme = !!enabled; effectConfigCache.clear(); }
export function backgroundPaletteIsFull() { return fullPaletteTheme; }

export function readBackgroundEffectConfig(fullPalette = false) {
  if (effectConfigCache.has(fullPalette)) return effectConfigCache.get(fullPalette);
  const styles = getComputedStyle(document.body);
  const color = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
  const rawIntensity = parseFloat(styles.getPropertyValue('--bg-effect-intensity'));
  const effectColor = color('--bg-effect-color', color('--fg', '#62C7E8'));
  const clankerColors = [
    effectColor,
    color('--clanker-gold', '#F6BE48'),
    color('--clanker-lime', '#A8DE53'),
    color('--clanker-pink', '#ED6AB0'),
    color('--clanker-coral', '#FF776E'),
    color('--clanker-lilac', '#B7A7E8'),
  ];
  const config = {
    intensity: Number.isFinite(rawIntensity) ? Math.max(0, Math.min(1, rawIntensity)) : 0.64,
    size: parseFloat(styles.getPropertyValue('--bg-effect-size')) || 1,
    outline: color('--clanker-outline', '#0E0F12'),
    colors: (fullPalette || fullPaletteTheme) ? clankerColors : clankerColors.map(() => effectColor),
  };
  effectConfigCache.set(fullPalette, config);
  return config;
}

// ── The single background owner of a window ──

// Duplicate module URLs get separate scopes; keep canvas ownership shared.
const BACKGROUND_OWNER_KEY = '__openClankBackgroundOwner';

function adoptBackgroundOwner(dispose, repaint, entry, renderer, frames) {
  const previous = window[BACKGROUND_OWNER_KEY];
  if (previous && previous !== dispose) previous();
  dispose.repaint = repaint;
  dispose.pattern = entry.id;
  dispose.variant = renderer.variant || '';
  dispose.frames = frames;
  window[BACKGROUND_OWNER_KEY] = dispose;
}

function releaseBackgroundOwner(dispose) {
  if (window[BACKGROUND_OWNER_KEY] !== dispose) return;
  window[BACKGROUND_OWNER_KEY] = null;
  document.body.classList.remove('background-effect-host');
}

/** The live background's dispose function (with .pattern, .variant, .repaint), or null. */
export function activeBackground() {
  return (typeof window !== 'undefined' && window[BACKGROUND_OWNER_KEY]) || null;
}

export function disposeBackground() {
  window[BACKGROUND_OWNER_KEY]?.();
  document.body.classList.remove('background-effect-host');
}

// T10: under reduced motion the frame loop is intentionally stopped, so a style
// change would otherwise leave a stale painted frame. Ask the active background
// to paint exactly one frame.
export function invalidateBackground() {
  if (typeof window !== 'undefined') window[BACKGROUND_OWNER_KEY]?.repaint?.();
}

// Dropping a DOM node alone can retain its raster and scene until browser GC.
export function retireBackgroundSurface(surface) {
  if (!surface) return;
  surface.remove();
  releaseCanvas(surface);
  delete surface.__backgroundScene;
  delete surface.__backgroundStaticCanvas;
  delete surface.__backgroundPaint;
  delete surface.__requestBackgroundRepaint;
  delete surface.__disposeEffect;
}

// ── Mount ──

export function mountBackground(entry, renderer) {
  if (document.getElementById(entry.canvasId)) return;
  // Keep the selected scene on the persistent shell, outside the chat pane so
  // minimize, pop-out and chat layout changes cannot hide or clip the owner.
  const host = document.body;
  const canvas = document.createElement('canvas');
  canvas.id = entry.canvasId;
  canvas.style.cssText = `position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:${entry.layer};`;
  // Decorative: hidden from assistive technology.
  canvas.setAttribute('aria-hidden', 'true');
  // A negative canvas in the isolated body host stays over the page
  // background and behind shell and applet surfaces.
  if (entry.layer < 0) host.classList.add('background-effect-host');
  host.prepend(canvas);
  if (renderer.variant) canvas.dataset.backgroundVariant = renderer.variant;
  if (renderer.surface === 'graphics') mountGraphicsSurface(entry, renderer, canvas);
  else mountCanvas2d(entry, renderer, canvas);
}

function releaseScene(renderer, scene) {
  if (!scene) return;
  scene.themeEmojiLoadController?.abort();
  renderer.releaseScene?.(scene);
  retireBackgroundSurface(scene.staticCanvas);
}

function mountCanvas2d(entry, renderer, canvas) {
  const frames = { count: 0 };
  // One synchronized visible Canvas2D, cleared and painted once inside the
  // shared frame callback.
  const ctx = canvas.getContext('2d');
  if (!ctx) { canvas.remove(); return; }
  const backingScale = BACKGROUND_SURFACE_BUDGETS[entry.surfaceBudget] || BACKGROUND_SURFACE_BUDGETS.standard;
  const fullPalette = renderer.palette !== 'theme';
  const { resizeScene = null } = renderer;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let scene = null;
  let sceneKey = '';
  let elapsed = 0;
  let lastPaintTime = null;
  let resizeAt = 0;
  let contextLost = false;
  let disposed = false;
  let geometry = '';
  let geometryDirty = true;

  function resize() {
    const nextWidth = Math.max(1, window.innerWidth);
    const nextHeight = Math.max(1, window.innerHeight);
    const nextDpr = backingScale(nextWidth, nextHeight, window.devicePixelRatio);
    const geometryChanged = width !== nextWidth || height !== nextHeight || dpr !== nextDpr;
    width = nextWidth;
    height = nextHeight;
    dpr = nextDpr;
    if (geometryChanged) {
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!resizeScene) sceneKey = '';
    }
    if (scene && resizeScene) resizeScene(scene, width, height);
  }

  function updateGeometry() {
    if (!geometryDirty) return;
    geometryDirty = false;
    const key = [window.innerWidth, window.innerHeight, window.devicePixelRatio].join('/');
    if (geometry === key) return;
    geometry = key;
    resize();
  }

  // `delta` comes from the frame clock. The diagnostics seam calls paint with
  // a time only; then the step is derived from the previous call.
  function paint(time, reduced, delta) {
    const step = reduced ? 0 : delta ?? (lastPaintTime == null ? 0
      : Math.min(MAX_FRAME_STEP_MS, Math.max(0, time - lastPaintTime)));
    lastPaintTime = time;
    const config = readBackgroundEffectConfig(fullPalette);
    // Scene geometry follows the existing lifecycle: rebuild only when the
    // viewport or topology changes. Palette/intensity updates retain the
    // same scene and trajectories.
    const safeBounds = { inset: 0, left: 0, top: 0, right: width, bottom: height, width, height };
    const controlSceneKey = typeof renderer.sceneKey === 'function' ? renderer.sceneKey() : '';
    // Particle lifecycles can retain their population while canvas geometry
    // settles; other effects keep the existing topology rebuild behavior.
    const nextSceneKey = resizeScene ? `retained:${controlSceneKey}`
      : `${width}:${height}:${config.size}:${safeBounds.inset}:${controlSceneKey}`;
    if (sceneKey !== nextSceneKey) {
      releaseScene(renderer, scene);
      scene = renderer.build({ width, height, safeBounds, dpr, ...config });
      // Display cached artwork below the moving layer in the same stacking
      // context. It has no animation owner and survives style-only updates.
      if (scene.staticCanvas) {
        scene.staticCanvas.style.cssText = canvas.style.cssText;
        scene.staticCanvas.setAttribute('aria-hidden', 'true');
        canvas.before(scene.staticCanvas);
      }
      canvas.__backgroundStaticCanvas = scene?.staticCanvas || null;
      sceneKey = nextSceneKey;
    }
    // Test and diagnostics seam: expose the current immutable geometry plus
    // mutable animation state without creating a second owner or render loop.
    canvas.__backgroundScene = scene;
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    renderer.draw(ctx, { width, height, time, delta: step, reduced, scene, safeBounds, ...config });
    ctx.restore();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.setLineDash([]);
  }

  // A burst of resize events is coalesced on the owner's own frame ticket: no
  // private timer, nothing scheduled in a hidden tab. Resizing clears the
  // canvas, so the geometry is applied in the first paint after the burst.
  function onResize() {
    if (scene && resizeScene) scene.driftResizePending = true;
    resizeAt = performance.now();
    owner.invalidate();
  }

  function settleResize(reduced) {
    if (!resizeAt) return;
    if (performance.now() - resizeAt >= RESIZE_SETTLE_MS) {
      resizeAt = 0;
      geometryDirty = true;
      if (scene && resizeScene) scene.driftResizePending = false;
    } else if (reduced) {
      // Reduced motion keeps no loop: ask for the next frame until the burst has settled.
      owner.invalidate();
    }
  }

  // A lost 2D context comes back blank with default state, and the scene's own
  // sprite and layer canvases may be blank too: rebuild everything once.
  // (Unlike WebGL, the restore must not be asked for with preventDefault.)
  function onContextLost() { contextLost = true; }
  function onContextRestored() {
    contextLost = false;
    if (disposed) return;
    releaseScene(renderer, scene);
    scene = null;
    sceneKey = '';
    dpr = 0;
    geometry = '';
    geometryDirty = true;
    owner.invalidate();
  }

  const owner = createSceneOwner({
    id: canvas.id,
    maxFps: entry.frameBudget,
    isAlive() {
      if (canvas.isConnected && document.body.classList.contains(entry.bodyClass)) return true;
      dispose();
      return false;
    },
    scene: { advance(delta) { elapsed += delta; } },
    paint(time, reduced, ownerScene, delta) {
      if (contextLost) return;
      settleResize(reduced);
      updateGeometry();
      paint(reduced ? 0 : elapsed, reduced, delta);
      frames.count++;
    },
  });

  function dispose() {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('resize', onResize);
    canvas.removeEventListener('contextlost', onContextLost);
    canvas.removeEventListener('contextrestored', onContextRestored);
    owner.dispose();
    releaseScene(renderer, scene);
    scene?.emojiSprites?.clear();
    scene?.paintField?.clear();
    scene = null;
    retireBackgroundSurface(canvas);
    releaseBackgroundOwner(dispose);
  }

  adoptBackgroundOwner(dispose, () => owner.invalidate(), entry, renderer, frames);
  canvas.dataset.backgroundEffectCanvas = 'true';
  canvas.__disposeEffect = dispose;
  canvas.__requestBackgroundRepaint = () => owner.invalidate();
  // Diagnostics seam: the same scene build/read/draw path as the frame
  // callback without a second owner or loop; production callers never need it.
  canvas.__backgroundPaint = paint;
  window.addEventListener('resize', onResize);
  canvas.addEventListener('contextlost', onContextLost);
  canvas.addEventListener('contextrestored', onContextRestored);
  owner.start();
}

function mountGraphicsSurface(entry, renderer, canvas) {
  const frames = { count: 0 };
  // WebGL fallback may replace the DOM surface. Keep all lifecycle callbacks
  // pointed at the currently mounted canvas.
  let activeCanvas = canvas;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let disposed = false;
  let cleanup = null;
  // The consumer allocates through artworkCanvasAllocation, which applies the
  // class limits; this is the device pixel ratio it is asked for.
  const maxDpr = (SURFACE_CLASSES[entry.surfaceBudget] || SURFACE_CLASSES.artwork).maxDpr;
  function measure() {
    const nextWidth = Math.max(1, window.innerWidth);
    const nextHeight = Math.max(1, window.innerHeight);
    return { nextWidth, nextHeight, nextDpr: Math.min(window.devicePixelRatio || 1, maxDpr) };
  }

  // ONE scene owner via the graphics consumer (a duplicate loop flickers).
  // Reduced-motion owners paint during createGraphicsConsumer: keep the
  // callback valid before the returned consumer is assigned, then the resize
  // below requests the authoritative viewport-sized repaint.
  let consumer = null;
  consumer = createGraphicsConsumer({
    allocateCanvas: artworkCanvasAllocation,
    canvas,
    id: entry.canvasId,
    draw: ({ batch, scene, reduced }) => {
      if (!activeCanvas.isConnected || !document.body.classList.contains(entry.bodyClass)) return;
      const measured = measure();
      const geometryChanged = width !== measured.nextWidth || height !== measured.nextHeight || dpr !== measured.nextDpr;
      width = measured.nextWidth;
      height = measured.nextHeight;
      dpr = measured.nextDpr;
      if (geometryChanged && consumer) consumer.resize(width, height, dpr);
      // Diagnostics expose the one background surface and its one scene.
      activeCanvas.__backgroundScene = renderer.draw(batch, {
        width, height, dpr, time: scene.phase, reduced, scene, ...readBackgroundEffectConfig(true),
      });
    },
    allowWebGL2: true,
    requireHardware: true,
    onContextRestored: () => renderer.contextRestored?.(activeCanvas.__backgroundScene),
    maxFps: entry.frameBudget,
    onFrameComplete() { frames.count++; },
    win: window,
    doc: document,
    ownerHost: window,
    onCanvasChange: (nextCanvas, previousCanvas) => {
      activeCanvas = nextCanvas;
      // Attribute copying lives in the consumer. Preserve the diagnostics and
      // state hooks while a replacement occurs synchronously.
      if (previousCanvas) {
        for (const property of ['__backgroundScene', '__backgroundStaticCanvas']) {
          if (Object.prototype.hasOwnProperty.call(previousCanvas, property)) {
            nextCanvas[property] = previousCanvas[property];
          }
        }
      }
      installCanvasDiagnostics(nextCanvas);
    },
  });

  // A body class removed by other code must not leave the surface running.
  const bodyWatcher = new MutationObserver(() => {
    if (!document.body.classList.contains(entry.bodyClass)) dispose();
  });
  bodyWatcher.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  const handleWindowResize = () => { consumer.invalidate(); };
  window.addEventListener('resize', handleWindowResize, { passive: true });

  function dispose() {
    if (disposed) return;
    disposed = true;
    try { bodyWatcher.disconnect(); } catch (_) { /* already gone */ }
    window.removeEventListener('resize', handleWindowResize);
    releaseScene(renderer, activeCanvas.__backgroundScene);
    consumer.dispose();
    cleanup?.();
    cleanup = null;
    releaseBackgroundOwner(dispose);
    retireBackgroundSurface(activeCanvas);
  }

  adoptBackgroundOwner(dispose, () => consumer?.invalidate(), entry, renderer, frames);
  function installCanvasDiagnostics(target = activeCanvas) {
    target.dataset.backgroundEffectCanvas = 'true';
    target.__disposeEffect = dispose;
    target.__requestBackgroundRepaint = () => consumer?.invalidate();
    // One paint without a second loop. This remains valid if creation
    // synchronously falls back before the consumer has been assigned.
    target.__backgroundPaint = () => {
      const measured = measure();
      width = measured.nextWidth;
      height = measured.nextHeight;
      dpr = measured.nextDpr;
      if (consumer) {
        consumer.resize(width, height, dpr);
        consumer.invalidate();
      }
    };
  }
  installCanvasDiagnostics();

  const start = measure();
  width = start.nextWidth;
  height = start.nextHeight;
  dpr = start.nextDpr;
  consumer.resize(width, height, dpr);
  cleanup = renderer.prepare?.({ invalidate: () => consumer.invalidate(), isDisposed: () => disposed }) || null;
}
