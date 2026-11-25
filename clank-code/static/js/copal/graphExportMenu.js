import { sourceGraphExportSnapshot, graphExportFormats, downloadGraphSnapshot } from './codeGraphExport.js';

// The snapshot is made only when the user requests an export. Its stable JSON
// signature also detects a changed source or filter before the download.
export function mountSourceGraphExport(host, projection) {
  const doc = host.ownerDocument;
  const section = doc.createElement('div');
  const panel = doc.createElement('section');
  panel.className = 'code-map-diagnostics';
  panel.hidden = true;
  function button(label, action) {
    const element = doc.createElement('button');
    element.type = 'button';
    element.className = 'copal-btn';
    element.textContent = label;
    element.addEventListener('click',action);
    return element;
  }
  const launch = button('Export current graph…',show);
  launch.setAttribute('aria-expanded','false');
  section.append(launch,panel);
  host.append(section);
  function close() {
    panel.hidden = true;
    panel.replaceChildren();
    launch.setAttribute('aria-expanded','false');
    launch.focus();
  }
  function show() {
    if (!section.isConnected) return;
    const current = () => sourceGraphExportSnapshot(projection());
    const snapshot = current();
    // Layout may continue settling while the menu is open. Export the captured
    // positions, and require the displayed items/relationships to stay current.
    const signature = value => JSON.stringify([value.view,value.nodes,value.edges]);
    const frozen = signature(snapshot);
    const info = doc.createElement('p');
    info.textContent = snapshot.nodes.length+' displayed items · '+snapshot.edges.length+' connections';
    const format = doc.createElement('select');
    format.setAttribute('aria-label','Export format');
    for (const [id,label] of graphExportFormats(snapshot)) {
      const option=doc.createElement('option');
      option.value=id;
      option.textContent=label;
      format.append(option);
    }
    const save = button('Save',()=>{
      if (!section.isConnected) return;
      if (signature(current())!==frozen) {
        info.textContent='Graph changed. Open a fresh export preview.';
        save.disabled=true;
        return;
      }
      downloadGraphSnapshot(snapshot,format.value);
      close();
    });
    panel.replaceChildren(info,format,save,button('Cancel',close));
    panel.hidden=false;
    launch.setAttribute('aria-expanded','true');
    format.focus();
  }
  return { show,dispose:()=>section.remove() };
}
