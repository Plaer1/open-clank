// App-owned Graph/Files/Editor admission. Not browser-wide GPU/RSS accounting.
export const GRAPHICAL_SURFACE_LIMITS = Object.freeze({contexts:4, mediaBytes:32*1024*1024, regionBytes:16*1024*1024, images:64, imagePixels:1024*1024, canvasPixels:4*1024*1024, dpr:2});
export function createSurfaceBudget({contexts=GRAPHICAL_SURFACE_LIMITS.contexts, mediaBytes=GRAPHICAL_SURFACE_LIMITS.mediaBytes} = {}) {
  if (!Number.isSafeInteger(contexts) || contexts<1 || !Number.isSafeInteger(mediaBytes) || mediaBytes<0) throw new TypeError('Invalid graphics budget');
  const leases = new Map();
  let bytes=0;
  return {
    acquire(id) {
      if (typeof id!=='string'||!id||id.length>256||leases.has(id)||leases.size>=contexts) return null;
      const lease={bytes:0,released:false}; leases.set(id,lease);
      return {
        reserve(next) {
          if (lease.released||!Number.isSafeInteger(next)||next<0||next>GRAPHICAL_SURFACE_LIMITS.regionBytes||bytes-lease.bytes+next>mediaBytes) return false;
          bytes+=next-lease.bytes;lease.bytes=next;return true;
        },
        release() { if (lease.released) return; lease.released=true;bytes-=lease.bytes;leases.delete(id); },
      };
    },
    snapshot() { return {contexts:leases.size,mediaBytes:bytes,maxContexts:contexts,maxMediaBytes:mediaBytes}; },
  };
}
let browserBudget;
export function graphicalSurfaceBudget() { return browserBudget ||= createSurfaceBudget(); }

// Backing-store classes: how many device pixels a canvas that covers width x height CSS pixels may
// hold. One table for every caller, so a surface is bounded by its class and not by its call site.
//   maxPixels  pixels of one layer (4 bytes each)
//   maxSide    long side in device pixels
//   maxDpr     device pixels per CSS pixel
//   native     the surface may keep CSS resolution above maxPixels, up to this many pixels
//   layers     canvases of this size one owner may hold (drawn layer plus cached static layers)
//   sprites    pixels of cached sprite, glyph and tint rasters beside the layers
export const SURFACE_CLASSES = Object.freeze({
  // Full-viewport decoration: one 16 MiB RGBA surface per layer.
  standard: Object.freeze({maxPixels:4*1024*1024, maxSide:4096, maxDpr:2, layers:2, sprites:4*1024*1024}),
  // Repaints every pixel each frame: at most 1080p worth of pixels and 1.5x.
  hd: Object.freeze({maxPixels:1920*1080, maxSide:4096, maxDpr:1.5, layers:1, sprites:0}),
  // Soft vertical gradients: 2048 px on the long side is enough.
  streak: Object.freeze({maxPixels:4*1024*1024, maxSide:2048, maxDpr:2, layers:1, sprites:64*1024}),
  // Artwork keeps native CSS resolution through 4K (8M pixels, 32 MiB RGBA); smaller viewports may
  // spend up to 4M pixels on HiDPI detail.
  artwork: Object.freeze({maxPixels:4*1024*1024, native:8*1024*1024, maxSide:4096, maxDpr:2, layers:1, sprites:4*1024*1024}),
});

/** Pixels one layer of a class may hold for a surface of width x height CSS pixels. */
export function surfacePixelLimit(className, width, height) {
  const limits = SURFACE_CLASSES[className];
  if (!limits) throw new TypeError(`Unknown surface class ${className}`);
  return limits.native ? Math.min(limits.native, Math.max(limits.maxPixels, width * height)) : limits.maxPixels;
}

/** Device pixels per CSS pixel for a surface of this class; maxSide may be lowered by a device limit. */
export function surfaceBackingScale(className, width, height, pixelRatio, maxSide = Infinity) {
  const limits = SURFACE_CLASSES[className];
  if (!limits) throw new TypeError(`Unknown surface class ${className}`);
  return Math.min(pixelRatio || 1, limits.maxDpr, Math.min(limits.maxSide, maxSide) / Math.max(1, width, height),
    Math.sqrt(surfacePixelLimit(className, width, height) / Math.max(1, width * height)));
}

/** Release a canvas's backing store now. Dropping the last reference alone keeps it until collection. */
export function releaseCanvas(canvas) {
  if (!canvas) return;
  try { canvas.width = 0; canvas.height = 0; } catch (_) { /* transferred or detached */ }
}
