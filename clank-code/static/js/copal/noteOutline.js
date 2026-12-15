export function outlineEntries(text) {
  const source = String(text || '');
  const lines = source.split('\n');
  const entries = [];
  let offset = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(lines[index]);
    if (match) entries.push({ line:index + 1, level:match[1].length, text:match[2], from:offset, to:offset + lines[index].length });
    offset += lines[index].length + 1;
  }
  return entries;
}

function sectionFor(entries, index, lineCount) {
  const entry = entries[index];
  let endLine = lineCount + 1;
  for (let next = index + 1; next < entries.length; next += 1) {
    if (entries[next].level <= entry.level) { endLine = entries[next].line; break; }
  }
  return { ...entry, endLine };
}

export function moveHeadingSection(text, line, direction) {
  const source = String(text || '');
  const lines = source.split('\n');
  const entries = outlineEntries(source);
  const index = entries.findIndex((entry) => entry.line === Number(line));
  if (index < 0 || ![-1, 1].includes(Number(direction))) return source;
  const current = sectionFor(entries, index, lines.length);
  if (direction < 0) {
    let target = index - 1;
    while (target >= 0 && entries[target].level > current.level) target -= 1;
    if (target < 0) return source;
    const targetSection = sectionFor(entries, target, lines.length);
    const block = lines.slice(current.line - 1, current.endLine - 1);
    const remainder = [...lines.slice(0, current.line - 1), ...lines.slice(current.endLine - 1)];
    remainder.splice(targetSection.line - 1, 0, ...block);
    return remainder.join('\n');
  }
  let target = index + 1;
  while (target < entries.length && entries[target].level > current.level) target += 1;
  if (target >= entries.length) return source;
  const targetSection = sectionFor(entries, target, lines.length);
  const block = lines.slice(current.line - 1, current.endLine - 1);
  const remainder = [...lines.slice(0, current.line - 1), ...lines.slice(current.endLine - 1)];
  const removedBeforeTarget = current.endLine - current.line;
  const insertion = targetSection.endLine - 1 - removedBeforeTarget;
  remainder.splice(insertion, 0, ...block);
  return remainder.join('\n');
}

export function moveHeadingSectionTo(text, fromLine, targetLine) {
  const source = String(text || '');
  const lines = source.split('\n');
  const entries = outlineEntries(source);
  const fromIndex = entries.findIndex((entry) => entry.line === Number(fromLine));
  const targetIndex = entries.findIndex((entry) => entry.line === Number(targetLine));
  if (fromIndex < 0 || targetIndex < 0 || fromIndex === targetIndex) return source;
  const current = sectionFor(entries, fromIndex, lines.length);
  const target = sectionFor(entries, targetIndex, lines.length);
  if (target.line >= current.line && target.line < current.endLine) return source;
  const block = lines.slice(current.line - 1, current.endLine - 1);
  const remainder = [...lines.slice(0, current.line - 1), ...lines.slice(current.endLine - 1)];
  const removed = block.length;
  const insertion = target.line < current.line ? target.line - 1 : target.endLine - 1 - removed;
  remainder.splice(Math.max(0, insertion), 0, ...block);
  return remainder.join('\n');
}

export function outlineTree(entries) {
  const root = { line: 0, level: 0, text: '', kind: 'heading', children: [] };
  const stack = [root];
  for (const entry of entries) {
    const node = { ...entry, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].level >= entry.level) {
      stack.pop();
    }
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  return root.children;
}

export function flattenTree(nodes, result = []) {
  for (const node of nodes) {
    result.push(node);
    if (node.children?.length) flattenTree(node.children, result);
  }
  return result;
}

export function reparentHeading(text, line, newLevel) {
  const source = String(text || '');
  const lines = source.split('\n');
  const entries = outlineEntries(source);
  const index = entries.findIndex((entry) => entry.line === Number(line));
  if (index < 0) return source;
  const level = Math.max(1, Math.min(6, Number(newLevel)));
  const lineIdx = entries[index].line - 1;
  lines[lineIdx] = `${'#'.repeat(level)} ${entries[index].text}`;
  return lines.join('\n');
}
