import assert from 'node:assert/strict';
import {discoverChatMetaplan} from '../static/js/chatMetaplan.js';

const dir = '.clanker/futures';
const revision = {kind:'hostFingerprint',value:'v1'};
function fixture(docs, options = {}) {
  const queries = [], opened = [];
  const folder = {id:'folder',ref:'folderRef',kind:'folder',provider:'host',name:'futures',capabilities:['children']};
  const file = name => ({id:name, ref:name, kind:'file', provider:'host', name:name.split('/').at(-1),
    size:Buffer.byteLength(docs[name] || ''), revision});
  return {queries, opened, client:{
    async workspaceResource(id,path) {
      queries.push(path);
      if (options.deny) throw Object.assign(Error(),{status:403});
      const name = path.slice(dir.length+1);
      if (path !== dir && !Object.hasOwn(docs,name)) throw Object.assign(Error(),{status:404});
      return {workspace:{id,revision:1},generation:1,resource:path === dir ? folder : file(name),
        parent: options.wrongParent ? {id:'other'} : folder};
    },
    async children(ref,{limit,cursor}) {
      assert.equal(ref,folder.ref);
      const page = Object.keys(docs).filter(name => !name.includes('/')).map(file);
      const start = Number(cursor || 0), end = start+limit;
      return {parent_id:folder.id, entries:page.slice(start,end),next_cursor:page.length>end?String(end):null};
    },
    async openResource(ref,{expectedRevision}) {
      assert.deepEqual(expectedRevision,revision);
      opened.push(ref);
      options.afterOpen?.();
      return {resource:file(ref),payload:{kind:'text',text:docs[ref],resource:{key:{resourceId:ref,accountId:'acct'},
        revision:options.changed ? {kind:'hostFingerprint',value:'v2'} : revision}}};
    }
  }};
}
const discover = (f,extra={}) => discoverChatMetaplan({workspaceId:'w',accountId:'acct',client:f.client,...extra});
const docs = {'old.md':'# Old','new.md':'# New\nOne point.','new/slice.md':'# Slice'};
let f = fixture(docs);
assert.deepEqual(await discover(f),{state:'ambiguous',count:2}); assert.deepEqual(f.opened,[]);
let result = await discover(f,{paths:[dir + '/new/slice.md',dir + '/old.md']});
assert.equal(result.reason,'chat'); assert.equal(result.path,dir+'/new.md'); assert.equal(result.text,docs['new.md']);
assert.equal(f.queries.includes(dir+'/new/slice.md'),true);
assert.equal((await discover(f,{paths:[[dir+'/new.md',dir+'/old.md']]})).state,'ambiguous');
assert.equal((await discover(f,{paths:[dir+'/new/nonexistent.md']})).state,'unavailable');
assert.equal((await discover(f,{paths:['../else/'+dir+'/new.md',dir+'/../other.md']})).state,'ambiguous');
f = fixture({...docs,'INDEX.md':'# Futures\n- [New](new.md) is the current plan.\n- [Old](old.md) is a previous plan.'});
result = await discover(f); assert.equal(result.reason,'index'); assert.equal(result.title,'New');
assert.equal((await discover(f,{paths:[dir+'/old.md']})).reason,'chat');
f = fixture({...docs,'INDEX.md':'- Current plan: [Old](old.md)\n- Active metaplan: [New](new.md)'});
assert.equal((await discover(f)).state,'ambiguous');
f = fixture({...docs,'INDEX.md':'```md\nCurrent plan: [Old](old.md)\n```\nActive plan: [Other](../notes.md)'});
assert.equal((await discover(f)).state,'ambiguous');
assert.equal((await discover(fixture({'solo.md':'# Solo'}))).reason,'workspace');
assert.equal((await discover(fixture({'only/slice.md':'# Slice','README.md':'# Help'}))).state,'none');
assert.equal((await discover(fixture({'solo.md':'x'.repeat(131073)}))).state,'limit');
assert.equal((await discover(fixture(docs,{deny:true}))).state,'unavailable');
assert.equal((await discover(fixture({'solo.md':'text'},{wrongParent:true}))).state,'unavailable');
assert.equal((await discover(fixture({'solo.md':'text'},{changed:true}))).state,'unavailable');
assert.equal((await discover(fixture({'solo.md':'text'}),{accountId:'other'})).state,'unavailable');
f=fixture(Object.fromEntries(Array.from({length:403},(_,i)=>['p'+i+'.md',''])));
assert.equal((await discover(f)).state,'limit');
let current = true;
await assert.rejects(discover(fixture({'solo.md':'text'},{afterOpen:()=>{current=false;}}),{isCurrent:()=>current}),{name:'AbortError'});
console.log('Metaplan discovery: exact chat targets, index declarations, ambiguous/missing plans, bounds and revocation passed.');
const boundPlan = {revision:2,digest:'current',artifact_association:{
  account_id:'acct',workspace_id:'w',metaplan_resource_id:'new.md',plan_revision:2,plan_digest:'current',
  members:{metaplan:{relative_path:dir+'/new.md',resource_id:'new.md'},
    'slice:slice':{relative_path:dir+'/new/slice.md',resource_id:'new/slice.md'},
    'concern:oops':{relative_path:'.clanker/robonotes/other/oops.md',resource_id:'bad'}}
}};
f = fixture(docs);
result = await discover(f,{plan:boundPlan});
assert.deepEqual(f.opened,['new.md']);
assert.equal(result.reason,'bound');
assert.deepEqual(result.members.map(item=>item.key),['slice:slice']);
assert.equal((await result.members[0].open()).text,'# Slice');
assert.equal((await discover(f,{plan:boundPlan,accountId:'other'})).state,'unavailable');
assert.equal((await discover(f,{plan:{...boundPlan,revision:3}})).state,'unavailable');
assert.equal((await discover(f,{plan:{status:'cleared'}})).state,'none');
assert.equal((await discover(f,{workspaceId:null,plan:{plan:'Personal'}})).text,'Personal');
assert.equal((await discover(f,{workspaceId:null,plan:boundPlan})).state,'unavailable');
assert.equal((await discover(f,{plan:{...boundPlan,plan_files_pending:true}})).state,'pending');
