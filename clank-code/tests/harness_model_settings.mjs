import assert from 'node:assert/strict';
import {harnessNames, readHarnessModel, matchingRoutes} from '../static/js/harnessModelSettings.js';
const cases = [
  ['GitHub Copilot', '{// model\n"model":"gpt-demo",}', 'github-copilot', 'gpt-demo'],
  ['OpenClaw', '{"agents":{"defaults":{"model":{"primary":"deepseek/demo"}}}}', 'deepseek', 'demo'],
  ['Codex', 'model_provider = "deepseek"\nmodel = "demo"\n[profiles.other]\nmodel = "unused"', 'deepseek', 'demo'],
  ['Claude Code', '{"model":"claude-demo"}', 'anthropic', 'claude-demo'],
  ['Hermes', 'model:\n  provider: deepseek\n  default: demo\n', 'deepseek', 'demo'],
  ['Letta Code', '{"recentModels":["deepseek/demo","unused"]}', 'deepseek', 'demo'],
  ['Empryo', '{"defaultModel":"deepseek/demo"}', 'deepseek', 'demo'],
  ['OpenCode', '{"model":"deepseek/demo"}', 'deepseek', 'demo'],
  ['Pi', '{"defaultProvider":"openrouter","defaultModel":"deepseek/demo"}', 'openrouter', 'deepseek/demo'],
  ['MiMo Code', '{"model":"deepseek/demo"}', 'deepseek', 'demo'],
];
assert.equal(cases.length, harnessNames.length);
for (const [name, text, provider, model] of cases) {
  assert.deepEqual(readHarnessModel(name, text), {provider,model});
}
assert.equal(readHarnessModel('Codex','[profiles.demo]\nmodel = "demo"'), null);
assert.equal(readHarnessModel('GitHub Copilot','{"users":[]}'), null);
const route = {provider_family_id:'github-copilot', provider_model_id:'demo', model_id:'demo', provider_model_route_id:'route', operations:['chat.stream']};
const catalog = [{endpoint_id:'endpoint', endpoint_name:'Copilot',catalog:[route]}];
const pref = {model:'demo',provider:'github-copilot'};
assert.equal(matchingRoutes(pref,catalog)[0].model,'route');
assert.deepEqual(matchingRoutes({...pref,provider:'openai'},catalog),[]);
for(const patch of [{compatible:false},{hidden:true},{entitled:false},{operations:['image.generate']}]) {
  assert.deepEqual(matchingRoutes(pref,[{...catalog[0],catalog:[{...route,...patch}]}]),[]);
}

assert.deepEqual(readHarnessModel('Pi', '{"defaultModel":"team/demo"}'), {model:'team/demo',provider:null});
assert.equal(readHarnessModel('Pi', '{"defaultProvider":false,"defaultModel":"demo"}'), null);

for (const entry of ['"openrouter/deepseek/demo"', '{"primary":"openrouter/deepseek/demo","fallbacks":["not-used"]}']) {
  assert.deepEqual(readHarnessModel('OpenClaw', entry), {provider:'openrouter',model:'deepseek/demo'});
}
assert.equal(readHarnessModel('OpenClaw', '{"fallbacks":["unused"]}'), null);
assert.deepEqual(readHarnessModel('Hermes', 'model: "deepseek/demo" # lightweight\r\n'), {provider:'deepseek',model:'demo'});
assert.deepEqual(readHarnessModel('Hermes', 'model:\r\n  metadata:\r\n    provider: other\r\n  default: deepseek/demo\r\n'), {provider:'deepseek',model:'demo'});

const {parsePortableExport} = await import('../static/js/skeletonKey.js');
const portable = {provider:'demo',api_key:'disposable-example'};
assert.equal(parsePortableExport('\uFEFF' + JSON.stringify(portable),'demo'), portable.api_key);
for (const invalid of [null, [], {...portable,provider:'wrong'}, {...portable,extra:'discard'}, {...portable,api_key:'a\nb'}, {...portable,api_key:' '}, {oauth:'example'}]) {
  assert.throws(() => parsePortableExport(JSON.stringify(invalid),'demo'));
}
