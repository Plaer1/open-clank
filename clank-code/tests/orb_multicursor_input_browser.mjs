import assert from 'node:assert/strict';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const page = `<!doctype html><meta charset="utf-8"><body><main id="app"></main></body>`;

await withCopalBrowser({ page }, async ({ evaluate, cdp }) => {
  // Use Chromium input events so a command that exists but is never reached from the UI fails here.
  await evaluate(`(async () => {
    const {createSourceEditor} = await import('/static/js/copal/codemirror.js');
    const host = document.getElementById('app');
    host.style.cssText = 'width:700px;height:220px';
    window.edit = createSourceEditor({parent:host, doc:'word xx word', language:'Plain text'});
    await edit.languageReady;
    edit.focus();
  })()`);
  const clickAt = async (pos, modifiers) => {
    const {x,y} = await evaluate(`(() => {const b = edit.view.coordsAtPos(${pos}); return {x:b.left,y:(b.top+b.bottom)/2};})()`);
    for (const type of ['mousePressed','mouseReleased']) await cdp('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1,modifiers});
  };
  const modKey = async (key, code, windowsVirtualKeyCode, modifiers) => {
    for (const type of ['keyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode,modifiers});
  };
  await clickAt(1,0);
  await clickAt(9,1);
  assert.equal(await evaluate('edit.getSelection().ranges.length'),2);
  await modKey('d','KeyD',68,2);
  assert.deepEqual(await evaluate('edit.selectedTexts()'),['word','word']);
  await cdp('Input.insertText',{text:'Z'});
  assert.equal(await evaluate('edit.getValue()'),'Z xx Z');
  await modKey('z','KeyZ',90,2);
  assert.equal(await evaluate('edit.getValue()'),'word xx word');
  const split = await evaluate(`(async () => {
    const ws = await import('/static/js/copal/notesWorkspace.js');
    const doc = {id:'note',name:'example.md',kind:'note',text:edit.getValue()};
    const selections = edit.getSelection();
    const state = ws.normalizeNotesWorkspace({version:ws.NOTES_WORKSPACE_VERSION,root:{type:'group',id:'group',tabs:[{type:'leaf',id:'leaf',docId:'note',selection:selections}]},activeLeafId:'leaf'},[doc],'note');
    const peer = ws.splitWorkspaceLeaf(state,state.root.id,'leaf',doc,'horizontal');
    const copy = structuredClone(peer.selection);
    const {createSourceEditor} = await import('/static/js/copal/codemirror.js');
    const host = document.body.appendChild(document.createElement('div'));
    const sibling = createSourceEditor({parent:host,doc:doc.text,selection:peer.selection,language:'Plain text'});
    await sibling.languageReady;
    sibling.setSelection({anchor:0,head:0});
    peer.selection = sibling.getSelection();
    const restored = ws.normalizeNotesWorkspace(JSON.parse(ws.serializeNotesWorkspace(state)),[doc],'note');
    const ranges = ws.workspaceLeaves(restored).map(leaf=>leaf.selection.ranges);
    sibling.destroy(); host.remove();
    return {copy:copy.ranges,ranges};
  })()`);
  assert.deepEqual(split.copy,[{anchor:0,head:4},{anchor:8,head:12}]);
  assert.deepEqual(split.ranges,[split.copy,[{anchor:0,head:0}]]);
  const measured = await evaluate(`(() => {
    const source = 'line of text with a token\\n'.repeat(70000);
    edit.setValue(source);
    edit.setSelection({anchor:20,head:25});
    const started = performance.now();
    edit.selectAllMatches('token');
    return {elapsed:performance.now()-started, ranges:edit.getSelection().ranges.length, size:source.length,
      lines:edit.view.dom.querySelectorAll('.cm-line').length};
  })()`);
  assert.equal(measured.ranges,1000);
  assert.ok(measured.lines < 1000, 'the rendered document must remain virtualized');
  assert.ok(measured.elapsed < 2000, 'bounded selection should finish within two seconds');
  console.log('Multi-selection measurement',measured);
});
