// Only disposable files, a throwaway browser profile and a same-origin HTTP fixture.
import assert from 'node:assert/strict';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

const page = `<!doctype html><body><script type="module">
const html = await fetch('/static/index.html').then(response => response.text());
document.body.replaceChildren(new DOMParser().parseFromString(html, 'text/html').getElementById('settings-modal'));
window._isAdmin = true;
window.accept = false;
window.confirm = () => window.accept;
window.settings = await import('/static/js/settings.js');
settings.open('system');
window.get = key => document.querySelector('[data-skeleton-key] [data-' + key + ']');
window.pick = (key, data) => {
  const transfer = new DataTransfer();
  transfer.items.add(new File([JSON.stringify(data)], 'fixture.json', {type:'application/json'}));
  get(key).files = transfer.files;
  get(key).dispatchEvent(new Event('change',{bubbles:true}));
};
</script></body>`;

let reads = 0;
const posts = [];
const base = '/api/v1/providers/skeleton-key';
await withCopalBrowser({page, request: async (req,res) => {
  if (!req.url.startsWith('/api/')) return false;
  let response = {};
  let status = 200;
  if (req.url === base + '/destinations') {
    reads++;
    response = {owner:'test-user',account:'test-account', connections:reads === 1 ? [] : [{id:'fixture',provider:'deepseek',label:'Fixture'}]};
  } else if (req.url === base + '/fixture') {
    let body = '';
    for await (const chunk of req) body += chunk;
    posts.push({body:JSON.parse(body),headers:req.headers});
    status = posts.length === 1 ? 503 : 200;
    response = {imported:status === 200};
  }
  res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(response));
  return true;
}}, async ({until,evaluate}) => {
  await until('window.pick && get("start")?.onclick');
  const click = key => evaluate('get(' + JSON.stringify(key) + ').click()');
  await click('start');
  assert.equal(await evaluate('get("review").hidden'),true);
  assert.equal(reads,0);
  await evaluate('window.accept = true');
  await click('start');
  await until('!get("review").hidden');
  assert.equal(await evaluate('get("no-connection").hidden'),false);
  await click('provider-setup');
  await until('get("review").hidden');
  await evaluate('document.querySelector(\'[data-settings-tab="system"]\').click()');
  await click('start');
  await until('!get("key-fields").hidden && !get("review").hidden');
  await evaluate('pick("file",{provider:"other",api_key:"fixture-only"})');
  await click('import');
  await until('get("status").textContent.includes("Expected a JSON")');
  assert.equal(posts.length,0);
  await evaluate('pick("file",{provider:"deepseek",api_key:"fixture-only"}); window.accept = false');
  await click('import');
  assert.equal(posts.length,0);
  await evaluate('window.accept = true');
  await click('import');
  await until('get("status").textContent.includes("503")');
  await click('import');
  await until('get("status").textContent.includes("API key imported")');
  assert.equal(posts.length,2);
  assert.equal(posts[0].headers['idempotency-key'], posts[1].headers['idempotency-key']);
  assert.equal(posts[1].headers['x-openclank-account'],'test-account');
  assert.equal(posts[1].headers['x-openclank-provider'],'deepseek');
  assert.deepEqual(posts[1].body,{label:'Imported API key',api_key:'fixture-only'});
  assert.equal(await evaluate('get("file").files.length'),0);
  assert.equal(await evaluate('document.body.textContent.includes("fixture-only")'),false);
});
