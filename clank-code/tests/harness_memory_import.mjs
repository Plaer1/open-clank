import assert from 'node:assert/strict';
import {prepareHarnessMemory, submitHarnessMemory, openHarnessMemoryReview} from '../static/js/harnessMemoryImport.js';

const prepare = (filename, text) => prepareHarnessMemory('Letta Code', filename, text);
assert.deepEqual(prepare('path/memory.markdown', 'note'), {name:'memory.md', text:'note'});
const block = {label:'project', value:'orange', metadata:'excluded'};
for (const json of [block, [block], {memory_blocks:[block], env:{ignored:'ignored'}}]) {
  assert.deepEqual(prepare('letta.json', JSON.stringify(json)), {name:'letta.txt', text:'project\norange'});
}
assert.throws(() => prepare('auth.json', JSON.stringify({access_token:'fiction'})), /Letta memory blocks/);
assert.throws(() => prepare('memory.md', 'binary\0'), /UTF-8/);
assert.throws(() => prepare('memory.md', 'x'.repeat(300001)), /split/);
assert.throws(() => prepareHarnessMemory('Codex', 'config.json', '{"anything":true}'), /Markdown/);

globalThis.document = {body:{dataset:{accountId:'example'}}};
const source = 'x'.repeat(14999) + '🌟' + 'y'.repeat(12);
const item = prepare('MEMORY.md', source);
const options = {account:'example', actionKey:'0b3cdfd1-5b6e-4716-b484-651105fe109d'};
let requests = 0;
globalThis.fetch = async (url, init) => {
  requests++;
  assert.equal(url, '/api/memory/import-batches');
  assert.equal(init.headers['X-OpenClank-Account'], 'example');
  assert.equal(init.body.get('action_key'), options.actionKey);
  assert.equal(init.body.get('session'), null);
  const parts = init.body.getAll('files');
  assert.equal(parts.length, 2);
  assert.equal(parts[0].name, 'MEMORY.md.part-1.txt');
  assert.equal((await Promise.all(parts.map(f=>f.text()))).join(''), source);
  return Response.json({batch_id:'B',state:'awaiting_review',review_counts:{pending:2},
    items:[{state:'failed_terminal',error:{message:'Select a Memery model.'}}]});
};
await assert.rejects(submitHarnessMemory(item,{...options,account:'previous'}), /account changed/);
assert.equal(requests, 0);
assert.deepEqual(await submitHarnessMemory(item,options),
  {batchId:'B',state:'awaiting_review',pending:2,problems:['Select a Memery model.']});
await submitHarnessMemory(item,options);
globalThis.window = {memoryModule:{openImportedBatch:async(id,account)=>id==='B' && account==='example'}};
await openHarnessMemoryReview('B','example');
await assert.rejects(openHarnessMemoryReview('B','previous'), /original Memery/);

const rows = [{summary:'Current',details:'Active detail',hidden:0,superseded_by:null},
  {summary:'Removed',details:'Hidden',hidden:true,superseded_by:null},
  {summary:'Outdated',details:'Superseded',hidden:0,superseded_by:'replacement'}];
assert.equal(prepareHarnessMemory('Empryo','rows.json',JSON.stringify(rows)).text,'Current\nActive detail');
const session = [{type:'session',version:3,id:'session'},
  {id:'a',type:'compaction',parentId:null,summary:'First'},
  {id:'b',type:'compaction',parentId:'a',summary:'Other branch'},
  {id:'c',type:'compaction',parentId:'a',summary:'Current branch',systemMessage:{content:'Private system'}},
  {id:'d',type:'message',parentId:'c',message:{role:'assistant',content:'Omitted'}}];
const pi = values => prepareHarnessMemory('Pi','work.jsonl',values.map(v=>JSON.stringify(v)).join('\n'));
assert.equal(pi(session).text,'Current branch');
assert.throws(()=>pi([...session,{type:'context_edit',id:'e',parentId:'d'}]), /context edits/);
assert.throws(()=>pi([{type:'session',version:3,id:'s'},{type:'compaction',id:'orphan',parentId:'missing',summary:'Unverified'}]),/incomplete/);
