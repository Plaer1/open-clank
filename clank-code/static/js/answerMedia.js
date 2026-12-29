import { mountDictation } from './answerDictation.js';
import { renderNotation } from './answerNotation.js';

export function mountAnswerMedia({host, fields = [], source, isCurrent = () => true}) {
  const life = new AbortController();
  const root = document.createElement('div');
  root.style.cssText = 'min-width:0;max-width:100%;overflow-wrap:anywhere';
  root.innerHTML = '<details></details><details><summary>Draw or annotate</summary>' +
    '<p>Draw with touch or a pointer. Arrow keys move the cursor. Space starts or ends a line.</p>' +
    '<button type="button">Undo</button> <button type="button">Clear</button> ' +
    '<label>Zoom <input type="range" min="1" max="4" step=".5" value="1"></label>' +
    '<div style="overflow:auto;max-height:50vh"><canvas width="640" height="400" tabindex="0" aria-label="Answer drawing" ' +
    'style="touch-action:none;display:block;width:100%;max-width:none;cursor:crosshair"></canvas></div>' +
    '<p role="status"></p>' +
    '<label>Locked background <input type="file" accept="image/png,image/jpeg" style="max-width:100%"></label>' +
    '<button type="button">Remove background</button>' +
    '<details><summary>Static notation</summary>' +
    '<p>Simple molecular bonds and rings, ABC eighth notes in C, or TikZ paths, coordinate plots and R/C/L circuits.</p>' +
    '<select aria-label="Notation"><option>SMILES</option><option>ABC</option><option>TikZ</option></select>' +
    '<textarea maxlength="4096" aria-label="Notation source" style="display:block;width:100%;box-sizing:border-box"></textarea>' +
    '<button type="button">Render background</button><p role="status"></p></details></details>';
  host.append(root);
  const [speech, drawing] = root.querySelectorAll('details');
  mountDictation(speech,fields,life.signal,isCurrent);
  const [undo,clear,zoom,canvas,status,file,remove,kind,input,render,error] =
    drawing.querySelectorAll('button,input,canvas,p[role],select,textarea');
  const ctx = canvas.getContext('2d');
  const strokes = [];
  let background, ref, pointer, revision=0, load=0, cursor=[320,200], keyboard=false;
  const current = () => !ref?.current || ref.current();
  const attached = () => !!(background || strokes.length);
  function paint(showCursor=true) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,640,400);
    if (background) {
      const scale = Math.min(640/background.width,400/background.height);
      const w = background.width*scale, h = background.height*scale;
      ctx.drawImage(background,(640-w)/2,(400-h)/2,w,h);
    }
    ctx.strokeStyle = '#bd1836'; ctx.lineWidth = 3; ctx.lineCap = ctx.lineJoin = 'round';
    for (const stroke of strokes) {
      ctx.beginPath(); ctx.moveTo(...stroke[0]);
      for (const point of stroke) ctx.lineTo(...point);
      ctx.stroke();
    }
    if (keyboard && showCursor) {
      ctx.beginPath(); ctx.arc(...cursor,6,0,Math.PI*2); ctx.strokeStyle = '#1663cc'; ctx.stroke();
    }
    undo.disabled = clear.disabled = !strokes.length;
    remove.disabled = !background;
    status.textContent = attached() ? 'Attached drawing · revision ' + revision : 'No drawing attached';
  }
  function finish() { pointer = null; }
  function reset(image=null, reference=null) {
    load++;
    finish();
    background = image; ref = reference;
    strokes.length = 0;
    revision++;
    paint();
  }
  async function setReference(reference) {
    if (life.signal.aborted || !isCurrent()) return;
    if (!reference) {
      if (ref?.current) reset();
      else load++;
      return;
    }
    const ticket = ++load;
    try {
      const src = typeof reference === 'string' ? reference : reference.src;
      if (!/^data:image\/(?:png|jpeg);base64,/.test(src) || src.length > 16000000) throw new Error();
      const image = new Image();
      image.src = src;
      await image.decode();
      if (ticket !== load || life.signal.aborted || !isCurrent() || (reference.current && !reference.current())) return;
      reset(image,reference);
      drawing.open = true;
    } catch {
      if (ticket === load) status.textContent = 'Cannot load this background. Use a local PNG or JPEG.';
    }
  }
  file.onchange = () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    if (selected.size > 10000000) { status.textContent = 'Image exceeds 10 MB.'; return; }
    const reader = new FileReader(), ticket = ++load;
    reader.onload = () => { if (ticket === load) void setReference(reader.result); };
    reader.readAsDataURL(selected);
  };
  remove.onclick = () => reset();
  kind.onchange = () => {
    input.placeholder = {SMILES:'CC(=O)O', ABC:'K:C\nCDE|FG', TikZ:'\\draw (0,0) to[R] (2,0) -- (2,2);'}[kind.value];
  };
  kind.onchange();
  render.onclick = () => {
    try { reset(renderNotation(kind.value,input.value)); error.textContent = ''; }
    catch (err) { error.textContent = err.message; }
  };
  zoom.oninput = () => { canvas.style.width = (100*Number(zoom.value))+'%'; };
  undo.onclick = () => { finish(); strokes.pop(); revision++; paint(); };
  clear.onclick = () => { finish(); strokes.length = 0; revision++; paint(); };
  const point = event => {
    const box = canvas.getBoundingClientRect();
    return [Math.round((event.clientX-box.left)*640/box.width), Math.round((event.clientY-box.top)*400/box.height)];
  };
  function start(id, xy) {
    if (strokes.length >= 128) { status.textContent = 'Stroke limit reached. Undo or clear to continue.'; return; }
    pointer = id;
    strokes.push([xy]);
    revision++;
    paint();
  }
  function extend(xy) {
    const stroke = strokes.at(-1);
    if (stroke.length >= 1024) { finish(); return; }
    stroke.push(xy);
    if (keyboard) paint();
    else {
      ctx.beginPath();
      ctx.moveTo(...stroke.at(-2));
      ctx.lineTo(...xy);
      ctx.stroke();
    }
  }
  canvas.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    keyboard = false;
    canvas.setPointerCapture(event.pointerId);
    start(event.pointerId,point(event));
  };
  canvas.onpointermove = event => { if (pointer === event.pointerId) extend(point(event)); };
  canvas.onlostpointercapture = event => { if (pointer === event.pointerId) finish(); };
  canvas.onkeydown = event => {
    const step = event.shiftKey ? 1 : 8;
    const delta = {ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[event.key];
    if (!delta && event.key !== ' ') return;
    event.preventDefault(); event.stopPropagation(); keyboard = true;
    if (delta) {
      cursor = cursor.map((v,i)=>Math.max(0,Math.min(i ? 400 : 640,v+delta[i])));
      if (pointer === 'keyboard') extend(cursor);
      else paint();
    } else if (!event.repeat) {
      if (pointer === 'keyboard') finish();
      else start('keyboard',cursor);
    }
  };
  canvas.onblur = () => { keyboard = false; finish(); paint(); };
  paint();
  if (source) void setReference(source);
  return {
    setReference,
    attachment() {
      if (life.signal.aborted || !isCurrent()) return null;
      if (!current()) reset();
      if (!attached()) return null;
      finish(); paint(false);
      const data_url = canvas.toDataURL('image/png');
      paint();
      return {kind:'drawing',revision,data_url};
    },
    dispose() {
      life.abort();
      root.remove();
      reset();
    },
  };
}
