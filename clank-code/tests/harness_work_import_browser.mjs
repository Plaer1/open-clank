// Run from clank-code. Only the HTTP boundary and memory applet handoff are fixtures.
import assert from 'node:assert/strict';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const page = `<!doctype html><html><body><script type="module">
const html = await fetch('/static/index.html').then(r => r.text());
document.body.replaceChildren(new DOMParser().parseFromString(html, 'text/html').getElementById('settings-modal'));
document.body.dataset.accountId = 'acct-test';
window._isAdmin = false;
window.confirm = () => true;
window.styledConfirm = async () => true;
window.memoryModule = {openImportedBatch: async (id, account) => {window.reviewTarget = {id,account}; return true;}};
const module = await import('/static/js/settings.js');
module.open('services');
const nav = document.querySelector('[data-settings-tab="work-import"]');
nav.click();
window.panel = document.querySelector('[data-work-import]');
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
const json = (res, data, status = 200) => {
  res.writeHead(status, {'Content-Type':'application/json'});
  res.end(JSON.stringify(data));
  return true;
};
await withCopalBrowser({page, request: async (req, res) => {
  if (req.url === '/api/auth/status') return json(res, {authenticated:true,username:'tester',account_id:'acct-test',is_admin:false});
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
}}, async ({until, evaluate}) => {
  await until('window.selectFile && ctrl("[name=harness]").options.length >= 10');
  assert.equal(await evaluate('document.querySelector(\'[data-settings-tab="work-import"]\').classList.contains("admin-only")'), false);
  assert.equal(await evaluate('!!panel.closest("[data-skeleton-key]")'), false);
  const click = selector => evaluate(`ctrl(${JSON.stringify(selector)}).click()`);
  const ready = () => until('ctrl("[data-confirm]") && !ctrl("[data-confirm]").disabled && !ctrl("[data-confirm]").hidden');
  const note = 'Use green folders for drafts.';
  const transcript = 'User: Where are my drafts?\nAssistant: In the green folders.';
  const select = (name, value) => evaluate(`selectFile(${JSON.stringify(name)}, ${JSON.stringify(value)})`);
  await evaluate('choose("[name=harness]", "Pi"); choose("[name=kind]", "chat")');
  await select('drafts.md', transcript);
  await click('[data-preview]');
  await until('panel.textContent.includes("Where are my drafts?")');
  assert.equal(writes.length, 0);

  await evaluate('document.querySelector(\'[data-settings-tab="help"]\').click(); document.querySelector(\'[data-settings-tab="work-import"]\').click()');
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
  await evaluate('choose("[name=kind]", "memory")');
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
});
console.log('Settings import: chat preview, navigation reset, account-scoped submission and memory disclosure, retry and review passed.');
