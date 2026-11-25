// Preserve the source hierarchy, including repeated headings and nested bullets.
// Line numbers are one-based parser identities within this document revision.
export function structureProjection(documentName, roots) {
  const nodes = [{id:'source', label:documentName, parentId:null, line:null, kind:'document'}];
  const edges = [];
  function append(children, parentId) {
    for (const child of children) {
      const id = 'line-' + child.line;
      nodes.push({id, parentId, label:child.text, kind:child.kind || 'heading', line:child.line});
      edges.push({from:parentId, to:id, type:'contains'});
      append(child.children, id);
    }
  }
  append(roots, 'source');
  return {nodes, edges};
}
