// Static notation only. Parse a bounded subset and draw primitives, never evaluate source.
const invalid = message => { throw new Error(message); };
const line = (ctx, x, y, a, b) => {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(a, b);
  ctx.stroke();
};

function molecule(ctx, source) {
  const tokens = source.match(/Cl|Br|[BCNOPSFIbcnops]|[=#()1-9-]/g) || [];
  if (tokens.join('') !== source || tokens.length > 60) invalid('Use simple SMILES atoms, bonds, branches and rings.');
  const atoms = [], bonds = [], stack = [], rings = new Map();
  let tail, order = 1, branch = false, pending = false;
  for (const token of tokens) {
    if ('-=#'.includes(token)) {
      if (!tail || pending) invalid('Unexpected bond.');
      pending = true;
      order = '-=#'.indexOf(token) + 1;
    } else if (token === '(') {
      if (!tail || pending || branch) invalid('Unexpected branch.');
      stack.push(tail);
      branch = true;
    } else if (token === ')') {
      if (!stack.length || branch || pending) invalid('Unmatched branch.');
      tail = stack.pop();
    } else if (/\d/.test(token)) {
      if (!tail || pending || branch) invalid('Unexpected ring.');
      if (rings.has(token)) {
        const start = rings.get(token);
        if (atoms.indexOf(tail) - atoms.indexOf(start) < 2) invalid('Invalid ring.');
        bonds.push([start, tail, 1]);
        rings.delete(token);
      } else rings.set(token, tail);
    } else {
      const atom = {name:token, x: tail ? tail.x + (branch ? 0 : 1) : 0,
        y:tail ? tail.y + (branch ? ++tail.branches : 0) : 0, branches:0};
      if (atoms.some(a => a.x === atom.x && a.y === atom.y)) invalid('Overlapping branches. Simplify the structure.');
      if (tail) bonds.push([tail, atom, order]);
      tail = atom;
      atoms.push(atom);
      branch = pending = false;
      order = 1;
    }
  }
  if (!tail || pending || rings.size || stack.length) invalid('Incomplete molecule.');
  const scale = Math.min(64, 560 / Math.max(1,...atoms.map(a=>a.x)), 220 / Math.max(1,...atoms.map(a=>a.y)));
  if (scale < 24) invalid('Molecule too large.');
  for (const a of atoms) { a.x = 40 + scale * a.x; a.y = 130 + scale * a.y; }
  for (const [a,b,n] of bonds) {
    if (a.y === b.y && b.x - a.x > scale * 1.5) {
      ctx.beginPath(); ctx.moveTo(a.x,a.y); ctx.bezierCurveTo(a.x,10,b.x,10,b.x,b.y); ctx.stroke();
    } else {
      for (let i=0;i<n;i++) {
        const d = (i - (n - 1)/2)*5;
        const dx = a.x === b.x ? d : 0, dy = a.y === b.y ? d : 0;
        line(ctx,a.x+dx,a.y+dy,b.x+dx,b.y+dy);
      }
    }
  }
  ctx.textAlign = 'center';
  for (const a of atoms) {
    ctx.fillStyle = '#fff'; ctx.fillRect(a.x-11,a.y-11,22,22);
    ctx.fillStyle = '#162443'; ctx.fillText(a.name,a.x,a.y+6);
  }
}

function staff(ctx, source) {
  const body = source.replace(/^(?:X:\d+|T:[^\n]*|M:\d+\/\d+|L:1\/8|K:C)\s*$/gm,'').replace(/\s/g,'');
  if (!/^[A-Ga-g|]{1,24}$/.test(body) || !/[A-Ga-g]/.test(body)) invalid('Use up to 24 ABC notes in C, with | for bars and L:1/8.');
  for (let i=0;i<5;i++) line(ctx,20,160+i*16,620,160+i*16);
  for (const [i,note] of [...body].entries()) {
    const x = 42 + i * Math.min(46,558/body.length);
    if (note === '|') { line(ctx,x,160,x,224); continue; }
    const y = 240 - 'CDEFGABcdefgab'.indexOf(note)*8;
    for (let l=144;l>=y;l-=16) line(ctx,x-12,l,x+12,l);
    if (y === 240) line(ctx,x-12,y,x+12,y);
    ctx.beginPath(); ctx.ellipse(x,y,9,6,-.34,0,Math.PI*2); ctx.fill();
    line(ctx,x+8,y,x+8,y-38);
    ctx.beginPath(); ctx.moveTo(x+8,y-38); ctx.quadraticCurveTo(x+22,y-26,x+16,y-16); ctx.stroke();
  }
}

function diagram(ctx, source) {
  const body = source.replace(/^\\begin\{(tikzpicture|circuitikz|axis)\}([\s\S]+)\\end\{\1\}$/, '$2').trim();
  const commands = body.split(';');
  if (commands.pop() || !commands.length || commands.length > 48) invalid('End each drawing command with a semicolon.');
  const segments = [];
  const point = /^\(\s*(-?\d{1,4}(?:\.\d{1,5})?)\s*,\s*(-?\d{1,4}(?:\.\d{1,5})?)\s*\)/;
  for (const command of commands) {
    const code = command.trim();
    const plot = code.match(/^\\addplot\s+coordinates\s*\{([^{}]+)\}$/);
    if (!plot && !/^\\draw\s*\(/.test(code)) invalid('Use \\draw paths or \\addplot coordinates only.');
    let rest = (plot ? plot[1] : code.slice(5)).trim();
    let prev, count=0;
    while (rest) {
      let component;
      if (prev && !plot) {
        const link = rest.match(/^(?:--|to\s*\[([RCL])\])\s*/);
        if (!link) invalid('Connect points with -- or to[R], to[C], to[L].');
        component = link[1];
        rest = rest.slice(link[0].length);
      }
      const pair = rest.match(point);
      if (!pair || ++count > 100) invalid('Expected a bounded numeric (x,y) point.');
      const next = [+pair[1],+pair[2]];
      if (prev) segments.push([prev,next,component]);
      prev = next;
      rest = rest.slice(pair[0].length).trim();
    }
    if (count < 2) invalid('Provide at least two points.');
  }
  const coords = segments.flatMap(([a,b])=>[a,b]);
  const xs = coords.map(p=>p[0]), ys = coords.map(p=>p[1]);
  const left = Math.min(...xs), top = Math.max(...ys);
  const scale = Math.min(560/(Math.max(...xs)-left),320/(top-Math.min(...ys)));
  if (!Number.isFinite(scale)) invalid('Empty diagram.');
  for (const [[x,y],[a,b],part] of segments) {
    const w = Math.hypot(a-x,b-y)*scale;
    if (part && w < 44) invalid('Component too small.');
    ctx.save();
    ctx.translate(40+(x-left)*scale,40+(top-y)*scale);
    ctx.rotate(Math.atan2(y-b,a-x));
    if (!part) line(ctx,0,0,w,0);
    else {
      ctx.translate(w/2,0);
      const gap = part === 'C' ? 4 : 20;
      line(ctx,-w/2,0,-gap,0); line(ctx,gap,0,w/2,0);
      if (part === 'C') for (const side of [-4,4]) line(ctx,side,-13,side,13);
      if (part === 'R') ctx.strokeRect(-20,-7,40,14);
      if (part === 'L') {
        ctx.beginPath();
        for (let i=-15;i<20;i+=10) ctx.arc(i,0,5,Math.PI,2*Math.PI);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}

export function renderNotation(kind, input) {
  if (!input.trim() || input.length > 4096) invalid('Provide 1–4096 characters.');
  const canvas = document.createElement('canvas');
  canvas.width = 640; canvas.height = 400;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0,0,640,400);
  ctx.fillStyle = ctx.strokeStyle = '#162443'; ctx.lineWidth = 2; ctx.font = '17px sans-serif';
  const render = new Map([['SMILES',molecule],['ABC',staff],['TikZ',diagram]]).get(kind);
  if (!render) invalid('Unknown notation.');
  render(ctx,input.trim());
  return canvas;
}
