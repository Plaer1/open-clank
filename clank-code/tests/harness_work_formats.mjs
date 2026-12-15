import assert from 'node:assert/strict';
import { parseHarnessWork } from '../static/js/harnessWorkFormats.js';
import { harnessNames } from '../static/js/harnessModelSettings.js';

const text = x => ({type:'text', text:x});
const user = {role:'user', content:'Hi'};
const answer = {role:'assistant', content:'Hello'};
const wanted = [user, answer];
const ignored = 'omit test fixture';
const pi = [user, {role:'toolResult', content:[text(ignored)]}, {role:'assistant', content:[
  {type:'thinking', thinking:ignored}, text('Hello')]}].map(message => ({type:'message', message}));
const openCode = [user,answer].map(({role,content}) => ({info:{role},parts:[
  {type:'tool', state:{output:ignored}}, {type:'reasoning',text:ignored}, {...text(ignored), synthetic:true}, text(content)]}));
const cases = new Map([
  ['Pi', pi], ['OpenClaw', pi],
  ['Codex', [
    {type:'event_msg',payload:{type:'user_message',message:'Hi'}},
    {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:ignored}]}},
    {type:'event_msg',payload:{type:'agent_message',message:'Hello'}},
    ...wanted.map(({role,content}) => ({type:'response_item',payload:{type:'message',role,
      content:[{type:role==='user'?'input_text':'output_text',text:content}]}})),
    {type:'response_item',payload:{type:'function_call_output', output:ignored}}]],
  ['Claude Code', [
    {type:'user',message:user}, {type:'user',message:{role:'user',content:[{type:'tool_result',content:ignored}]}},
    {type:'user',isMeta:true,message:{...user,content:ignored}},
    {type:'assistant',message:{role:'assistant',content:[{type:'thinking',thinking:ignored},text('Hello')]}}]],
  ['GitHub Copilot', [
    {type:'user.message',data:{content:'Hi'}}, {type:'assistant.message_delta',data:{deltaContent:ignored}},
    {type:'assistant.message',data:{content:'Hello',reasoningText:ignored,toolRequests:[ignored]}}]],
  ['Hermes', {title:'Hermes',messages:[user,{role:'tool',content:ignored},answer]}],
  ['Letta Code', [
    {type:'user',message:user}, {type:'message',message_type:'reasoning_message',reasoning:ignored},
    {type:'message',message_type:'assistant_message',content:[text('Hello')]}]],
  ['Empryo', [user,{role:'assistant',content:ignored,segments:[{type:'reasoning',content:ignored},{type:'text',content:'Hello'}]}]],
  ['OpenCode', {info:{title:'Demo'},messages:openCode}], ['MiMo Code',{info:{title:'Demo'},messages:openCode}]
]);
assert.deepEqual([...cases.keys()].sort(), [...harnessNames].sort());
for (const [name,data] of cases) {
  const input = Array.isArray(data) ? data.map(row => JSON.stringify(row)).join('\n') : JSON.stringify(data);
  const result = parseHarnessWork(name,Array.isArray(data)?'export.jsonl':'export.json',input);
  assert.equal(result.length,1,name);
  assert.deepEqual(result[0].messages,wanted,name);
}
const hermes = ['First','Second'].map(title => JSON.stringify({title,messages:[user]})).join('\n');
assert.deepEqual(parseHarnessWork('Hermes','archive.jsonl',hermes).map(c=>c.title),['First','Second']);
const branches = [{...pi[0],id:'1',parentId:null}, {...pi[2],id:'2',parentId:'1'},
  {type:'message',message:{role:'assistant',content:'Alternative'},id:'3',parentId:'1'}];
assert.deepEqual(parseHarnessWork('Pi','branched.json',JSON.stringify(branches)).map(c=>c.messages),
  [wanted,[user,{role:'assistant',content:'Alternative'}]]);
assert.throws(()=>parseHarnessWork('Pi','incomplete.json',JSON.stringify(branches.slice(1))),/tree/);
assert.throws(()=>parseHarnessWork('Pi','bad.jsonl','{}\n{bad'),/record 2/);
assert.throws(()=>parseHarnessWork('GitHub Copilot','config.json','{"token":"unused"}'),/No user/);
assert.throws(()=>parseHarnessWork('Pi','big.txt','a'.repeat(8*1024*1024+1)),/8 MiB/);
assert.throws(()=>parseHarnessWork('Pi','big-message.txt','User: '+'a'.repeat(1024*1024+1)),/1 MiB/);
const md = '## User\nHi\n## Tool: terminal\nignore\n## Assistant\nHello\n```txt\nUser: example\n```';
assert.deepEqual(parseHarnessWork('Hermes','chat.md',md)[0].messages,
  [user,{role:'assistant',content:'Hello\n```txt\nUser: example\n```'}]);
