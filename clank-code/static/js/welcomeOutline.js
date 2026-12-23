// Outline the visible lines as one shape. The page background can animate
// independently without updating the outline.
export function mountWelcomeOutline(panel) {
  const path = panel?.querySelector('.welcome-outline path');
  if (!path) return;

  function draw() {
    frame = 0;
    if (panel.classList.contains('hidden')) return;
    const bounds = panel.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const scaleX = panel.offsetWidth / bounds.width;
    const scaleY = panel.offsetHeight / bounds.height;
    const rects = [];
    function add(rect, clip = rect) {
      const top = Math.max(rect.top, clip.top);
      const bottom = Math.min(rect.bottom, clip.bottom);
      if (rect.width && bottom > top) rects.push({
        left: (rect.left - bounds.left) * scaleX,
        right: (rect.right - bounds.left) * scaleX,
        top: (top - bounds.top) * scaleY + panel.scrollTop,
        bottom: (bottom - bounds.top) * scaleY + panel.scrollTop,
      });
    }
    for (const child of panel.children) {
      if (child === path.ownerSVGElement || !child.getClientRects().length) continue;
      const box = child.getBoundingClientRect();
      if (child.matches('.welcome-sub, .welcome-tip')) {
        const range = document.createRange();
        range.selectNodeContents(child);
        for (const rect of range.getClientRects()) add(rect, box);
      } else {
        add(box);
      }
    }
    const rows = [];
    for (const rect of rects.sort((a, b) => a.top - b.top)) {
      const last = rows.at(-1);
      if (last && rect.top < last.bottom - 1) {
        last.left = Math.min(last.left, rect.left);
        last.right = Math.max(last.right, rect.right);
        last.bottom = Math.max(last.bottom, rect.bottom);
      } else {
        rows.push(rect);
      }
    }
    if (!rows.length) {
      path.removeAttribute('d');
      return;
    }

    // Limit how quickly the outline narrows beside short lines. A long line
    // followed by a single word should taper instead of forming a sharp tab.
    const style = getComputedStyle(panel);
    const padX = Math.min(14, parseFloat(style.paddingLeft) - 2);
    const padY = Math.min(10, parseFloat(style.paddingTop) - 1);
    for (const row of rows) {
      row.left = Math.max(1, row.left - padX);
      row.right = Math.min(panel.clientWidth - 1, row.right + padX);
    }
    const reversed = [...rows].reverse();
    for (const bands of [rows, reversed]) {
      for (let i = 1; i < bands.length; i++) {
        const prev = bands[i - 1], row = bands[i];
        const gap = Math.max(0, row.top - prev.bottom, prev.top - row.bottom);
        const taper = 1.25 * (gap + (row.bottom - row.top) / 2);
        row.left = Math.min(row.left, prev.left + taper);
        row.right = Math.max(row.right, prev.right - taper);
      }
    }
    const first = rows[0], last = rows.at(-1);
    const commands = [`M ${first.left + padX} ${first.top - padY}`,
      `H ${first.right - padX} Q ${first.right} ${first.top - padY} ${first.right} ${first.top}`];
    function side(bands, edge, start, end, direction) {
      for (let i = 0; i < bands.length; i++) {
        const row = bands[i], next = bands[i + 1];
        const inset = Math.min(6, (row.bottom - row.top) / 3);
        const from = row[end] - (next ? direction * inset : 0);
        commands.push(`V ${from}`);
        if (next) {
          const to = next[start] + direction * Math.min(6, (next.bottom - next.top) / 3);
          const mid = (from + to) / 2;
          commands.push(`C ${row[edge]} ${mid} ${next[edge]} ${mid} ${next[edge]} ${to}`);
        }
      }
    }
    side(rows, 'right', 'top', 'bottom', 1);
    commands.push(`Q ${last.right} ${last.bottom + padY} ${last.right - padX} ${last.bottom + padY}`,
      `H ${last.left + padX} Q ${last.left} ${last.bottom + padY} ${last.left} ${last.bottom}`);
    side(reversed, 'left', 'bottom', 'top', -1);
    commands.push(`Q ${first.left} ${first.top - padY} ${first.left + padX} ${first.top - padY} Z`);
    path.setAttribute('d', commands.join(' '));
  }

  let frame = 0;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  const resize = new ResizeObserver(schedule);
  resize.observe(panel);
  for (const child of panel.children) {
    if (child !== path.ownerSVGElement) resize.observe(child);
  }
  new MutationObserver(schedule).observe(panel, { subtree: true, childList: true,
    characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  panel.addEventListener('animationend', schedule);
  document.fonts?.addEventListener('loadingdone', schedule);
  schedule();
}
