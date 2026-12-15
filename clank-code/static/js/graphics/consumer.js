/**
 * Shared graphics consumer — accelerated and fallback backends behind one
 * lifecycle. Theme scenes, Graph and Imps mount through this surface so they
 * never branch on backend type and never own a second animation loop.
 *
 * Initialization failure and WebGL context loss both fall back to the ordinary
 * Canvas2D path with scene state intact and the same scene owner. Because a
 * canvas that has held a WebGL context cannot later yield a 2D context, the
 * fallback after loss replaces the canvas element while keeping the host
 * node, owner id and scene object unchanged. There is no retry loop.
 */

import { probeGraphicsCapability, watchContextLoss, BACKEND_WEBGL2, BACKEND_CANVAS2D } from './capability.js';
import { createCanvas2DBackend } from './backend-canvas2d.js';
import { createWebGL2Backend } from './backend-webgl2.js';
import { clampCanvasAllocation, createResourceBudget } from './resources.js';
import { releaseCanvas } from './surfaceBudget.js';
import { createGraphicsScene, createDrawBatch } from './scene-state.js';
import { createSceneOwner } from './scene-owner.js';

function defaultCreateCanvas(doc) {
  const source = doc || (typeof document !== 'undefined' ? document : null);
  if (!source || typeof source.createElement !== 'function') {
    return { width: 1, height: 1, style: {}, setAttribute() {}, remove() {}, getContext: () => null };
  }
  return source.createElement('canvas');
}

/**
 * @param {object} options
 * @param {HTMLElement} [options.mount] Host element. Required when a canvas is
 *   not supplied. The consumer does not own host DOM beyond its canvas.
 * @param {HTMLCanvasElement} [options.canvas] Existing canvas to adopt.
 * @param {string} [options.id] Canvas/owner id (generated when omitted).
 * @param {object} [options.scene] Existing scene state (created when omitted).
 * @param {(args:{backend:object, scene:object, batch:object, time:number, reduced:boolean})=>void} options.draw
 *   Consumer paint function. Must use the provided backend/batch only.
 * @param {(backend:object, rects:Array, lines:Array, circles:Array)=>boolean} [options.drawGeometry]
 *   Optional synchronous geometry submission for a consumer. Return false to use the backend's ordinary draw list.
 * @param {boolean} [options.allowWebGL2=true]
 * @param {boolean} [options.forceCanvas2D=false]
 * @param {'continuous'|'demand'} [options.renderMode='continuous'] Forwarded
 *   to the same scene owner, including after backend fallback.
 * @param {object} [options.ownerHost] Registry host (tests).
 * @param {object} [options.win] Window-like object (tests).
 * @param {object} [options.doc] Document-like object (tests).
 * @param {object} [options.createWebGL2] Injected GL factory (tests).
 * @param {(canvas:HTMLCanvasElement, previousCanvas:HTMLCanvasElement|null)=>void} [options.onCanvasChange]
 *   Receives a replacement canvas after a WebGL-to-Canvas2D handoff.
 * @param {()=>void} [options.onContextRestored] Called after a lost Canvas2D
 *   context came back blank, so the consumer can drop its own cached rasters.
 */
