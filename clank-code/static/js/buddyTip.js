// Keep the tip in the body portal so moving or hiding Buddy never dismisses it.
import { topPortalZ } from './toolWindowZOrder.js';

export function placeProductTip(tip, fallback) {
  let anchor = null;
  const moved = new MutationObserver(place);
  function place() {
    if (!tip.isConnected) { stop(); return; }
    const next = document.querySelector('body > .bound-buddy:not(.openclank-annotator)');
    if (next !== anchor) {
      moved.disconnect();
      anchor = next;
      if (anchor) moved.observe(anchor, {attributes:true, attributeFilter:['style', 'class']});
    }
    const bounds = anchor?.getBoundingClientRect();
    const zoom = tip.currentCSSZoom || 1;
    const width = tip.offsetWidth * zoom, height = tip.offsetHeight * zoom;
    const pad = 8, gap = 12;
    let left, top;
    if (bounds?.width && bounds.height) {
      const right = bounds.right + gap + width <= innerWidth - pad;
      tip.dataset.buddySide = right ? 'right' : 'left';
      left = right ? bounds.right + gap : bounds.left - width - gap;
      top = bounds.top + (bounds.height - height) / 2;
    } else {
      delete tip.dataset.buddySide;
      ({left, top} = fallback(width, height));
    }
    left = Math.max(pad, Math.min(left, innerWidth - width - pad));
    top = Math.max(pad, Math.min(top, innerHeight - height - pad));
    if (tip.dataset.buddySide) {
      const arrow = (bounds.top + bounds.height / 2 - top) / zoom;
      tip.style.setProperty('--buddy-tip-arrow', Math.max(8, Math.min(arrow, tip.offsetHeight - 8)) + 'px');
    }
    tip.style.left = left / zoom + 'px';
    tip.style.top = top / zoom + 'px';
    tip.style.zIndex = topPortalZ();
  }
  // Buddy is mounted/removed as a direct child of the body on preference changes.
  const mounts = new MutationObserver(records => {
    if (!tip.isConnected || records.some(record => [...record.addedNodes, ...record.removedNodes]
      .some(node => node.matches?.('.bound-buddy')))) place();
  });
  function stop() {
    moved.disconnect();
    mounts.disconnect();
    resized.disconnect();
    window.removeEventListener('resize', place);
  }
  const resized = new ResizeObserver(place);
  resized.observe(tip);
  mounts.observe(document.body, {childList:true});
  window.addEventListener('resize', place);
  place();
  return stop;
}
