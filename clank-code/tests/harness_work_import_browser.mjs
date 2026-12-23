// Run from clank-code. Only the HTTP boundary and memory applet handoff are fixtures.
import assert from 'node:assert/strict';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/static/style.css"></head><body><script type="module">
const html = await fetch('/static/index.html').then(r => r.text());
document.body.replaceChildren(new DOMParser().parseFromString(html, 'text/html').getElementById('settings-modal'));
document.body.dataset.accountId = 'acct-test';
window._isAdmin = false;
window.confirm = () => true;
window.styledConfirm = async () => true;
window.memoryModule = {openImportedBatch: async (id, account) => {window.reviewTarget = {id,account}; return true;}};
const module = await import('/static/js/settings.js');
window.openSettingsFixture = module.open;
module.open('work-import');
window.importPanel = kind => window.panel = document.querySelector('[data-work-import="' + kind + '"]');
window.panel = importPanel('chat');
window.ctrl = selector => panel.querySelector(selector);
window.choose = (selector, value) => {
  const input = ctrl(selector); input.value = value; input.dispatchEvent(new Event('change', {bubbles:true}));
};
window.selectFile = (name, text) => {
  const files = new DataTransfer();
  files.items.add(new File([text], name, {type:'text/plain'}));
  const input = ctrl('[type=file]');
  input.files = files.files; input.dispatchEvent(new Event('change', {bubbles:true}));
};
</script></body></html>`;

const writes = [];
let saved = false;
let retryMemory = true;
let waitForAccount;
const json = (res, data, status = 200) => {
  res.writeHead(status, {'Content-Type':'application/json'});
  res.end(JSON.stringify(data));
  return true;
};
await withCopalBrowser({page, request: async (req, res) => {
  if (req.url === '/api/auth/status') {
    if (waitForAccount) await waitForAccount;
    return json(res, {authenticated:true,username:'tester',account_id:'acct-test',is_admin:false});
  }
  if (req.method === 'POST' && ['/api/harness-work/chats','/api/memory/import-batches'].includes(req.url)) {
    let body = '';
    for await (const chunk of req) body += chunk;
    writes.push({url:req.url, account:req.headers['x-openclank-account'],body});
    if (req.url.endsWith('/chats')) {
      const already = saved;
      saved = true;
      return json(res, {id:'fixture-chat',created:!already});
    }
    if (retryMemory) {
      retryMemory = false;
      return json(res, {detail:'Disposable service interruption'}, 503);
    }
    return json(res,{batch_id:'memory-fixture',state:'awaiting_review',items:[],review_counts:{pending:1}});
  }
  if (req.url.startsWith('/api/')) return json(res,{});
  return false;
}}, async ({until, evaluate, cdp}) => {
  await until('window.selectFile && ctrl("[name=harness]")?.options.length >= 10');
  assert.equal(await evaluate('document.querySelector(\'[data-settings-tab="work-import"]\')'), null);
  await until('document.activeElement?.id === "settings-import-work"');
  assert.equal(await evaluate('!!panel.closest("[data-skeleton-key]")'), false);
  const click = selector => evaluate(`ctrl(${JSON.stringify(selector)}).click()`);
  const ready = () => until('ctrl("[data-confirm]") && !ctrl("[data-confirm]").disabled && !ctrl("[data-confirm]").hidden');
  const note = 'Use green folders for drafts.';
  const transcript = 'User: Where are my drafts?\nAssistant: In the green folders.';
  const select = (name, value) => evaluate(`selectFile(${JSON.stringify(name)}, ${JSON.stringify(value)})`);
  await evaluate('choose("[name=harness]", "Pi")');
  await select('drafts.md', transcript);
  await click('[data-preview]');
  await until('panel.textContent.includes("Where are my drafts?")');
  assert.equal(writes.length, 0);

  await evaluate('openSettingsFixture("help"); openSettingsFixture("integrations"); importPanel("chat")');
  assert.equal(await evaluate('ctrl("[type=file]").files.length'), 0);
  await select('drafts.md', transcript);
  await click('[data-preview]');
  await ready();
  await click('[data-confirm]');
  await until('/1 imported/.test(ctrl("[data-status]").textContent)');
  assert.equal(writes[0]?.url, '/api/harness-work/chats');
  assert.equal(writes[0].account, 'acct-test');
  assert.deepEqual(JSON.parse(writes[0].body).messages, [
    {role:'user',content:'Where are my drafts?'}, {role:'assistant',content:'In the green folders.'},
  ]);
  await evaluate('openSettingsFixture("import-memory"); importPanel("memory")');
  await until('ctrl("[name=harness]")?.options.length >= 10');
  await until('document.activeElement?.id === "settings-import-memory"');
  await click('[data-preview]');
  assert.match(await evaluate('ctrl("[data-status]").textContent'), /nonempty/);
  let releaseAccount;
  waitForAccount = new Promise(resolve => { releaseAccount = resolve; });
  await select('discarded.md', note);
  await click('[data-preview]');
  await evaluate('openSettingsFixture("integrations"); openSettingsFixture("memery")');
  releaseAccount();
  waitForAccount = null;
  assert.equal(await evaluate('ctrl("[type=file]").files.length'), 0);
  assert.equal(await evaluate('ctrl("[data-items]").childElementCount'), 0);
  await select('notes.md', note);
  await click('[data-preview]');
  await until(`panel.textContent.includes(${JSON.stringify(note)})`);
  assert.equal(writes.length, 1);
  assert.match(await evaluate('ctrl("[data-disclosure]").textContent'), /configured Memery model/);
  assert.equal(await evaluate('ctrl("[data-disclosure]").hidden'), false);
  await ready();
  await click('[data-confirm]');
  await until('ctrl("[data-status]").textContent.includes("Disposable service interruption")');
  assert.equal(await evaluate('ctrl("[data-review]").hidden'), true);
  await ready();
  await click('[data-confirm]');
  await until('!ctrl("[data-review]").hidden');
  const actionKey = body => body.match(/name="action_key"\r\n\r\n([a-f0-9]+)/)?.[1];
  assert.match(actionKey(writes[1].body), /^[a-f0-9]{32}$/);
  assert.equal(actionKey(writes[1].body), actionKey(writes[2].body));
  assert.equal(writes[2]?.url, '/api/memory/import-batches');
  assert.equal(writes[1]?.url, '/api/memory/import-batches');
  assert.equal(writes[1].account, 'acct-test');
  assert.ok(writes[1].body.includes(note));
  await click('[data-review]');
  await until('window.reviewTarget');
  assert.deepEqual(await evaluate('window.reviewTarget'), {id:'memory-fixture',account:'acct-test'});

  await evaluate('openSettingsFixture("integrations"); importPanel("chat")');
  await select('drafts.md', transcript);
  const size = width => evaluate(`Object.assign(document.querySelector(".settings-modal-content").style,{width:"${width}px",maxWidth:"none",boxSizing:"content-box"})`);
  await cdp('Emulation.setDeviceMetricsOverride', {width:1200,height:860,deviceScaleFactor:1,mobile:false});
  for (const width of [320,390,620,621,819,820,1040]) {
    for (const theme of ['clanker-light','clanker-dark']) {
      await size(width);
      await evaluate(`document.body.className = "theme-${theme}"; document.documentElement.dir = "${theme.endsWith('dark') ? 'rtl':'ltr'}"`);
      const narrow = width <= 620;
      await until(`document.querySelector(".settings-navigation-toggle").hidden === ${!narrow}`);
      await until(`document.querySelector(".settings-view-toggle").hidden === ${width < 820}`);
      if (narrow) await evaluate('document.querySelector(".settings-navigation-toggle").click()');
      assert.deepEqual(await evaluate(
        `[...document.querySelectorAll(".settings-sidebar, .settings-panels")].filter(node => node.offsetWidth).map(node => node.scrollWidth <= node.clientWidth)`
      ), [true, true], `${width}px ${theme}`);
      if (narrow) {
        await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
        assert.equal(await evaluate('document.activeElement.className.includes("settings-navigation-toggle")'), true);
        assert.equal(await evaluate('document.querySelector("#settings-sidebar").hidden'), true);
      }
      assert.equal(await evaluate(`document.querySelector('[data-work-import="chat"] input[type="file"]').files.length`), 1);
    }
  }
  await evaluate('document.querySelector(".settings-view-toggle").click()');
  assert.equal(await evaluate('document.querySelectorAll("#settings-categories .settings-tile").length'), 16);
  await evaluate(`document.querySelector('#settings-categories [data-settings-field="settings-import-memory"]').click()`);
  await until('document.activeElement?.id === "settings-import-memory"');
  await evaluate(`{const input = document.querySelector("#settings-finder"); input.value = "import work"; input.dispatchEvent(new Event("input"));}`);
  await evaluate('document.querySelector("#settings-search-results button").click()');
  await until('document.activeElement?.id === "settings-import-work"');
  assert.equal(await evaluate('document.querySelector("#settings-finder").value'), 'import work');
  await evaluate(`{const input = document.querySelector("#settings-finder"); input.value = "skeleton key"; input.dispatchEvent(new Event("input"));}`);
  assert.equal(await evaluate('document.querySelectorAll("#settings-search-results button").length'), 0);
  await cdp('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await evaluate(`{
    document.querySelector(".settings-modal-content").removeAttribute("style");
    document.documentElement.classList.add("ui-scale-125");
    document.querySelector('#settings-sidebar [data-settings-tab="services"] span').textContent =
      "Donaudampfschifffahrtsgesellschaftskapitänsmodellverwaltungsoberfläche";
  }`);
  await until('!document.querySelector(".settings-navigation-toggle").hidden');
  await evaluate('document.querySelector(".settings-navigation-toggle").click()');
  assert.equal(await evaluate('document.querySelector(".settings-navigation-toggle").closest("[inert]")'), null);
  await evaluate('document.querySelector(".settings-navigation-toggle").click()');
  assert.equal(await evaluate('document.querySelector("#settings-sidebar").hidden'), true);
  await evaluate('document.querySelector(".settings-navigation-toggle").click(); document.querySelector(".settings-navigation-toggle").focus()');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers:8});
  assert.equal(await evaluate('document.activeElement.dataset.settingsTab'), 'advanced');
  assert.equal(await evaluate('document.querySelector("#settings-sidebar").scrollWidth <= document.querySelector("#settings-sidebar").clientWidth'), true);
});
console.log('Settings import and navigation passed, including narrow, wide, RTL, zoom and keyboard drawer checks.');
