// Static scan of browser-storage key use under static/js, for the registry
// test (tests/data_storage_registry.mjs). Text matching, not execution: an
// argument is resolved to a literal key, a literal prefix, a KEYS member, or
// reported as unresolved.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SKIP = /(^|\/)(lib|vendor)\/|codemirror|\.min\.js$|\.bundle\.js$/;

export function sourceFiles(staticRoot) {
  const files = [];
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (path.endsWith('.js') && !SKIP.test(relative(staticRoot, path))) files.push(relative(staticRoot, path));
    }
  })(join(staticRoot, 'js'));
  return [...files, 'app.js'].sort();
}

// First argument of a call, starting just after its opening parenthesis.
function firstArgument(text, start) {
  let depth = 0, quote = '';
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '\'' || c === '"' || c === '`') quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return text.slice(start, i).trim(); depth--; }
    else if (c === ',' && depth === 0) return text.slice(start, i).trim();
  }
  return text.slice(start, start + 80).trim();
}

function resolve(expression, text, depth = 0) {
  const literal = /^(['"])((?:[^'"\\]|\\.)*)\1$/.exec(expression);
  if (literal) return literal[2] ? { kind: 'exact', key: literal[2] } : { kind: 'unresolved', key: expression };
  const head = /^(?:(['"])((?:[^'"\\]|\\.)+)\1\s*\+|`([^`$]+)\$\{)/.exec(expression);
  if (head) return { kind: 'prefix', key: head[2] || head[3] };
  const whole = /^`([^`$]*)`$/.exec(expression);
  if (whole) return { kind: 'exact', key: whole[1] };
  const member = /^(?:[A-Za-z_$][\w$]*\.)?KEYS\.([A-Z_]+)$/.exec(expression);
  if (member) return { kind: 'member', key: member[1] };
  if (depth > 2) return { kind: 'unresolved', key: expression };
  // Scoped keys assembled from a named prefix and an encoded account id.
  const concat = /^([A-Za-z_$][\w$]*)\s*\+\s*encodeURIComponent\(/.exec(expression);
  if (concat) {
    const stem = resolve(concat[1], text, depth + 1);
    if (stem.kind === 'exact') return { kind: 'prefix', key: stem.key };
  }
  // Names too generic to trace by text (a parameter called `key`) stay unresolved.
  const name = /^([A-Za-z_$][\w$]*)$/.exec(expression)?.[1];
  if (name && !/^(key|k|name|id|identity|scoped)$/.test(name)) {
    const definition = new RegExp(`(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\s*=\\s*`).exec(text);
    if (definition) {
      const start = definition.index + definition[0].length;
      const end = text.slice(start).search(/[;\n]/);
      return resolve(text.slice(start, start + (end < 0 ? 120 : end)).trim(), text, depth + 1);
    }
  }
  const call = /^([A-Za-z_$][\w$]*)\(/.exec(expression)?.[1];
  if (call) {
    if (expression === call + '()') {
      const pattern = "function\\s+" + call.replace(/\$/g, '\\$') + "\\(\\)\\s*\\{\\s*return\\s+`([^`$]+)\\$\\{";
      const stem = new RegExp(pattern).exec(text);
      if (stem) return { kind: 'prefix', key: stem[1] };
    }
    // A key-building function called with a literal: the literal is the key's stem.
    const inner = firstArgument(expression, call.length + 1);
    const fromArgument = inner ? resolve(inner, text, depth + 1) : null;
    if (fromArgument && /^(exact|prefix)$/.test(fromArgument.kind) && /[-.:_]/.test(fromArgument.key)) return { kind: 'prefix', key: fromArgument.key };
  }
  return { kind: 'unresolved', key: expression };
}

export function scanStorageKeys(staticRoot) {
  const uses = [];
  for (const file of sourceFiles(staticRoot)) {
    const text = readFileSync(join(staticRoot, file), 'utf8');
    const calls = /\b(localStorage|sessionStorage)\.(getItem|setItem|removeItem)\(|\b(?:Storage|storage|storageModule)\.(getJSON|setJSON|get|set|remove)\(/g;
    for (const match of text.matchAll(calls)) {
      const argument = firstArgument(text, match.index + match[0].length);
      const operation = match[2] || match[3];
      uses.push({ file, line: text.slice(0, match.index).split('\n').length,
        area: match[1] === 'sessionStorage' ? 'session' : 'local', direct: Boolean(match[1]),
        access: /^get/.test(operation) ? 'read' : 'write', argument, ...resolve(argument, text) });
    }
  }
  return uses;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const uses = scanStorageKeys(new URL('../static', import.meta.url).pathname);
  const table = new Map();
  for (const use of uses) {
    const id = `${use.area} ${use.kind} ${use.key}`;
    const row = table.get(id) || { r: new Set(), w: new Set() };
    (use.access === 'read' ? row.r : row.w).add(use.file.replace(/^js\//, '').replace(/\.js$/, ''));
    table.set(id, row);
  }
  for (const [id, row] of [...table].sort()) console.log(`${id} | r: ${[...row.r].join(',')} | w: ${[...row.w].join(',')}`);
  console.error(`${uses.length} uses, ${table.size} distinct, ${uses.filter(use => use.kind === 'unresolved').length} unresolved uses, ${uses.filter(use => use.direct).length} direct localStorage/sessionStorage calls`);
}