assert.throws(()=>parseHarnessWork('Hermes','notes.md','Some unlabelled notes'),/No user/);

// Synthetic multi-turn records shaped from the December 2 upstream formats.
const turns = [user, answer, {role:'user',content:'Next'}, {role:'assistant',content:'Done'}];
const parse = (name,rows) => parseHarnessWork(name,'work.jsonl',rows.map(r=>JSON.stringify(r)).join('\n'));
const event = (type, message) => ({type:'event_msg',payload:{type,message}});
assert.deepEqual(parse('Codex',[
  {type:'session_meta',payload:{id:'sample',forked_from_id:'external',history_base:{ordinal_exclusive:8}}},
  event('user_message','Hi'), event('agent_message','Hello'),
  event('user_message','Removed'),event('agent_message','Removed reply'),{type:'event_msg',payload:{type:'thread_rolled_back',num_turns:1}},
  {type:'response_item',payload:{type:'function_call_output',output:'tool only'}},
  event('user_message','Next'),event('agent_message','Done'),
])[0].messages, turns);
assert.throws(()=>parse('Codex',[{type:'event_msg',payload:{type:'thread_rolled_back',num_turns:2}},event('user_message','Hello')]),/earlier turns/);
assert.deepEqual(parse('Hermes',[{id:'continued',title:'Two turns',lineage_session_ids:['earlier','continued'],
  segments:[{messages:[{role:'assistant',content:'internal mirror'}]}],messages:[
    {...user,active:0,compacted:1},answer,{role:'assistant',content:'undone',active:0,compacted:0},
    {role:'tool',content:'private result'},...turns.slice(2)]}])[0].messages,turns);
const piRows = [{type:'session',version:3,id:'sample',parentSession:'/never/read'},
  ...turns.map((message,i)=>({type:'message',id:String(i),parentId:i?String(i-1):null,message})),
  {type:'context_edit',id:'e',parentId:'3',targetId:'0',replacement:{content:'model context only'}},
  {type:'compaction',id:'s',parentId:'e',summary:'private context'},
  {type:'message',id:'t',parentId:'s',message:{role:'toolResult',content:[text('tool only')]}}];
assert.deepEqual(parse('Pi',piRows)[0].messages,turns);
const entries=[...piRows.slice(1,5),
  {type:'message',id:'mirror',parentId:'3',message:{role:'assistant',provider:'openclaw',model:'delivery-mirror',content:'Done'}},
  {type:'leaf',id:'rewind',targetId:'1',parentId:'mirror'},
  {type:'message',id:'branch',parentId:'rewind',message:{role:'user',content:'Alternative 🌿'}}];
const envelope={header:{type:'session',id:'s'},entries,systemPrompt:'Never import',tools:[{name:'ignored'}],leafId:'branch'};
const html='<script>throw new Error("never execute")</script><script\n id="session-data"\n type="application/json"\n>'+
  Buffer.from(JSON.stringify(envelope)).toString('base64')+'</script>';
assert.deepEqual(parseHarnessWork('OpenClaw','session.html',html).map(x=>x.messages),
  [turns,[user,answer,{role:'user',content:'Alternative 🌿'}]]);
assert.throws(()=>parseHarnessWork('OpenClaw','session.html',html+html),/one transcript/);
const init=conversation_id=>({type:'system',subtype:'init',session_id:'same-agent',conversation_id});
const reply=(result,conversation_id)=>({type:'result',subtype:'success',result,session_id:'same-agent',conversation_id});
assert.deepEqual(parse('Letta Code',[init('one'),{type:'user',session_id:'same-agent',message:user},
  {type:'message',message_type:'assistant_message',content:'Hello',session_id:'same-agent'},reply('Hello','one'),
  {type:'user',session_id:'same-agent',message:turns[2]},{type:'stream_event',event:{message_type:'reasoning_message',reasoning:'hidden'}},reply('Done','one'),
  init('two'),{type:'user',session_id:'same-agent',message:{role:'user',content:'Separate'}}]).map(c=>c.messages),
  [turns,[{role:'user',content:'Separate'}]]);

assert.deepEqual(parse('OpenClaw', [entries[0], {type:'leaf',id:'marker',parentId:'0',targetId:'0'},
  {...entries[1],parentId:'marker'}]).map(c=>c.messages), [wanted]);
console.log('10 legacy formats and 5 current multi-turn fixtures passed.');
