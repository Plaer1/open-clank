// Only this fixed renderer runs in the opaque frame. The model supplies data.
function renderDemo(source) {
  const report = message => parent.postMessage({...message, source}, '*');
  try {
    const spec = JSON.parse(source);
    const {title, x, y, min, max, formula, controls, shapes} = spec;
    const text = value => typeof value === 'string' && value.trim() && value.length <= 120;
    if (!text(title)) throw Error('Supply a short title.');
    const ops = new Map([['+', (a,b)=>a+b], ['-', (a,b)=>a-b], ['*', (a,b)=>a*b],
      ['/', (a,b)=>a/b], ['^', Math.pow], ['sin', Math.sin], ['cos', Math.cos],
      ['sqrt', Math.sqrt], ['abs', Math.abs], ['>', (a,b)=>Number(a>b)],
      ['=', (a,b)=>Number(a===b)], ['if', (condition,a,b)=>condition ? a : b]]);
    const state = new Map();
    function compile(expression) {
      if (Number.isFinite(expression)) return ()=>expression;
      if (typeof expression !== 'string' || expression.length>300) throw Error('Expected a numeric formula.');
      const tokens = expression.trim().split(/\s+/);
      return ()=>{
        const stack = [];
        for (const token of tokens) {
          const op = ops.get(token);
          if (op && stack.length>=op.length) stack.push(op(...stack.splice(-op.length)));
          else stack.push(state.has(token) ? state.get(token) : token ? Number(token) : NaN);
          if (!Number.isFinite(stack.at(-1))) throw Error('Invalid token or non-finite result near '+token+
            ' at '+Array.from(state,([name,n])=>name+'='+n).join(', '));
        }
        if (stack.length!==1) throw Error('Formula must leave exactly one value.');
        return stack[0];
      };
    }
    const canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d');
    const output = document.querySelector('output');
    document.querySelector('strong').textContent = title;
    const chart = controls === undefined;
    const inputs = chart ? [{id:'x', label:x, min, max}] : controls;
    if (!Array.isArray(inputs) || !inputs.length || inputs.length>4) throw Error('Use 1–4 controls.');
    let samples = 1;
    const widgets = inputs.map(({id, label, min, max, choices, step})=>{
      if (typeof id!=='string' || !/^[a-z][a-z0-9_]{0,15}$/.test(id) || ops.has(id) || state.has(id) || !text(label))
        throw Error('Use unique lowercase control IDs and short labels.');
      if (choices!==undefined) {
        if (!Array.isArray(choices) || !choices.every(text) || choices.length>12) throw Error('Use 2–12 choice labels.');
        min=0;
        max=choices.length-1;
      }
      if (![min,max].every(Number.isSafeInteger) || max<=min || max-min>200 ||
          (samples *= max-min+1)>1024) throw Error('Use 1–200 integer steps and ≤1024 combined states.');
      state.set(id,min);
      const wrap = document.createElement('div');
      const caption = document.createElement('span');
      const field = document.createElement(choices ? 'select' : 'input');
      if (choices) choices.forEach((name,i)=>field.add(new Option(name,i)));
      else Object.assign(field, {type:'range', min, max});
      field.setAttribute('aria-label',label);
      field.oninput = ()=>{ state.set(id, Number(field.value)); draw(); };
      wrap.append(caption,field);
      if (step===true) {
        for (const delta of [-1,1]) {
          const button = document.createElement('button');
          button.textContent = delta<0 ? 'Previous step' : 'Next step';
          button.onclick = ()=>{
            field.value = Math.min(max,Math.max(min,state.get(id)+delta));
            field.oninput();
          };
          wrap.append(button);
        }
      }
      output.before(wrap);
      return {id,min,max,field,display(){
        const value = state.get(id);
        field.value = value;
        return caption.textContent = label+' '+(choices ? choices[value] : value);
      }};
    });
    let paint;
    if (chart) {
      if (!text(y)) throw Error('Use a y label.');
      const evaluate = compile(formula);
      const points = Array.from({length:samples}, (_,i)=>{ state.set('x',min+i); return evaluate(); });
      const low = Math.min(...points), span = Math.max(...points)-low || 1;
      if (!Number.isFinite(span)) throw Error('Chart exceeds numeric range.');
      const px = n => 10+460*n/(max-min);
      const py = n => 138-126*((points[n]-low)/span);
      paint = ()=>{
        const i = state.get('x')-min;
        ctx.beginPath();
        points.forEach((_,n)=>ctx.lineTo(px(n),py(n)));
        ctx.strokeStyle = '#1860a4'; ctx.lineWidth = 3; ctx.stroke();
        ctx.beginPath(); ctx.arc(px(i),py(i),6,0,2*Math.PI);
        ctx.fillStyle = '#c53c19'; ctx.fill();
        return y+' '+Number(points[i].toPrecision(7));
      };
    } else {
      if (!Array.isArray(shapes) || !shapes.length || shapes.length>24)
        throw Error('Use 1–24 shapes on the 480×240 canvas.');
      canvas.height=240;
      const dimensions = new Map([['circle',3],['rect',4],['line',4],['text',2]]);
      const layers = shapes.map(({kind, args, color='#1860a4', label, when=1})=>{
        if (!Array.isArray(args) || args.length!==dimensions.get(kind) ||
            (kind==='text' && !text(label)) || typeof color!=='string' || !/^#[a-f0-9]{6}$/i.test(color))
          throw Error('Check shape kind, argument count, text label and #RRGGBB color.');
        const values = args.map(compile), show = compile(when);
        return ()=>{
          if (!show()) return;
          const coords = values.map(get=>get());
          if (coords.some(n=>Math.abs(n)>2000)) throw Error('Keep geometry within ±2000 px.');
          const [a,b,c,d] = coords;
          ctx.fillStyle = ctx.strokeStyle = color;
          if (kind==='line') {
            ctx.beginPath(); ctx.moveTo(a,b); ctx.lineTo(c,d); ctx.lineWidth=3; ctx.stroke();
          } else if (kind==='rect') ctx.fillRect(a,b,c,d);
          else if (kind==='circle') {
            if (c<0) throw Error('Use a nonnegative radius.');
            ctx.beginPath(); ctx.arc(a,b,c,0,2*Math.PI); ctx.fill();
          } else { ctx.font='16px system-ui'; ctx.fillText(label,a,b); }
        };
      });
      const readout = formula===undefined ? null : compile(formula);
      if (readout && !text(y)) throw Error('Label the numeric readout with y.');
      paint = ()=>{
        for (const layer of layers) layer();
        return readout ? y+' '+Number(readout().toPrecision(7)) : '';
      };
    }
    function draw() {
      ctx.clearRect(0,0,canvas.width,canvas.height);
      const labels = widgets.map(widget=>widget.display());
      output.textContent = paint();
      return [...labels,output.textContent].filter(Boolean).join(' · ');
    }
    function inspect(index) {
      let n = index;
      for (const {id,min,max} of widgets) {
        const count = max-min+1;
        state.set(id,min+n%count);
        n = Math.floor(n/count);
      }
      const summary = draw();
      if ((index===0 || index===samples-1) &&
          !ctx.getImageData(0,0,canvas.width,canvas.height).data.some(value=>value))
        throw Error('No visible pixels at '+summary);
      return summary;
    }
    for (let i=1; i<samples-1; i++) inspect(i);
    const last = inspect(samples-1);
    for (const {field,min,id} of widgets) {
      field.value = min;
      field.oninput();
      if (state.get(id)!==min) throw Error('Control check failed.');
    }
    report({samples, first:inspect(0), last});
  } catch (error) { report({error:error.message}); }
}

export async function digest(bytes) {
  if (!globalThis.crypto?.subtle) throw Error('Digest unavailable. Open a secure browser session.');
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), n=>n.toString(16).padStart(2,'0')).join('');
}