export function createGraphicsConsumer(options = {}) {
  const {
    mount = null,
    canvas: initialCanvas = null,
    id = `graphics-${Math.random().toString(36).slice(2, 10)}`,
    scene: initialScene = null,
    draw,
    allowWebGL2 = true,
    requireHardware = false,
    forceCanvas2D = false,
    renderMode = 'continuous',
    allocateCanvas = clampCanvasAllocation,
    maxFps = 0,
    pauseOnBlur = false,
    ownerHost = globalThis,
    win = typeof window !== 'undefined' ? window : globalThis,
    doc = typeof document !== 'undefined' ? document : null,
    createWebGL2 = null,
    onCanvasChange = null,
    directImages = false,
    onFrameComplete = null,
    onFrameError = null,
    drawGeometry = null,
    onContextRestored = null,
  } = options;

  if (typeof draw !== 'function') {
    throw new Error('graphics consumer requires a draw function');
  }
  if (!['continuous', 'demand'].includes(renderMode)) throw new Error('invalid graphics render mode');

  const scene = initialScene || createGraphicsScene({ id: `${id}-scene` });
  const batch = createDrawBatch();
  const budget = createResourceBudget({
    maxParticles: 4096,
    maxPaintCells: 20000,
  });

  let canvas = initialCanvas;
  if (!canvas && mount && typeof mount.appendChild === 'function') {
    canvas = defaultCreateCanvas(doc);
    if (canvas && canvas.style) {
      canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
    }
    if (canvas && typeof canvas.setAttribute === 'function') {
      canvas.setAttribute('aria-hidden', 'true');
      if (!canvas.dataset) canvas.dataset = {};
      canvas.dataset.graphicsSurface = id;
    }
    mount.appendChild(canvas);
    canvas.__graphicsOwned = true;
  }
  if (!canvas) throw new Error('graphics consumer requires a canvas or mount');

  let backend = null;
  let backendKind = null;
  let accelerated = false;
  let fallbackReason = null;
  let latestResize = null;
  let detachContextWatch = () => {};
  let disposed = false;
  let initialized = false;

  /**
   * Swap in a replacement canvas after WebGL taint (context loss or init
   * failure). DOM swap runs for caller-supplied canvases too — otherwise the
   * replacement is invisible and the tainted original stays mounted. Ownership
   * only gates dispose-time removal, not the swap itself.
   */
  function adoptCanvas(nextCanvas) {
    const previous = canvas;
    if (previous && previous !== nextCanvas && typeof nextCanvas.getContext === 'function') {
      // A fallback replacement must remain the same accessible/decorative
      // surface. Copy all DOM attributes, including class and aria/data hooks,
      // before swapping it into the host.
      if (previous.attributes && typeof nextCanvas.setAttribute === 'function') {
        for (const attribute of Array.from(previous.attributes)) {
          nextCanvas.setAttribute(attribute.name, attribute.value);
        }
      }
      // Preserve layout box from the old surface.
      if (nextCanvas.style && previous.style) {
        nextCanvas.style.cssText = previous.style.cssText;
      }
      // Carry backing-store size so the swap is not blank until the next resize.
      if (typeof previous.width === 'number' && previous.width > 0) {
        nextCanvas.width = previous.width;
      }
      if (typeof previous.height === 'number' && previous.height > 0) {
        nextCanvas.height = previous.height;
      }
      nextCanvas.id = previous.id || id;
      if (previous.parentNode && typeof previous.parentNode.replaceChild === 'function') {
        previous.parentNode.replaceChild(nextCanvas, previous);
      }
      // The replaced surface is never drawn again: free its backing store now.
      releaseCanvas(previous);
    }
    canvas = nextCanvas;
    // The replacement was created here, so this consumer owns it for dispose.
    canvas.__graphicsOwned = true;
    if (typeof onCanvasChange === 'function') {
      try { onCanvasChange(canvas, previous); } catch (_) { /* surface hooks cannot break fallback */ }
    }
  }

  function createBackendFor(currentCanvas, probe) {
    if (probe.backend === BACKEND_WEBGL2 && probe.webgl2) {
      try {
        const glBackend = createWebGL2Backend({
          canvas: currentCanvas,
          limits: probe.limits,
          gl: probe.webgl2,
          directImages,
        });
        return { backend: glBackend, kind: BACKEND_WEBGL2, accelerated: true, limits: probe.limits };
      } catch (error) {
        return {
          backend: null,
          kind: BACKEND_CANVAS2D,
          accelerated: false,
          limits: probe.limits,
          reason: `webgl2-init-failed:${error && error.message ? error.message : 'Error'}`,
        };
      }
    }
    return {
      backend: null,
      kind: BACKEND_CANVAS2D,
      accelerated: false,
      limits: probe.limits,
      reason: probe.reason || 'webgl2-unavailable',
    };
  }

  function installCanvas2D(currentCanvas, limits, reason) {
    if (backend && typeof backend.dispose === 'function') {
      try { backend.dispose(); } catch (_) { /* already gone */ }
    }
    detachContextWatch();
    detachContextWatch = () => {};
    // A canvas that previously hosted WebGL cannot yield a 2D context.
    let target = currentCanvas;
    try {
      const probe2d = currentCanvas.getContext && currentCanvas.getContext('2d');
      if (!probe2d) {
        target = defaultCreateCanvas(doc);
        adoptCanvas(target);
      }
    } catch (_) {
      target = defaultCreateCanvas(doc);
      adoptCanvas(target);
    }
    backend = createCanvas2DBackend({ canvas: target, limits: limits || {} });
    backendKind = BACKEND_CANVAS2D;
    accelerated = false;
    fallbackReason = reason || fallbackReason || 'canvas2d';
    // Context loss may replace a DPR-sized surface between paints. Reapply
    // the saved CSS/logical extent immediately so its first fallback frame
    // maps the whole viewport into the copied/clamped backing store.
    if (latestResize) {
      backend.resize(
        latestResize.allocation.width,
        latestResize.allocation.height,
        latestResize.allocation.dpr,
        latestResize.logicalExtent,
      );
    }
    // A restored 2D context is blank with default state, and the backend's
    // cached rasters may be blank too: a fresh backend on the same canvas
    // re-applies the size and transform, then the scene repaints. (Unlike
    // WebGL, a 2D restore must not be asked for with preventDefault.)
    const restored = () => {
      if (disposed || canvas !== target) return;
      installCanvas2D(target, limits, fallbackReason);
      if (typeof onContextRestored === 'function') {
        try { onContextRestored(); } catch (_) { /* consumer caches cannot block the repaint */ }
      }
      owner.invalidate();
    };
    if (typeof target.addEventListener === 'function') {
      target.addEventListener('contextrestored', restored);
      detachContextWatch = () => target.removeEventListener('contextrestored', restored);
    }
    return backend;
  }

  function handleContextLost() {
    if (disposed) return;
    // State stays; drop only GPU resources and continue on the ordinary path.
    fallbackReason = 'webgl2-context-lost';
    const limits = (backend && backend.limits) || {};
    if (backend && typeof backend.dispose === 'function') {
      try { backend.markContextLost && backend.markContextLost(); } catch (_) { /* optional */ }
      try { backend.dispose(); } catch (_) { /* already gone */ }
    }
    backend = null;
    installCanvas2D(canvas, limits, 'webgl2-context-lost');
    owner.invalidate();
  }

  function initialize() {
    if (disposed || initialized) return backend;
    initialized = true;
    const probe = probeGraphicsCapability({
      canvas,
      allowWebGL2,
      requireHardware,
      forceCanvas2D,
      createWebGL2,
    });
    const created = createBackendFor(canvas, probe);
    if (created.backend) {
      backend = created.backend;
      backendKind = created.kind;
      accelerated = created.accelerated;
      fallbackReason = null;
      detachContextWatch = watchContextLoss(canvas, {
        onLost: handleContextLost,
        onRestored: () => {
          // Controlled recovery is opt-in later; never start a second owner.
        },
      });
    } else {
      installCanvas2D(canvas, created.limits, created.reason);
    }
    return backend;
  }

  const owner = createSceneOwner({
    maxFps,
    pauseOnBlur,
    id,
    renderMode,
    scene,
    host: ownerHost,
    win,
    doc,
    isAlive: () => !disposed,
    paint: (time, reduced) => {
      if (disposed || !backend) return;
      batch.clear();
      let committed=false;
      try {
        backend.beginFrame();
        // Full-frame transparent clear. Every consumer redraws its scene from
        // scratch; without this the previous frame accumulates (code rain
        // smears) and Canvas2D cadence probes see zero clears.
        backend.clear(0, 0, 0, 0);
        draw({ backend, scene, batch, time, reduced, budget });
        batch.flush(backend, drawGeometry);
        committed=true;
      } catch(error) {
        onFrameError?.();
        throw error;
      } finally {
        try { backend.endFrame(); } catch(error) { committed=false;onFrameError?.();throw error; }
        if(committed)onFrameComplete?.({backend:backendKind});
      }
    },
  });

  initialize();
  owner.start();

  return {
    id,
    scene,
    batch,
    budget,
    owner,
    get canvas() { return canvas; },
    get backend() { return backend; },
    get backendKind() { return backendKind; },
    get accelerated() { return accelerated; },
    get fallbackReason() { return fallbackReason; },
    get disposed() { return disposed; },

    /** Resize/DPR via capability-clamped allocation. */
    resize(cssWidth, cssHeight, dpr = 1) {
      if (disposed) return null;
      const limits = (backend && backend.limits) || {};
      const logicalExtent = {
        width: Math.max(1, Number(cssWidth) || 1),
        height: Math.max(1, Number(cssHeight) || 1),
      };
      const allocation = allocateCanvas(logicalExtent.width, logicalExtent.height, dpr, limits);
      latestResize = { allocation, logicalExtent };
      scene.resize(logicalExtent.width, logicalExtent.height, allocation.dpr);
      if (backend && typeof backend.resize === 'function') {
        backend.resize(allocation.width, allocation.height, allocation.dpr, logicalExtent);
      }
      owner.invalidate();
      return allocation;
    },

    /** UI-only / data update — never a topology reset (T08–T10). */
    update(patch) {
      if (disposed) return false;
      const changed = scene.update(patch);
      owner.invalidate();
      return changed;
    },

    invalidate() {
      if (disposed) return false;
      scene.invalidate();
      owner.invalidate();
      return true;
    },

    suspend() {
      if (disposed) return false;
      owner.suspend();
      return true;
    },

    resume() {
      if (disposed) return false;
      owner.resume();
      return true;
    },

    /**
     * Tear down the consumer: cancel the single owner, dispose the backend
     * (GPU resources only) and drop the scene if this consumer created it.
     */
    dispose({ disposeScene = initialScene == null } = {}) {
      if (disposed) return;
      disposed = true;
      owner.dispose();
      detachContextWatch();
      detachContextWatch = () => {};
      if (backend && typeof backend.dispose === 'function') {
        try { backend.dispose(); } catch (_) { /* context already lost */ }
      }
      backend = null;
      budget.reset();
      batch.clear();
      if (disposeScene && scene && typeof scene.dispose === 'function') scene.dispose();
      if (canvas && canvas.__graphicsOwned && typeof canvas.remove === 'function') {
        try { canvas.remove(); } catch (_) { /* host already gone */ }
      }
    },
  };
}
