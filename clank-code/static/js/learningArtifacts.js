import {checkDemo, digest} from './learningDemo.js';

function add(root, tag, text='') {
  const node = document.createElement(tag);
  node.textContent = text;
  root.append(node);
  return node;
}
function field(root, label, value='', type='text') {
  const wrap = add(root, 'label', label+' ');
  wrap.style.display = 'block';
  const node = add(wrap, type==='textarea' ? type : 'input');
  if (type!=='textarea') node.type = type;
  node.value = value;
  node.style.cssText = 'width:100%;box-sizing:border-box';
  return node;
}
function button(root, title, click) {
  return Object.assign(add(root,'button',title), {type:'button', className:'admin-btn-sm', onclick:click});
}
async function decode(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

// Parse a small geometry vocabulary. Never insert the supplied DOM into a page.
function shapes(overlay, w, h) {
  if (overlay.length>12000 || /<!|<\?|&/.test(overlay)) throw Error('Unsupported SVG.');
  const xml = '<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'">'+overlay+'</svg>';
  const doc = new DOMParser().parseFromString(xml, 'image/svg+xml');
  if (doc.querySelector('parsererror') || doc.documentElement.children.length>100) throw Error('Invalid SVG.');
  for (const node of doc.documentElement.children) {
    const needed = new Map([['rect',['x','y','width','height']], ['circle',['cx','cy','r']],
      ['line',['x1','y1','x2','y2']], ['text',['x','y']]]).get(node.tagName);
    if (!needed || node.children.length || needed.some(attr=>!node.hasAttribute(attr)))
      throw Error('Use SVG rect, circle, line or text with complete coordinates.');
    for (const {name,value} of node.attributes) {
      const ok = ['fill','stroke'].includes(name) ? /^(none|#[0-9a-f]{6})$/i.test(value) :
        [...needed,'stroke-width','font-size'].includes(name) && /^\d{1,4}(\.\d+)?$/.test(value);
      if (!ok) throw Error('Invalid SVG attribute '+name);
    }
  }
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(xml);
}

export async function figure(report, box, overlay) {
  const [x,y,width,height] = box;
  if (box.length!==4 || !box.every(Number.isInteger) || x<0 || y<0 || width<1 || height<1 ||
      x+width>report.width || y+height>report.height) throw Error('Crop must fit inside the rendered page.');
  const canvas = Object.assign(document.createElement('canvas'), {width,height});
  const ctx = canvas.getContext('2d');
  ctx.drawImage(await decode(report.src),x,y,width,height,0,0,width,height);
  if (overlay.trim()) ctx.drawImage(await decode(shapes(overlay,width,height)),0,0);
  const src = canvas.toDataURL('image/png');
  const final = await decode(src);
  if (final.naturalWidth!==width || final.naturalHeight!==height) throw Error('Final image failed to render.');
  const bytes = Uint8Array.from(atob(src.split(',')[1]),c=>c.charCodeAt(0));
  return {src, width, height, box:Object.freeze([...box]), overlay, sha256:await digest(bytes)};
}

export function mountLearningArtifacts(root, {sessionId, accountId, onReference, signal, isCurrent=()=>true}) {
  const life = new AbortController();
  const active = ()=>!life.signal.aborted && root.isConnected && isCurrent();
  async function post(path, body, abort) {
    if (!active()) throw Error('Session closed.');
    const res = await fetch('/api/sessions/'+encodeURIComponent(sessionId)+'/learning-artifacts/'+path, {
      method:'POST', body, headers:{'X-Copal-Account':accountId}, signal:abort.signal, cache:'no-store'});
    const value = await res.json();
    if (!res.ok) throw Error(typeof value.detail==='string' ? value.detail : 'Worker unavailable.');
    return value;
  }
  const demo = add(root,'details');
  add(demo,'summary','Interactive demos');
  const goal = field(demo,'Teaching goal');
  const draft = field(demo,'Demo JSON · postfix formulas',
    '{"title":"Square","x":"Side","y":"Area","min":1,"max":10,"formula":"x x *"}','textarea');
  draft.rows = 4;
  const status = add(demo,'p');
  status.role = 'status';
  const preview = add(demo,'div');
  let run;
  function invalidate() {
    run?.abort();
    preview.replaceChildren();
    status.textContent = '';
  }
  goal.oninput = draft.oninput = invalidate;
  async function check(generate) {
    invalidate();
    const job = run = new AbortController();
    const current = ()=>active() && !job.signal.aborted;
    let error = '';
    for (let attempt=1; attempt<=(generate ? 3 : 1); attempt++) {
      status.textContent = 'Checking revision '+attempt+'…';
      if (generate) {
        try {
          const data = await post('demo?request_id='+crypto.randomUUID(),
            JSON.stringify({goal:goal.value, source:draft.value, error}), job);
          if (!current()) return;
          draft.value = data.result;
        } catch (e) { if (current()) status.textContent = e.message; return; }
      }
      const source = draft.value;
      try {
        const report = await checkDemo(preview,source,()=>current() && draft.value===source,job.signal);
        if (current()) status.textContent = 'Runtime check only · '+report.samples+' samples · '+
          report.first+' → '+report.last+' · SHA-256 '+report.sha256;
        return;
      } catch (e) {
        if (!current()) return;
        error = e.message;
        status.textContent = 'Preview withheld · '+error;
        if (/unavailable|timed out|changed/.test(error)) return;
      }
    }
  }
  button(demo,'Load simulation example',()=>{
    invalidate();
    draft.value = JSON.stringify({
      title:'Motion at constant speed',
      controls:[{id:'speed',label:'Speed (m/s)',min:1,max:4},
        {id:'t',label:'Time (s)',min:0,max:10,step:true},
        {id:'direction',label:'Direction',choices:['East','West']}],
      shapes:[{kind:'line',args:[16,120,464,120]},
        {kind:'text',args:[10,160],label:'West'},{kind:'text',args:[420,160],label:'East'},
        {kind:'circle',args:['240 speed t * direction -5 5 if * +',120,14],color:'#c53c19'}],
      y:'Displacement (m)',formula:'speed t * direction -1 1 if *',
    },null,2);
    draft.rows = 8;
  });
  button(demo,'Run locally',()=>check(false));
  button(demo,'Send goal and draft to demo model · up to 3 calls',()=>check(true));

  const visual = add(root,'details');
  add(visual,'summary','Source figures');
  const file = field(visual,'PDF or image · rendered on this server','','file');
  file.accept = 'application/pdf,image/png,image/jpeg,image/webp';
  const page = field(visual,'Page','1','number');
  page.min = 1;
  const query = field(visual,'Find text in this 25-page group');
  const info = add(visual,'p');
  info.role = 'status';
  const text = add(visual,'pre');
  text.style.cssText = 'white-space:pre-wrap;max-height:10em;overflow:auto';
  const original = add(visual,'div');
  const box = field(visual,'Crop in displayed page pixels · x,y,width,height');
  const svg = field(visual,'SVG overlay in crop pixels · rect, line, circle, text','','textarea');
  svg.placeholder = '<circle cx="50" cy="50" r="30" fill="none" stroke="#ff0000"/>';
  const gallery = add(visual,'div');
  const caption = add(visual,'p');
  let job, report, revision=0, selected, sourceLife=new AbortController();
  function resetPage() {
    job?.abort();
    revision++;
    report = null;
    original.replaceChildren();
    info.textContent = text.textContent = box.value = svg.value = '';
  }
  function revoke() {
    resetPage();
    sourceLife.abort();
    sourceLife = new AbortController();
    if (selected) onReference?.(null);
    selected = null;
    gallery.replaceChildren();
    caption.textContent = '';
  }
  file.onchange = revoke;
  page.oninput = query.oninput = resetPage;
  svg.oninput = box.oninput = ()=>{ revision++; };
  button(visual,'Render page',async ()=>{
    resetPage();
    const source = file.files[0];
    if (!source || source.size>12*1024*1024) {info.textContent='Choose a file under 12 MiB.'; return;}
    const task = job = new AbortController();
    info.textContent = 'Rendering…';
    try {
      const data = await post('source?'+new URLSearchParams({page:page.value,query:query.value}),source,task);
      const img = await decode(data.src);
      if (!active() || task.signal.aborted) return;
      if (selected && selected.sourceSha256!==data.sourceSha256) {
        revoke();
        info.textContent = 'Source changed. Render the page again.';
        return;
      }
      report = data;
      img.alt = 'Original page '+data.page;
      img.style.maxWidth = '100%';
      original.replaceChildren(img);
      info.textContent = source.name+' · '+data.page+'/'+data.pages+' · '+data.width+'×'+data.height+
        ' px · '+data.rotation+'° · '+(query.value ? 'Matching pages '+(data.hits.join(', ')||'none') : '');
      text.textContent = data.text || 'No text layer. Inspect the image.';
      box.value = [0,0,data.width,data.height].join(',');
    } catch (e) { if (active() && !task.signal.aborted) info.textContent = e.message; }
  });
  button(visual,'Add figure to gallery',async ()=>{
    if (!report) {caption.textContent='Render a source page first.'; return;}
    const version = ++revision, task = sourceLife;
    const current = ()=>active() && !task.signal.aborted;
    try {
      const image = await figure(report,box.value.split(',').map(Number),svg.value);
      if (!current() || version!==revision) return;
      const {page,rotation,sourceSha256} = report;
      const name = file.files[0].name;
      const id = [sourceSha256,page,image.box,image.sha256].join(':');
      const ref = Object.freeze({...image,id,name,page,rotation,sourceSha256,current});
      const item = add(gallery,'figure');
      const label = name+' · p. '+page+' · '+rotation+'° · ['+ref.box+'] px';
      Object.assign(add(item,'img'),{src:ref.src,alt:label}).style.maxWidth='100%';
      add(item,'figcaption',label);
      function select() {
        if (!current()) return;
        selected = ref;
        caption.textContent = 'Selected · '+label;
        if (report?.page===ref.page) {
          box.value = ref.box.join(',');
          svg.value = ref.overlay;
        } else caption.textContent += ' · Render this page again to edit the overlay.';
      }
      select();
      button(item,'Select',select);
      button(item,'Use in answer',()=>{
        if (!current()) return;
        select();
        onReference?.(ref);
      });
      if (gallery.childElementCount>8) gallery.firstChild.remove();
    } catch (e) { if (current() && version===revision) caption.textContent=e.message; }
  });
  button(visual,'Send selected figure to vision model', async ()=>{
    const ref = selected;
    if (!ref?.current()) {caption.textContent='Select a rendered figure first.'; return;}
    const version = ++revision;
    const bytes = Uint8Array.from(atob(ref.src.split(',')[1]),c=>c.charCodeAt(0));
    try {
      const data = await post('visual?request_id='+crypto.randomUUID(),new Blob([bytes],{type:'image/png'}),sourceLife);
      if (ref.current() && selected===ref && revision===version)
        caption.textContent=ref.name+' · p. '+ref.page+' · ['+ref.box+'] px · '+data.result;
    } catch (e) { if (ref.current() && selected===ref) caption.textContent=e.message; }
  });
  button(visual,'Remove source',()=>{ revoke(); file.value=svg.value=''; });
  function dispose() {
    if (life.signal.aborted) return;
    life.abort();
    invalidate();
    revoke();
    root.replaceChildren();
  }
  signal?.addEventListener('abort',dispose,{once:true});
  return dispose;
}
