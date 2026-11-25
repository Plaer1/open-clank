import { createResourcePicker } from './copal/resourcePicker.js';
import { filesFacadeClient } from './filesFacadeClient.js';
import Storage from './storage.js';

// One original issued operation is retained per owner; it is not an import grant.
const pendingKey = owner => `skills:marketplace:pending:${encodeURIComponent(owner)}`;
const workspace = () => Storage.get(Storage.KEYS.WORKSPACE_ID, '') || 'default';
const account = () => {
  const value = window.chatModule?.ratingAccountScope?.();
  return value?.owner && document.body?.dataset?.accountId === value.owner ? {owner:value.owner, epoch:value.authEpoch} : null;
};
const element = (tag, text = '') => { const node = document.createElement(tag); node.textContent = text; return node; };

export function mountSkillMarketplace(host,{onComplete = () => {}} = {}) {
  const scope = account(), originalWorkspace = workspace();
  if (!scope || typeof crypto?.randomUUID !== 'function') {
    host.textContent='Marketplace requires a signed-in account.';
    return {dispose:()=>host.replaceChildren()};
  }
  const section=element('section');
  section.className='skill-marketplace';
  section.setAttribute('aria-label','Skill marketplace');
  host.replaceChildren(section);
  const sourceKind = document.createElement('select');
  sourceKind.setAttribute('aria-label', 'Skill marketplace source');
  for (const [value, label] of [['zcode','ZCode'],['clawhub','ClawHub'],['hermes','Hermes Skills Hub'],['github','GitHub catalog'],['files','Files folder']]) {
    const option = element('option', label);
    option.value = value;
    sourceKind.append(option);
  }
  const query = document.createElement('input');
  query.type = 'search';
  query.maxLength = 100;
  query.placeholder = 'Search marketplace';
  query.setAttribute('aria-label', 'Search marketplace');
  query.hidden = true;
  const warning = element('p', 'Third-party skill. Open Clank has not audited this release.');
  warning.hidden = true;
  const sourceURL = document.createElement('input'); sourceURL.type='url'; sourceURL.placeholder='Pinned public GitHub catalog URL'; sourceURL.setAttribute('aria-label','Pinned public GitHub catalog URL');
  const choose = element('button','Choose Files folder'), catalogButton = element('button','Find skills'), pluginButton = element('button','View components'), previewButton = element('button','Review skill'), create = element('button','Create draft'), check = element('button','Check draft status');
  for (const button of [choose,catalogButton,pluginButton,previewButton,create,check]) { button.type='button'; button.className='copal-btn'; }
  const plugins=document.createElement('select'), skills=document.createElement('select'); plugins.setAttribute('aria-label','Plugin');skills.setAttribute('aria-label','Skill');
  const sourceLabel=element('p'),componentInfo=element('div'),reviewInfo=element('div'),status=element('p');
  status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const label=(caption,control)=>{const field=element('label',caption);field.append(control);return field;};
  const results=label('Package',plugins),components=label('Skill',skills);
  const sourceFields=element('div');sourceFields.className='skill-marketplace-source';
  sourceFields.append(label('Catalog',sourceKind),sourceURL,query,choose,catalogButton);
  const reviewSection=element('section');reviewSection.append(reviewInfo,warning,create);
  section.append(sourceFields,sourceLabel,status,results,pluginButton,componentInfo,components,previewButton,reviewSection,check);
  let disposed=false, epoch=0, source=null, canonical=null, review=null, picker=null, sourceGeneration=null, busy=false;
  const reads=new AbortController();
  const current=()=>{const a=account();return !disposed && section.isConnected && !host.hidden && !!a && a.owner===scope.owner && a.epoch===scope.epoch && workspace()===originalWorkspace;};
  const readPending=()=>{try {const v=JSON.parse(sessionStorage.getItem(pendingKey(scope.owner)) || 'null');return v?.owner===scope.owner && typeof v.request_key==='string' && v.body?.request_key===v.request_key ? v : null;}catch{return null;}};
  let pending=readPending();
  const controls=()=>{
    const locked=busy||!current();
    sourceKind.disabled=query.disabled=sourceURL.disabled=choose.disabled=locked;
    plugins.disabled=skills.disabled=locked;
    catalogButton.disabled=locked || sourceKind.value==='files'&&!source || sourceKind.value==='github'&&!sourceURL.value.trim();
    results.hidden=!plugins.options.length;
    pluginButton.hidden=results.hidden || !plugins.value;
    pluginButton.disabled=locked;
    components.hidden=!skills.options.length;
    previewButton.hidden=components.hidden || !skills.value;
    previewButton.disabled=locked;
    reviewSection.hidden=!review;
    create.disabled=locked||!!pending||!review;
    check.hidden=!pending;check.disabled=locked;
    section.setAttribute('aria-busy',String(busy));
  };
  const invalidate=()=>{
    epoch++;canonical=null;review=null;warning.hidden=true;sourceGeneration=null;
    plugins.replaceChildren();skills.replaceChildren();componentInfo.textContent='';reviewInfo.replaceChildren();
    status.textContent=pending?'An earlier draft is awaiting confirmation.':'';
    controls();
  };
  const api=async(action,body,signal=reads.signal)=>{
    const response=await fetch('/api/skills/marketplace/'+action,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
    if(!response.ok)throw new Error(response.status===401||response.status===403
      ? 'This account cannot complete that marketplace request.'
      : 'The catalog or release could not be read. Retry, or choose another source.');
    return response.json();
  };
  const guarded=async (fn,message)=>{
    if(!current()||busy)return;
    busy=true;const ticket=epoch;controls();status.textContent=message;
    try{await fn(ticket);}catch(error){if(current()&&ticket===epoch)status.textContent=error?.message || 'Marketplace unavailable.';}
    finally{busy=false;controls();}
  };
  const validTicket=ticket=>current()&&ticket===epoch;
  const ensureSource=async(ticket)=>{
    if(!validTicket(ticket))throw new Error('The original account or selection changed.');
    if(canonical?.kind==='files'){
      const roots=await filesFacadeClient.roots({copalWorkspace:originalWorkspace,signal:reads.signal});
      if(!validTicket(ticket)||Number(roots?.policy_generation ?? roots?.generation)!==sourceGeneration)throw new Error('Files access changed; select the folder again.');
    }
  };
  const options=(select,rows,placeholder)=>{select.replaceChildren();const empty=element('option',placeholder);empty.value='';select.append(empty);for(const row of rows){const option=element('option',row.label);if (!row.localized) option.dataset.i18nSkip='';option.value=row.value;select.append(option);}select.value='';};
  const registry = () => ['zcode','clawhub','hermes'].includes(sourceKind.value);
  sourceKind.addEventListener('change', () => {
    source = null;
    sourceURL.hidden = sourceKind.value !== 'github';
    choose.hidden = sourceKind.value !== 'files';
    query.hidden = !registry();
    sourceLabel.textContent = sourceKind.value==='files'?'Choose a local folder containing a marketplace catalog.':sourceKind.value==='github'?'Use a GitHub tree URL pinned to a commit.':'';
    invalidate();
  });
  query.addEventListener('input', invalidate);
  query.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();catalogButton.click();}});
  sourceURL.addEventListener('input',()=>{source=null;sourceLabel.textContent='Public catalog URL';invalidate();});
  choose.addEventListener('click',()=>guarded(async ticket=>{
    const roots=await filesFacadeClient.roots({copalWorkspace:originalWorkspace,signal:reads.signal});
    const generation=Number(roots?.policy_generation ?? roots?.generation);if(!validTicket(ticket)||!Number.isSafeInteger(generation)||generation<0)throw new Error('Files access is unavailable.');
    const selected=await new Promise(resolve=>{let item=null;picker=createResourcePicker({client:filesFacadeClient,purpose:'folder',accountScope:scope.owner,workspaceScope:originalWorkspace,generation,signal:reads.signal,isOriginCurrent:()=>validTicket(ticket),rootLabel:'Choose the owned marketplace folder',isCompatible:row=>row.provider==='host'?'':'Choose a Host folder.',onSelect:row=>{item=row;return true;},onClose:cancelled=>{picker=null;resolve(cancelled?null:item);}});void picker.open();});
    if(!validTicket(ticket)||!selected)return;if(!selected.ref||!selected.revision||selected.generation!==generation)throw new Error('The selected folder changed.');
    source={kind:'files',workspace_id:originalWorkspace,resource_ref:selected.ref,expected_revision:structuredClone(selected.revision)};sourceURL.value='';sourceLabel.textContent=`Folder: ${selected.name || 'selected Host folder'}`;invalidate();sourceGeneration=generation;
  },'Opening Files…'));
  catalogButton.addEventListener('click',()=>guarded(async ticket=>{
    const selected = registry() ? {kind:'registry',registry:sourceKind.value,query:query.value.trim()}
      : source || {kind:'github',url:sourceURL.value.trim()};
    if (sourceKind.value === 'files' && !source) throw new Error('Choose a Files folder.');
    if (selected.kind==='github'&&!selected.url) throw new Error('Enter a pinned public catalog URL.');
    if(selected.kind==='files'){canonical=selected;await ensureSource(ticket);}
    const value=await api('catalog',{source:selected});if(!validTicket(ticket)||value?.result?.version!==1||!value.selector||!Array.isArray(value.result.plugins))throw new Error('Catalog unavailable.');
    canonical=structuredClone(value.selector);review=null;options(plugins,value.result.plugins.filter(p=>p?.supported===true&&typeof p.name==='string').map(p=>({value:p.name,label:[p.title || p.name,p.publisher,p.version,p.registry].filter(Boolean).join(' · ')})),'Choose a result');skills.replaceChildren();componentInfo.textContent='';reviewInfo.textContent='';const count=plugins.options.length-1;
    if(!count)plugins.replaceChildren();
    status.textContent=count?count+' available '+(count===1?'package.':'packages.'):'No matching skills in this catalog.';
  },'Searching catalog…'));
  plugins.addEventListener('change',()=>{
    epoch++;
    review=null;
    warning.hidden=true;
    if (canonical?.kind === 'registry') delete canonical.pin;
    skills.replaceChildren();
    componentInfo.textContent='';
    reviewInfo.textContent='';
    controls();
  });
  pluginButton.addEventListener('click',()=>guarded(async ticket=>{await ensureSource(ticket);const name=plugins.value,value=await api('components',{source:canonical,plugin_name:name});if(!validTicket(ticket)||value?.result?.plugin_name!==name||!Array.isArray(value.result.skills))throw new Error('Components unavailable.');canonical=structuredClone(value.selector);review=null;options(skills,value.result.skills.filter(x=>typeof x==='string').map(x=>({value:'skill:'+encodeURIComponent(x),label:x || 'Plugin root',localized:!x})),'Choose a skill');componentInfo.textContent=[value.result.publisher,value.result.plugin_version||value.result.license].filter(Boolean).join(' · ');
    reviewInfo.replaceChildren();
    const count=skills.options.length-1;
    if(!count||value.result.blocked)skills.replaceChildren();
    if(skills.options.length===2)skills.selectedIndex=1;
    const unavailable=value.result.unavailable_skills || [];
    if(unavailable.length){
      const reasons=element('ul');
      for(const item of unavailable)reasons.append(element('li',(item.path||'Plugin root')+' · '+item.reason));
      componentInfo.replaceChildren(reasons);
    }
    status.textContent=value.result.blocked?'This release is blocked by its registry.'
      :count?'Choose a skill to review.':unavailable.length?'This release exceeds the draft limits. Choose another package.':'This package contains no importable skills.';
  },'Loading package…'));
  skills.addEventListener('change',()=>{epoch++;review=null;warning.hidden=true;reviewInfo.textContent='';controls();});
  previewButton.addEventListener('click',()=>guarded(async ticket=>{await ensureSource(ticket);const name=plugins.value,path=decodeURIComponent(skills.value.slice(6)),value=await api('preview',{source:canonical,plugin_name:name,skill_path:path});if(!validTicket(ticket)||value?.result?.version!==1||value.result.skill_path!==path||value.result.plugin?.name!==name||! /^[a-f0-9]{64}$/.test(value.result.review_sha256||'')||!Array.isArray(value.result.files))throw new Error('Review unavailable.');canonical=structuredClone(value.selector);review=Object.freeze({source:structuredClone(canonical),plugin_name:name,skill_path:path,review_sha256:value.result.review_sha256});const result=value.result,publisher=result.plugin.source?.publisher||result.catalog?.source?.publisher;
    const fileList=element('ul');
    fileList.dataset.i18nSkip='';
    for(const file of result.files)fileList.append(element('li',file.path+' · '+file.size+' B'));
    const files=element('details');files.append(element('summary','Included files ('+result.files.length+')'),fileList);
    const metadata=element('details');metadata.append(element('summary','Release details'),element('pre',JSON.stringify(result,null,2)));
    const title = element('h4', result.name || name);
    const credits = element('p', [publisher,result.plugin_version,result.license].filter(Boolean).join(' · '));
    title.dataset.i18nSkip = credits.dataset.i18nSkip = '';
    reviewInfo.replaceChildren(title,credits,files,metadata);
    const report=result.catalog?.source?.review;
    if(report?.status)reviewInfo.append(element('p','Registry review · '+report.status));
    warning.hidden=false;status.textContent='Ready to create a draft. Publish separately from Skills.';
  },'Reviewing skill files…'));
  async function completeDraft(value,ticket,message){
    sessionStorage.removeItem(pendingKey(scope.owner));
    pending=null;
    status.textContent=message;
    try {await onComplete(value,()=>validTicket(ticket));} catch { /* The draft already exists. */ }
  }
  create.addEventListener('click',()=>guarded(async ticket=>{
    if(!review||pending)return;
    await ensureSource(ticket);
    const body={...structuredClone(review),request_key:crypto.randomUUID()};
    const record={owner:scope.owner,request_key:body.request_key,body};
    const key=pendingKey(scope.owner),encoded=JSON.stringify(record);
    try {
      sessionStorage.setItem(key,encoded);
      if(sessionStorage.getItem(key)!==encoded)throw new Error();
    } catch {throw new Error('Cannot retain the request identity. The draft has not been sent.');}
    pending=record;review=null;controls();
    try {
      const value=await api('import',body);
      if(!validTicket(ticket))return;
      if(!value?.ok || !value.skill)throw new Error();
      await completeDraft(value.skill,ticket,'Draft created. Review it in Skills before publishing.');
    } catch {
      if(validTicket(ticket))status.textContent='Outcome unknown. Check draft status before trying again.';
    }
  },'Creating draft…'));
  check.addEventListener('click',()=>guarded(async ticket=>{
    const original=pending;
    if(!original)return;
    const response=await fetch('/api/skills/marketplace/status?request_key='+encodeURIComponent(original.request_key),
      {credentials:'same-origin',cache:'no-store',signal:reads.signal});
    if(!response.ok)throw new Error('Original draft status is unavailable.');
    const value=await response.json();
    if(!validTicket(ticket)||pending!==original)return;
    if(value?.state==='complete'){
      await completeDraft(value,ticket,'Original draft completed. Review it in Skills before publishing.');
    } else status.textContent='Draft status: '+String(value?.state||'unknown');
  },'Checking draft status…'));
  function dispose(){
    if(disposed)return;
    disposed=true;epoch++;picker?.destroy();reads.abort();section.remove();
  }
  const changed=()=>{
    dispose();
    const picker=document.getElementById('add-skill-source');
    if(picker && picker.value==='marketplace'){picker.value='manual';picker.dispatchEvent(new Event('change'));}
  };
  for(const event of ['openclank-files-policy-changed','openclank-policy-changed','openclank:file-policy-changed','openclank-account-changed','openclank:auth-context-changed','workspace-change']){
    window.addEventListener(event,changed,{signal:reads.signal});
    document.addEventListener(event,changed,{signal:reads.signal});
  }
  sourceKind.dispatchEvent(new Event('change'));
  if(!pending)catalogButton.click();
  return {dispose};
}
