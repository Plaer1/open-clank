// Buddy shares only the confirmed excerpt from visible, eligible text.
const PRIVATE = [
  'input', 'textarea', 'select', 'option', '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]', '[role="combobox"]', '[data-sensitive]', '[data-private]',
  '[autocomplete]', '[hidden]', '[aria-hidden="true"]', 'script', 'style', 'noscript',
  '#settings-modal', '.bound-buddy', '.bound-buddy-selection', 'iframe', 'object',
].join(',');
const BLOCKS = 'p,li,blockquote,pre,h1,h2,h3,h4,h5,h6,td,th,summary';
const LIMIT = 2000;

function visibleText(node) {
  const parent = node.parentElement;
  if (!parent || parent.closest(PRIVATE)) return false;
  if (parent.checkVisibility && !parent.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
  return getComputedStyle(parent).visibility === 'visible' && parent.getClientRects().length > 0;
}

function allowed(range) {
  const common = range?.commonAncestorContainer;
  if (!common?.isConnected || range.startContainer.nodeType !== Node.TEXT_NODE ||
      range.endContainer.nodeType !== Node.TEXT_NODE ||
      !visibleText(range.startContainer) || !visibleText(range.endContainer)) return false;
  if (common.nodeType === Node.TEXT_NODE) return true;
  if (!common.querySelectorAll) return false;
  for (const el of common.querySelectorAll(PRIVATE)) {
    if (range.intersectsNode(el)) return false;
  }
  // The rendered tree can also hide text through CSS.
  const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
  let node, length = 0;
  while ((node = walker.nextNode())) {
    if (!range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (end > start && (!visibleText(node) || (length += end - start) > LIMIT)) return false;
  }
  return true;
}

let segmenter, segmenterLanguage;
function words(text) {
  if (typeof Intl.Segmenter === 'function') {
    const language = document.documentElement.lang || undefined;
    if (!segmenter || language !== segmenterLanguage) {
      segmenter = new Intl.Segmenter(language, {granularity:'word'});
      segmenterLanguage = language;
    }
    return [...segmenter.segment(text)].filter(part => part.isWordLike).map(part =>
      [part.index, part.index + part.segment.length]);
  }
  return Array.from(text.matchAll(/[\p{L}\p{M}\p{N}_]+/gu), part =>
    [part.index, part.index + part[0].length]);
}

function caret(x,y) {
  if (document.elementFromPoint(x,y)?.closest(PRIVATE)) return [];
  const point = document.caretPositionFromPoint?.(x,y);
  if (point) return [point.offsetNode, point.offset];
  const range = document.caretRangeFromPoint?.(x,y);
  return range ? [range.startContainer, range.startOffset] : [];
}

function between(anchor, endpoint) {
  const range = document.createRange();
  range.setStart(...anchor);
  range.setEnd(...endpoint);
  if (range.collapsed) {
    range.setStart(...endpoint);
    range.setEnd(...anchor);
  }
  return range;
}

function snapped(range) {
  if (!allowed(range)) return null;
  const next = range.cloneRange();
  const start = words(range.startContainer.data).find(([first,last]) => first <= range.startOffset && range.startOffset < last);
  const end = words(range.endContainer.data).find(([first,last]) => first < range.endOffset && range.endOffset <= last);
  if (start) next.setStart(range.startContainer,start[0]);
  if (end) next.setEnd(range.endContainer,end[1]);
  return next;
}

function extract(range) {
  if (!allowed(range)) return '';
  const fragment = range.cloneContents();
  if (fragment.querySelector(PRIVATE)) return '';
  // Preserve line breaks when plain text spans adjacent rendered paragraphs.
  for (const block of fragment.querySelectorAll(BLOCKS)) block.before('\n');
  const text = fragment.textContent.replace(/\s+/g,' ').trim();
  return text.length <= LIMIT && /[\p{L}\p{N}]/u.test(text) ? text : '';
}

function tokenRange(node, first, last) {
  const range = document.createRange();
  range.setStart(node, first);
  range.setEnd(node, last);
  return range;
}

function hitWord(x,y) {
  const [node,offset] = caret(x,y);
  if (node?.nodeType !== Node.TEXT_NODE || !visibleText(node)) return null;
  for (const [first,last] of words(node.data)) {
    if (offset < first || offset > last) continue;
    const range = tokenRange(node,first,last);
    if ([...range.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return range;
  }
  return null;
}

function boxBetween(a,b) {
  return {left:Math.min(a.x,b.x), top:Math.min(a.y,b.y), right:Math.max(a.x,b.x), bottom:Math.max(a.y,b.y)};
}

function intersects(rect,box) {
  return rect.width > 0 && rect.height > 0 &&
    rect.left < box.right && rect.right > box.left && rect.top <= box.bottom && rect.bottom >= box.top;
}

function wordsInBox(box) {
  const result = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node, length = 0;
  while ((node = walker.nextNode())) {
    if (!node.data.trim() || !visibleText(node) ||
        ![...node.parentElement.getClientRects()].some(rect => intersects(rect,box))) continue;
    const range = tokenRange(node,0,node.length);
    if (![...range.getClientRects()].some(rect => intersects(rect,box))) continue;
    for (const [first,last] of words(node.data)) {
      const word = tokenRange(node,first,last);
      if (![...word.getClientRects()].some(rect => intersects(rect,box))) continue;
      if ((length += last - first + 1) > LIMIT) return [];
      result.push(word);
    }
  }
  return result;
}

export function startTextSelection({signal, onPreview}) {
  const layer = document.createElement('div');
  layer.className = 'bound-buddy-selection';
  const marks = document.createElement('div');
  const handles = ['start','end'].map(edge => {
    const handle = document.createElement('span');
    handle.dataset.buddySelectionEdge = edge;
    handle.hidden = true;
    return handle;
  });
  layer.append(marks,...handles);
  layer.setAttribute('aria-hidden','true');
  document.body.append(layer);
  document.documentElement.classList.add('bound-buddy-select-text');
  let drag = null, selected = null, hover = null, frame = 0;
  let keyboardBlock = null, keyboardWord = 0, keyboardEdge = 0;

  function read() {
    if (!selected) return '';
    if (!Array.isArray(selected)) return extract(selected);
    const valid = selected.map(extract);
    return valid.every(Boolean) ? valid.join(' ') : '';
  }

  function rectStyle(el, r) {
    Object.assign(el.style,{left:r.left+'px',top:r.top+'px',width:(r.right-r.left)+'px',height:Math.max(1,r.bottom-r.top)+'px'});
  }

  function draw() {
    marks.replaceChildren();
    const ranges = Array.isArray(selected) ? selected : [selected || hover].filter(Boolean);
    const rects = ranges.filter(allowed).flatMap(range => [...range.getClientRects()]);
    for (const rect of rects) {
      const mark = document.createElement('i');
      rectStyle(mark,rect);
      marks.append(mark);
    }
    if (drag?.box) {
      const mark = document.createElement('i');
      mark.className = 'bound-buddy-selection-box';
      rectStyle(mark,drag.box);
      marks.append(mark);
    }
    handles.forEach((handle,i) => {
      const rect = i ? rects.at(-1) : rects[0];
      handle.hidden = !selected || Array.isArray(selected) || !rect;
      if (handle.hidden) return;
      const [node, offset] = i ? [selected.endContainer, selected.endOffset] : [selected.startContainer, selected.startOffset];
      const caret = tokenRange(node,offset,offset).getBoundingClientRect();
      handle.dataset.side = caret.left <= (rect.left + rect.right)/2 ? 'left' : 'right';
      handle.style.left = caret.left + 'px';
      handle.style.top = rect.bottom + 'px';
    });
  }

  function show(value) {
    selected = value;
    hover = null;
    draw();
    onPreview(read());
  }

  function reset() {
    drag = null;
    layer.classList.remove('bound-buddy-adjusting');
    show(null);
  }

  function point(event) { return {x:event.clientX,y:event.clientY}; }

  function start(event) {
    if (event.isPrimary === false || event.button !== 0) return false;
    const edge = event.target.dataset?.buddySelectionEdge;
    if (edge && selected && !Array.isArray(selected)) {
      const anchor = edge === 'start' ? [selected.endContainer, selected.endOffset] :
        [selected.startContainer, selected.startOffset];
      drag = {id:event.pointerId, anchor};
      layer.classList.add('bound-buddy-adjusting');
      return true;
    }
    if (event.target.closest?.(PRIVATE)) {
      reset();
      return false;
    }
    const origin = point(event);
    keyboardBlock = null;
    show(null);
    drag = {id:event.pointerId, origin, word:hitWord(origin.x,origin.y)};
    return true;
  }

  function move(event) {
    const {x,y} = point(event);
    if (!drag) {
      if (selected) return true;
      const word = hitWord(x,y);
      if (word?.startContainer === hover?.startContainer &&
          word?.startOffset === hover?.startOffset && word?.endOffset === hover?.endOffset) return Boolean(hover);
      hover = word;
      draw();
      return Boolean(hover);
    }
    if (drag.id !== event.pointerId) return true;
    if (drag.anchor) {
      const word = hitWord(x,y);
      if (word) {
        const before = word.comparePoint(...drag.anchor) > 0;
        const end = before ? [word.startContainer,word.startOffset] : [word.endContainer,word.endOffset];
        const range = between(drag.anchor,end);
        if (!range.collapsed && extract(range)) show(range);
      }
    } else if (drag.box || Math.hypot(x-drag.origin.x,y-drag.origin.y) >= 5) {
      drag.box = boxBetween(drag.origin,{x,y});
      draw();
    }
    return true;
  }

  function finish(event) {
    if (drag?.id !== event.pointerId) return false;
    move(event);
    const current = drag;
    drag = null;
    layer.classList.remove('bound-buddy-adjusting');
    if (current.anchor) { draw(); return true; }
    if (current.box) {
      const words = wordsInBox(current.box);
      show(words.length ? words : null);
      return true;
    }
    if (current.word) { show(current.word); return true; }
    return false;
  }

  function keyboard(event) {
    if (!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key) ||
        event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.target.closest?.('select, input, textarea, [contenteditable]')) return;
    if (!keyboardBlock?.isConnected || ['ArrowDown','ArrowUp'].includes(event.key)) {
      const blocks = Array.from(document.querySelectorAll(BLOCKS)).filter(el =>
        !el.closest(PRIVATE) && !el.querySelector(PRIVATE) &&
        el.getClientRects().length && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0);
      const index = blocks.indexOf(keyboardBlock);
      keyboardBlock = event.key === 'ArrowUp' ? blocks[index > 0 ? index - 1 : blocks.length - 1] :
        blocks[(index + 1) % blocks.length];
      keyboardWord = keyboardEdge = 0;
      keyboardBlock?.scrollIntoView({block:'nearest'});
    } else {
      const next = keyboardEdge + (event.key === 'ArrowLeft' ? -1 : 1);
      keyboardEdge = Math.max(0,next);
      if (!event.shiftKey) keyboardWord = keyboardEdge;
    }
    if (!keyboardBlock) return;
    const walker = document.createTreeWalker(keyboardBlock,NodeFilter.SHOW_TEXT);
    const tokens = [];
    let node;
    while ((node = walker.nextNode())) if (visibleText(node)) {
      for (const [first,last] of words(node.data)) tokens.push({node,first,last});
    }
    if (!tokens.length) return;
    keyboardEdge = Math.min(keyboardEdge,tokens.length - 1);
    keyboardWord = Math.min(keyboardWord,tokens.length - 1);
    const first = tokens[Math.min(keyboardWord,keyboardEdge)], last = tokens[Math.max(keyboardWord,keyboardEdge)];
    show(between([first.node,first.first],[last.node,last.last]));
    return true;
  }


  function clearHover() {
    if (!hover) return;
    hover = null;
    draw();
  }

  document.addEventListener('scroll', () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (selected && !read()) reset();
      else { hover = null; draw(); }
    });
  }, {capture:true, passive:true, signal});
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame);
    document.documentElement.classList.remove('bound-buddy-select-text');
    layer.remove();
  }, {once:true});

  const existing = document.getSelection();
  if (existing.rangeCount && !existing.isCollapsed) {
    const initial = snapped(existing.getRangeAt(0));
    if (extract(initial)) {
      existing.removeAllRanges();
      show(initial);
    }
  }
  return {start,move,finish,reset,read,keyboard,clearHover};
}
