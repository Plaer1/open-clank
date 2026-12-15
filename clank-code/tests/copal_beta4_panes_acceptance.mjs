import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const source = fs.readFileSync('static/js/copal.js', 'utf8');
const html = fs.readFileSync('static/index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const page = html.replace('</body>', `<script type="module">
import Copal, { fixture } from '/static/js/copal.js';
window.fixture = { Copal, ...fixture };
</script></body>`);
const fixtureSource = source + '\nexport const fixture = {state,notesFeature};\n';
const request = (req, res) => {
  if (!req.url.startsWith('/api/')) return false;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(req.url.includes('/status')
    ? { account_id:'beta4-pane-fixture', storage_namespace:'user:fixture' }
    : { value:{}, tracks:[], floatingTodos:[] }));
  return true;
};

await withCopalBrowser({ page, overrides:{ '/static/js/copal.js':fixtureSource }, request }, async ({ evaluate, until, cdp }) => {
  await cdp('Emulation.setDeviceMetricsOverride', { width:1500, height:1000, deviceScaleFactor:1, mobile:false });
  await until('Boolean(window.fixture)');
  for (const theme of ['clanker-dark', 'clanker-light']) {
    const icons = await evaluate(`(() => {
      document.body.className = 'theme-${theme}';
      const email = document.querySelector('#rail-copal-launchers #rail-email');
      const peer = document.querySelector('#rail-copal-launchers [data-copal-view="treehouse"]');
      const expanded = document.querySelector('#copal-section #email-section .copal-launcher-icon');
      const expandedPeer = document.querySelector('#copal-section [data-copal-view="treehouse"] .copal-launcher-icon');
      const orb = [...document.querySelectorAll('[data-copal-view="notes"]')].map(node => node.textContent.trim());
      return {
        collapsed: getComputedStyle(email).color === getComputedStyle(peer).color,
        expanded: getComputedStyle(expanded).color === getComputedStyle(expandedPeer).color, orb,
      };
    })()`);
    assert.equal(icons.collapsed, true);
    assert.equal(icons.expanded, true);
    assert(icons.orb.every(label => label.includes('🔮')));
  }

  await evaluate(`(async () => {
    document.getElementById('app-loader')?.remove();
    await fixture.Copal.init();
    fixture.state.docs = ['First', 'Second'].map(id => ({
      id, name:id + '.md', kind:'markdown', text:'# ' + id, readOnly:true, properties:{}, relations:[], links:[],
    }));
    await fixture.Copal.open('notes', false, { deferDocumentIndex:true });
    fixture.notesFeature.open('First');
    const editor = fixture.state.windows.get('notes');
    editor.window.content.style.width = '1300px';
    editor.window.content.style.height = '800px';
    editor.noteWorkspace.right.open = false;
    fixture.notesFeature.render();
  })()`);
  await until('Boolean(document.querySelector("#copal-notes-modal .copal-note-group"))');
  assert.equal(await evaluate('document.querySelector("#copal-notes-modal .copal-workspace-title > span").textContent'), '🔮');
  await evaluate(`(async () => {
    const modals = await import('/static/js/modalManager.js');
    modals.minimize('copal-notes-modal');
  })()`);
  assert.match(await evaluate('document.querySelector(".minimized-dock-chip[data-modal-id=copal-notes-modal]").textContent'), /🔮/u);
  await evaluate(`(async () => {
    const modals = await import('/static/js/modalManager.js');
    modals.restore('copal-notes-modal');
  })()`);

  await evaluate('document.querySelector(".copal-note-group [data-orb-split=right]").click()');
  await until('document.querySelectorAll("#copal-notes-modal .copal-note-group").length === 2');
  await evaluate(`(() => {
    const tree = fixture.state.windows.get('notes').noteWorkspace.root;
    fixture.notesFeature.open('Second', { groupId:tree.children[1].id, intent:'current' });
  })()`);
  await until('fixture.state.windows.get("notes").selected === "Second"');
  await evaluate('document.querySelectorAll(".copal-note-group [data-orb-split=below]")[1].click()');
  await until('document.querySelectorAll("#copal-notes-modal .copal-note-group").length === 3');
  const groups = await evaluate(`[...document.querySelectorAll('#copal-notes-modal .copal-note-group')].map(group => ({
    toolbar:!!group.querySelector('.copal-tab-group-controls'),
    details:group.dataset.groupId === group.querySelector('[data-pane-details]')?.dataset.paneDetails,
    id:group.dataset.groupId,
  }))`);
  assert(groups.every(group => group.toolbar && group.details));

  async function checkDetails(index, title) {
    const point = await evaluate(`(() => {
      const button = document.querySelectorAll('[data-pane-details]')[${index}];
      const rect = button.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, hit:hit?.outerHTML.slice(0,250), covers:button.contains(hit) };
    })()`);
    assert.equal(point.covers, true, JSON.stringify(point));
    const { x,y } = point;
    await cdp('Input.dispatchMouseEvent', { type:'mousePressed', x,y, button:'left', buttons:1, clickCount:1 });
    await cdp('Input.dispatchMouseEvent', { type:'mouseReleased', x,y, button:'left', buttons:0, clickCount:1 });
    const result = await evaluate(`(() => {
      const editor = fixture.state.windows.get('notes');
      return {
        active:editor.window.root.querySelector('.active-group').dataset.groupId,
        name:editor.selected,
        expanded:editor.window.root.querySelector('.active-group [data-pane-details]').getAttribute('aria-expanded'),
      };
    })()`);
    assert.deepEqual(result, { active:groups[index].id, name:title, expanded:'true' });
  }
  await checkDetails(0, 'First');
  await checkDetails(1, 'Second');

  await evaluate('document.querySelectorAll(".copal-note-group [data-editor-new-files-tab]")[2].click()');
  await until('Boolean(document.querySelector(".active-group [data-editor-files-panel]"))');
  const filesPanes = await evaluate(`(async () => {
    const notes = await import('/static/js/copal/notesWorkspace.js');
    const workspace = fixture.state.windows.get('notes').noteWorkspace;
    const groups = notes.workspaceGroups(workspace);
    const left = notes.openWorkspaceFiles(workspace, { groupId:groups[0].id });
    const right = notes.openWorkspaceFiles(workspace, { groupId:groups[2].id });
    return [left.id !== right.id, groups[0].activeLeafId === left.id, groups[2].activeLeafId === right.id];
  })()`);
  assert.deepEqual(filesPanes, [true,true,true]);
  console.log('Copal colors and Orb emoji render. Three pane controls retarget Details and scope Files independently.');
});