export async function checkDemo(root, source, current, signal) {
  root.replaceChildren();
  if (!source || source.length > 8000) throw Error('Enter a demo draft up to 8000 characters.');
  const sha256 = await digest(new TextEncoder().encode(source));
  if (!current() || signal.aborted) throw Error('Draft changed.');
  const frame = document.createElement('iframe');
  if (!('srcdoc' in frame && 'sandbox' in frame)) throw Error('Isolated browser unavailable.');
  frame.sandbox = 'allow-scripts';
  frame.referrerPolicy = 'no-referrer';
  frame.title = 'Checked interactive demo';
  frame.style.cssText = 'visibility:hidden;width:100%;height:400px;border:none';
  // srcdoc inherits the app's nonce policy. Only the fixed renderer gets the nonce.
  const nonce = document.querySelector('script[nonce]')?.nonce;
  const attr = /^[a-f0-9]{32}$/.test(nonce) ? ' nonce="'+nonce+'"' : '';
  frame.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<style>body{font:15px system-ui;background:white;color:#142638}canvas,input{display:block;width:100%}canvas{height:auto;max-height:240px}div{margin:6px 0}button,select{margin:4px}</style>' +
    '<strong></strong><canvas width="480" height="150"></canvas><output></output><script'+attr+'>(' +
    renderDemo.toString() + ')(' + JSON.stringify(source).replaceAll('<','\\u003c') + ')<\/script>';
  return new Promise((resolve,reject)=>{
    const timeout = setTimeout(()=>finish('Browser check timed out.'), 3000);
    const cancel = ()=>finish('Draft changed.');
    function finish(error, observation) {
      clearTimeout(timeout);
      window.removeEventListener('message', receive);
      signal.removeEventListener('abort', cancel);
      if (error || !current()) {
        frame.remove();
        reject(Error(error || 'Draft changed.'));
      } else {
        frame.style.visibility = 'visible';
        frame.dataset.sha256 = sha256;
        resolve({samples:observation.samples, first:observation.first, last:observation.last, sha256});
      }
    }
    function receive(event) {
      if (event.source === frame.contentWindow && event.origin === 'null')
        finish(event.data?.source===source && event.data?.samples ? null : event.data?.error || 'Preview failed.', event.data);
    }
    signal.addEventListener('abort', cancel, {once:true});
    window.addEventListener('message', receive);
    root.replaceChildren(frame);
  });
}
