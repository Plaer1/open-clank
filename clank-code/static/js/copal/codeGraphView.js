import { filesFacadeClient } from '../filesFacadeClient.js';
import { openResourceHistory } from '../historyView.js';
import { styledPrompt } from '../ui.js';
import { bindWorkspacePath, openWorkspaceBrowser, subscribeWorkspaceIndex } from '../workspace.js';
import { codeReceiptKey } from './codeGraphModel.js';
import { sameSaveScope } from './documentSave.js';

export function mountCodeGraph({
  body, graphContext, isCurrent, getScope, getCodeEpoch, selectedWorkspace, selectionCurrent,
  setController, getController, base, h, api, readCodeSettings, writeCodeSettings, effectiveCodeSettings,
  chooseGraphWorkspace, rememberCodeFolder, forgetCodeFolder, lastCodeFolder, graphSettingsPanel,
  openCommittedCitation, openDocument, openResource, refreshIndexedDocument, showForm, ensureDocumentIndex, refreshDocuments,
  listNotes, captureSummaryTarget, insertSummarySection,
  mountCodeGraphWorkbench, mountStaticFunctionOverlay, mountTraceOverlay, traceOverlayOffered,
}) {
  const {accountId:owner, epoch} = getScope();
  const codeEpoch = getCodeEpoch();
  const wrap = h('div', { class:'copal-graph-wrap', 'data-code-graph':true });
  const current = () => isCurrent() && epoch === getScope().epoch && codeEpoch === getCodeEpoch() && owner === getScope().accountId
    && selectionCurrent() && wrap.isConnected;
  const surface = h('div', {class:'copal-editor-graph-code-surface'});
  wrap.append(surface);
  body.querySelector('.copal-graph-wrap')?._copalDestroy?.(); body.replaceChildren(wrap);
  if(selectedWorkspace.overlay){
    const selected=selectedWorkspace.overlay;
    const overlay=mountStaticFunctionOverlay({container:surface,watchRoot:selected.watchRoot,
      isCurrent:()=>current()&&selected.isCurrent()&&selectedWorkspace.overlay===selected,
      load:({signal})=>selected.client.staticAnalysisOverlay({workspaceID:selected.workspaceID,dossierID:selected.dossierID,expectedDossierRevision:selected.expectedDossierRevision,sourceRef:selected.sourceRef},{signal}),
      onDispose:()=>{if(selectedWorkspace.overlay===selected)selectedWorkspace.overlay=null;}});
    const traceBox=h('div');wrap.append(traceBox);
    let trace=null;const traceCurrent=()=>current()&&selected.isCurrent()&&selectedWorkspace.overlay===selected;
    if(typeof selected.client.saveAnalysisIngest==='function'&&typeof selected.client.analysisSnapshotCapabilities==='function')
      selected.client.analysisSnapshotCapabilities().then(capability=>{if(!trace&&traceOverlayOffered(capability)&&traceCurrent())trace=mountTraceOverlay({container:traceBox,client:selected.client,workspaceID:selected.workspaceID,sourceRef:selected.sourceRef,isCurrent:traceCurrent});}).catch(()=>{});
    setController(overlay);wrap._copalDestroy=()=>{overlay.dispose();trace?.dispose();};return;
  }
  const preference = async (value, key = 'code_context_enabled') => {
    const response = await fetch('/api/prefs/' + key, value === undefined ? {credentials:'same-origin'} :
      {method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({value})});
    if (!response.ok) throw new Error('Preference unavailable');
    const result = await response.json();
    if (key === 'code_context_prompt_budget' ? !Number.isInteger(result.value) : typeof result.value !== 'boolean') throw new Error('Invalid preference');
    return result.value;
  };
  const investigationActions = new Map();
  let folderRestore = null;
  let choosingFolder = false;
  async function restoreCodeFolder() {
    if (!current() || selectedWorkspace.workspaceId || choosingFolder || folderRestore) return;
    const id = lastCodeFolder(owner);
    if (!id) return;
    const controller = folderRestore = new AbortController();
    const owns = () => current() && folderRestore === controller && !controller.signal.aborted &&
      !choosingFolder && !selectedWorkspace.workspaceId && lastCodeFolder(owner) === id;
    graphContext?.window.setStatus('Checking the last Code Graph folder…');
    try {
      const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]);
      const issued = await filesFacadeClient.workspaceResource(id, '', {signal});
      if (!owns()) return;
      const registered = issued?.workspace;
      if (issued?.version !== 1 || registered?.id !== id || registered.archived !== false ||
          issued.resource?.provider !== 'host' || issued.resource.kind !== 'folder' ||
          !Number.isSafeInteger(issued.generation)) {
        if (registered?.id === id && registered.archived === true) forgetCodeFolder(owner,id);
        graphContext?.window.setStatus('Last Code Graph folder is unavailable. Choose a folder to continue.');
        return;
      }
      workbench.selectWorkspace(id,{label:registered.name || id});
    } catch (error) {
      if (!owns()) return;
      if ([403,404].includes(error?.status)) forgetCodeFolder(owner,id);
      graphContext?.window.setStatus('Last Code Graph folder is unavailable. Choose a folder to continue.');
    } finally {
      if (folderRestore === controller) folderRestore = null;
    }
  }
  const workbench = mountCodeGraphWorkbench({element:surface,isCurrent:current,onStatus:text=>{if(current())graphContext?.window.setStatus(text);},workspaceId:selectedWorkspace.workspaceId,accountID:owner,
    settingsHost:graphSettingsPanel(graphContext),
    workspaceLabel:selectedWorkspace.label || '',
    topologyOwner:selectedWorkspace.topologyOwner ||= {},
    readGraphSettings:()=>readCodeSettings(selectedWorkspace.workspaceId),
    readDocumentEvidence:async({workspaceId,receipt,resourceId,signal,isCurrent})=>{
      const scope=getScope();
      if(!current() || !isCurrent() || workspaceId!==selectedWorkspace.workspaceId) return null;
      const result=await api('/graph/code-citations',{method:'POST',readOnly:true,signal,
        body:JSON.stringify({codeWorkspaceId:workspaceId,codeReceipt:receipt,resourceId})},scope.workspace);
      return current() && isCurrent() && sameSaveScope(scope,getScope()) ? result : null;
    },
    openDocumentCitation:(citation,{isCurrent})=>openCommittedCitation(citation,{isCurrent:()=>current()&&isCurrent()}),
    captureTopology:async({workspaceId,paths,receipt,operation,isCurrent,persistOriginal})=>{
      if(!current()||!isCurrent()||workspaceId!==selectedWorkspace.workspaceId)return null;
      const {createResourcePicker}=await import('./resourcePicker.js');if(!current()||!isCurrent())return null;
      const folder=await new Promise(resolve=>{const picker=createResourcePicker({client:filesFacadeClient,purpose:'folder',accountScope:owner,
        originWindow:graphContext?.window,isOriginCurrent:()=>current()&&isCurrent(),getAccountScope:()=>getScope().accountId,
        rootLabel:'Choose a folder for the topology capture',
        isCompatible:row=>row.provider==='host' && (row.capabilities.create||row.capabilities.write) && row.revision?.kind==='hostDirectoryRevision' ? '' : 'Choose a writable Host folder with a current revision.',
        onSelect:row=>{resolve(row);return true;},onCancel:()=>resolve(null)});void picker.open();});
      if(!folder||!current()||!isCurrent())return null;
      const name=await styledPrompt('Choose a name for this recorded topology.',{title:'Capture indexed topology',defaultValue:'indexed-topology.json',confirmText:'Capture',maxLength:240});
      if(!name||!current()||!isCurrent())return null;
      const settings=effectiveCodeSettings(workspaceId);
      if(paths.length>settings.maxFiles)throw Error('The selected scope exceeds the configured file budget.');
      if(!current()||!isCurrent()||typeof persistOriginal!=='function'||persistOriginal()!==true)return null;
      const response=await fetch(`${base}/api/memory/code/topology/capture`,{method:'POST',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({version:1,operation_id:operation,workspace_id:workspaceId,paths,expected_receipt:receipt,parent_ref:folder.ref,name,parent_revision:folder.revision,
          limits:{nodes:settings.retainedNodes,edges:settings.retainedEdges,work:settings.queryWork}})});
      const result=await response.json();if(!current()||!response.ok||result?.version!==1||!['pending','prepared','saved','unknown','unavailable'].includes(result.state)||result.operation_id!==operation)throw Error('Capture unavailable');return result;
    },
    topologyStatus:async({operation,isCurrent})=>{
      const response=await fetch(`${base}/api/memory/code/topology/status`,{method:'POST',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:1,operation_id:operation})});
      const result=await response.json();if(!current()||!isCurrent()||!response.ok||result?.operation_id!==operation)throw Error('Status unavailable');return result;
    },
    compareTopology:({workspaceId,receipt,isCurrent,onResult,onError})=>{void (async()=>{
      try{const {createResourcePicker}=await import('./resourcePicker.js');if(!current()||!isCurrent())return;
        const picker=createResourcePicker({client:filesFacadeClient,purpose:'snapshot-file',accountScope:owner,originWindow:graphContext?.window,
          isOriginCurrent:()=>current()&&isCurrent(),getAccountScope:()=>getScope().accountId,rootLabel:'Choose a recorded topology file',
          onSelect:row=>{if(!current()||!isCurrent()||!row.resourceId)return false;
            return openResourceHistory({resourceId:row.resourceId,name:row.name,provider:'host',isContextCurrent:()=>current()&&isCurrent(),
              onSelectVersion:async selection=>{if(!current()||!isCurrent())return;const settings=effectiveCodeSettings(workspaceId);
                const response=await fetch(`${base}/api/memory/code/topology/compare`,{method:'POST',cache:'no-store',credentials:'same-origin',headers:{'Content-Type':'application/json'},
                  body:JSON.stringify({version:1,workspace_id:workspaceId,resource_id:selection.resource_id,version_ref:selection.version_ref,expected_receipt:receipt,
                    limits:{nodes:settings.retainedNodes,edges:settings.retainedEdges,work:settings.queryWork,bytes:settings.cacheMiB*1048576}})});
                const result=await response.json();if(!current()||!isCurrent())return;if(!response.ok||result?.state!=='compared')throw Error('Comparison unavailable');onResult(result.comparison);}});}});
        void picker.open();
      }catch{if(current()&&isCurrent())onError();}})();},
    writeGraphSettings:value=>writeCodeSettings(selectedWorkspace.workspaceId,value),
    focusPath:selectedWorkspace.openRelative||'',savedSourceNotice:selectedWorkspace.savedSourceNotice===true,
    createWikiDocument:(content, isOriginCurrent)=>{
      const target=getScope();
      if (!target.accountId || !current() || !isOriginCurrent() || typeof globalThis.crypto?.randomUUID !== 'function') throw new Error('A current authenticated wiki destination is required.');
      const actionId='graph-wiki-'+globalThis.crypto.randomUUID();
      let submitted=null;
      showForm(`Create new local wiki document in ${target.workspace}`, [['name','New document name','Graph snapshot'],['content','Review content before creating',content,'textarea']], async ({name,content:reviewed})=>{
        if (!current() || !isOriginCurrent() || !sameSaveScope(target,getScope())) throw new Error('The graph or destination changed. Open a fresh preview.');
        if (!name) throw new Error('Choose a new document name.');
        const body=JSON.stringify({name,kind:'wiki',corpus:'wiki',content:reviewed,actionId});
        if (submitted !== null && submitted !== body) throw new Error('This creation was already attempted. Reopen the graph preview to change its content.');
        submitted=body;
        const result=await api('/documents',{method:'POST',body:submitted},target.workspace);
        if (!sameSaveScope(target,getScope()) || !current() || !isOriginCurrent()) return;
        await refreshDocuments();
        if (sameSaveScope(target,getScope()) && current() && isOriginCurrent() && result?.doc?.id) openDocument(result.doc.id,'wiki');
      });
    },
    setWorkspace:(id,label)=>{if(current()){selectedWorkspace.workspaceId=id;selectedWorkspace.label=label;selectedWorkspace.revoked=false;selectedWorkspace.openRelative='';selectedWorkspace.savedSourceNotice=false;}},
    subscribeIndex:(id,options)=>{
      const replaceStaleRoot=selectedWorkspace.chosenFolder===id;
      if (replaceStaleRoot) selectedWorkspace.chosenFolder=null;
      return subscribeWorkspaceIndex(id,{...options,purpose:'app_folder',observe:true,replaceStaleRoot,onStatus:value=>{
      if (!current() || !options.isCurrent() || selectedWorkspace.workspaceId !== id) return;
      if (value?.lifecycle === 'denied') {
        selectedWorkspace.revoked = true;
        forgetCodeFolder(owner,id);
      }
      options.onStatus(value);
    }});},
    chooseWorkspace:async ownsChoice=>{
      choosingFolder = true;
      folderRestore?.abort();
      folderRestore = null;
      const owns = () => current() && (ownsChoice?.() ?? true);
      let binding = null;
      try {
        binding = await chooseGraphWorkspace(owns);
        if (binding?.id && owns()) {
          selectedWorkspace.chosenFolder=binding.id;
          rememberCodeFolder(owner,binding.id);
        }
        return binding;
      } finally {
        choosingFolder = false;
        if (!binding && owns()) void restoreCodeFolder();
      }
    },
    request:async(workspaceId,query,signal)=>{
      const response=await fetch(`${base}/api/memory/code/graph`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_id:workspaceId,query}),signal});
      if(!response.ok)throw new Error('Code query unavailable');return response.json();
    },
    requestMap:async(workspaceId,visual_request,signal,reportTimings)=>{
      const response=await fetch(`${base}/api/memory/code/map`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_id:workspaceId,visual_request}),signal});
      if(response.status===504)throw Object.assign(new Error('Code map read timed out'),{status:504});
      // Structured app errors carry bounded public codes, never an HTML body.
      if(!(response.headers.get('content-type')||'').includes('application/json'))throw new Error('Code map unavailable');
      const result=await response.json();
      if(!response.ok&&!result?.error)throw new Error('Code map unavailable');
      if(reportTimings&&response.ok&&!result?.error){
        const timing=response.headers.get('Server-Timing')||'';
        const durations=new Map(timing.split(',').map(entry=>entry.trim().match(/^(host-envelope|provider-wait);dur=([0-9]{1,9}(?:\.[0-9]{1,3})?)$/)).filter(Boolean).map(([,stage,duration])=>[stage,Number(duration)]));
        reportTimings({providerWaitMs:durations.get('provider-wait'),hostEnvelopeMs:durations.get('host-envelope')});
      }
      return result;
    },
    onRawOpen:async(destination,{isCurrent})=>{if(!isCurrent()||destination?.provider!=='host'||typeof destination.resource?.ref!=='string')return;await openResource(destination.resource.ref,{isCurrent});},
    onLibraryLookup:async({workspaceId,packageName,isCurrent,signal})=>{
      const response=await fetch(`${base}/api/memory/code/on-disk-library`,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},signal,
        body:JSON.stringify({workspace_id:workspaceId,package:packageName})});
      if(!isCurrent()||!response.ok)return {ok:false};
      const value=await response.json();
      if(!isCurrent()||value?.schema!=='open-clank.library-observation/v1'||value.state!=='current'||value.partial!==true
          ||value.workspace_id!==workspaceId||value.package!==packageName||!Array.isArray(value.declaration?.items)||value.declaration.items.length>128
          ||typeof value.declaration?.rel_path!=='string'||!value.declaration.rel_path.startsWith('node_modules/'+packageName+'/'))return {ok:false};
      const lines=value.declaration.items.map(item=>`${item.kind}: ${item.signature || item.name}`);
      return {ok:true,text:[`${value.manifest.name}${value.manifest.version?' · '+value.manifest.version:''}`,
        `Manifest-declared TypeScript: ${value.declaration.rel_path}`,
        'Partial on-disk declaration shape; exports and runtime resolution are unproved.',...lines,
        ...(value.declaration.omitted?[`${value.declaration.omitted} declarations omitted.`]:[])].join('\n')};
    },
    onEvidenceAction:async(kind,selection)=>{
      if (kind === 'select_scip' || kind === 'clear_scip') {
        let resourceRef = null;
        if (kind === 'select_scip') {
          const {createResourcePicker} = await import('./resourcePicker.js');
          if (!selection.isCurrent()) return {ok:false};
          const file = await new Promise(resolve => {
            const picker = createResourcePicker({client:filesFacadeClient,purpose:'snapshot-file',accountScope:owner,
              originWindow:graphContext?.window,isOriginCurrent:selection.isCurrent,getAccountScope:()=>getScope().accountId,
              rootLabel:'Choose a local SCIP index in this workspace',
              isCompatible:row=>row.provider==='host'&&row.kind==='file'&&row.capabilities.read&&row.name.endsWith('.scip')
                ? '' : 'Choose a readable .scip file with embedded source text.',
              onSelect:row=>{resolve(row);return true;},onCancel:()=>resolve(null)});
            void picker.open();
          });
          if (!file || !selection.isCurrent()) return {ok:false,message:'SCIP selection cancelled.'};
          resourceRef = file.ref;
        }
        const response = await fetch(`${base}/api/memory/code/scip`,{method:'POST',cache:'no-store',
          headers:{'Content-Type':'application/json'},signal:selection.signal,
          body:JSON.stringify({workspace_id:selection.workspaceId,expected_receipt:selection.receipt,resource_ref:resourceRef})});
        const value = response.ok ? await response.json() : null;
        if (!selection.isCurrent() || value?.schema !== 'open-clank.code-scip-selection/v1'
            || value.state !== (kind === 'select_scip' ? 'selected' : 'cleared')) {
          return {ok:false,message:'Choose a bounded binary SCIP index in this workspace with embedded text and position encoding.'};
        }
        return {ok:true,message:kind==='select_scip'?'SCIP index selected for this code receipt.':'SCIP index cleared.'};
      }
      if (kind === 'open_scip_definition') {
        const candidate = selection.scipCandidate;
        if (!selection.isCurrent() || !/^file:[a-f0-9]{64}$/.test(candidate?.id || '')) return {ok:false};
        const matches = (left,right)=>left?.id===right?.id
          && left?.source?.source_hash===right?.source?.source_hash
          && left?.source?.rel_path===right?.source?.rel_path
          && left?.source?.span?.start_byte===right?.source?.span?.start_byte
          && left?.source?.span?.end_byte===right?.source?.span?.end_byte;
        const headers = {'Content-Type':'application/json'};
        const fresh = await fetch(`${base}/api/memory/code/graph`,{method:'POST',cache:'no-store',headers,signal:selection.signal,
          body:JSON.stringify({workspace_id:selection.workspaceId,query:{operation:'inspect',seed_ids:[selection.node.id],
            expected_receipt:selection.receipt,channels:[],fields:['source','properties']}})});
        const evidence = fresh.ok ? await fresh.json() : null;
        const live = evidence?.hits?.[0]?.properties?.scipObservation;
        if (!selection.isCurrent() || codeReceiptKey(evidence?.receipt)!==codeReceiptKey(selection.receipt)
            || evidence?.hits?.[0]?.id!==selection.node.id || live?.profile!=='selected_scip_binary_v1'
            || live.index_sha256!==selection.node.properties?.scipObservation?.index_sha256
            || !live.candidates?.some(row=>matches(row,candidate))) return {ok:false,message:'The SCIP witness is no longer current.'};
        const response = await fetch(`${base}/api/memory/code/resource?exact_revision=true`,{method:'POST',cache:'no-store',
          headers,signal:selection.signal,body:JSON.stringify({workspace_id:selection.workspaceId,operation:'resolve',
            reference:{kind:'code',id:candidate.id,receipt:selection.receipt},excerpt_bytes:1})});
        const target = response.ok ? await response.json() : null;
        const revision = target?.destination?.expected_revision;
        if (!selection.isCurrent() || target?.current_source_verified!==true
            || target?.reference?.id!==candidate.id || target?.source?.source_hash!==candidate.source.source_hash
            || codeReceiptKey(target.receipt)!==codeReceiptKey(selection.receipt)
            || target.destination?.provider!=='host' || typeof target.destination.resource?.ref!=='string'
            || revision?.kind!=='hostFingerprint') return {ok:false,message:'The definition revision is unavailable.'};
        const opened = await openResource(target.destination.resource.ref,{isCurrent:selection.isCurrent,expectedRevision:revision,
          sourceRange:{startByte:candidate.source.span.start_byte,endByte:candidate.source.span.end_byte,
            sourceHash:candidate.source.source_hash},
          handoffCurrent:()=>owner===getScope().accountId&&epoch===getScope().epoch&&codeEpoch===getCodeEpoch()
            && selectionCurrent()&&selectedWorkspace.workspaceId===selection.workspaceId});
        return opened ? {ok:true,message:'Opened the SCIP definition witness.'} : {ok:false};
      }
      const compilerComparison = kind === 'compare_compiler_import';
      if(kind==='compare' || compilerComparison){
        const target=await new Promise((resolve,reject)=>openWorkspaceBrowser({selectionKind:'app_folder',title:'Choose target Code Graph workspace',
          note:compilerComparison
            ? 'Look for the explicitly imported Python function in a separately authorized workspace.'
            : 'Compare one literal dependency against this separately authorized workspace. This does not change the chat workspace.',
          onCancel:()=>resolve(null),onSelect:async path=>{try{resolve(await bindWorkspacePath(path,'app_folder'));}catch(error){reject(error);}}}));
        if(!selection.isCurrent() || !target?.id || target.id===selection.workspaceId)return {ok:false,message:'Comparison unavailable.'};
        const headers={'Content-Type':'application/json'};
        const probe=await fetch(`${base}/api/memory/code/graph`,{method:'POST',cache:'no-store',headers,
          body:JSON.stringify({workspace_id:target.id,query:{operation:'capabilities',fields:[],channels:[]}}),signal:selection.signal});
        if(!selection.isCurrent()||!probe.ok)return {ok:false,message:'Target index unavailable.'};
        const projected=await probe.json(); const targetReceipt=projected?.receipt;
        if(!selection.isCurrent()||!targetReceipt||targetReceipt.workspace_id!==target.id)return {ok:false,message:'Target index unavailable.'};
        const targetSelection = {workspace_id:target.id,receipt:targetReceipt};
        const sourceSelection = {workspace_id:selection.workspaceId,receipt:selection.receipt};
        const comparison = compilerComparison
          ? {version:2,kind:'python_compiler_import',source:{...sourceSelection,occurrence_id:selection.node.id},target:targetSelection}
          : {version:1,source:{...sourceSelection,file_id:selection.node.id},target:targetSelection};
        const response=await fetch(`${base}/api/memory/code/cross-project`,{method:'POST',cache:'no-store',headers,signal:selection.signal,
          body:JSON.stringify(comparison)});
        if(!selection.isCurrent()||!response.ok)return {ok:false,message:'Comparison unavailable or source changed.'};
        const result=await response.json();
        if (compilerComparison) {
          if (!selection.isCurrent() || result?.schema !== 'open-clank.code-cross-project/v2' || result.partial !== true) {
            return {ok:false,message:'Comparison unavailable or source changed.'};
          }
          if (result.state === 'no_match' && result.source === null && result.target === null && result.relation === null) {
            return {ok:true,message:'No unique imported function was witnessed in the selected workspace.'};
          }
          const source = result.source, endpoint = result.target;
          if (result.state !== 'match' || result.relation?.kind !== 'compiler_qualified_import'
              || source?.workspace_id !== selection.workspaceId || source?.id !== selection.node.id
              || endpoint?.workspace_id !== target.id || !/^decl:[0-9a-f]{64}$/.test(endpoint?.id || '')
              || codeReceiptKey(source.receipt) !== codeReceiptKey(selection.receipt)
              || codeReceiptKey(endpoint.receipt) !== codeReceiptKey(targetReceipt)
              || !/^[0-9a-f]{64}$/.test(source.source?.source_hash || '')
              || !/^[0-9a-f]{64}$/.test(endpoint.source?.source_hash || '')) {
            return {ok:false,message:'Comparison unavailable or source changed.'};
          }
          return {ok:true,message:'The selected workspace contains the compiler-qualified import candidate. Runtime loading remains unverified.',
            navigation:{workspace_id:endpoint.workspace_id,id:endpoint.id,receipt:structuredClone(endpoint.receipt),
              source_hash:endpoint.source.source_hash,original_source_hash:source.source.source_hash}};
        }
        if(!selection.isCurrent()||result?.schema!=='open-clank.code-cross-project/v1'||result.partial!==true||result.source?.workspace_id!==selection.workspaceId||result.target?.workspace_id!==target.id||codeReceiptKey(result.source.receipt)!==codeReceiptKey(selection.receipt)||codeReceiptKey(result.target.receipt)!==codeReceiptKey(targetReceipt))return {ok:false,message:'Comparison unavailable or source changed.'};
        if(result.state==='match'&&result.relation?.kind==='declared_local_file_dependency'&&result.relation?.semantics==='lexical_only'&&/^file:[0-9a-f]{64}$/.test(result.target?.file_id||''))return {ok:true,message:'Selected manifest declares a lexical local dependency on the target. Symlinks, installation and runtime resolution are unproved.',navigation:{...structuredClone(result.target),original_source_hash:result.source.source_hash}};
        if(result.state==='no_match'&&result.relation===null)return {ok:true,message:'No supported literal matches in this selected manifest. Other dependencies and runtime resolution remain unexamined.'};
        return {ok:false,message:'Comparison unavailable.'};
      }
      if(kind==='summary'){
        const composer=window.chatModule, target=composer?.captureCodeEvidenceDraft?.();
        const {openCodeSummary} = await import('./codeSummaryPanel.js');
        if (!selection.isCurrent()) return {ok:false,message:'The Code Graph selection changed.'};
        openCodeSummary({selection,base:base,target,onCaptureDocument:()=>captureSummaryTarget(),onInsertDocument:(documentTarget,section)=>insertSummarySection(documentTarget,section) || {outcome:'failed',message:'Document unavailable.'},onAttach:(receipt,expected)=>composer?.attachGeneratedSummary?.(receipt,{expected,isCurrent:selection.isCurrent})===true,onOpenSource:async(id,receipt)=>{
        const response=await fetch(`${base}/api/memory/code/resource`,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_id:selection.workspaceId,operation:'resolve',reference:{kind:'code',id,receipt},excerpt_bytes:1024}),signal:selection.signal});
        const result=response.ok?await response.json():null;
        if(selection.isCurrent()&&result?.state==='current'&&result.current_source_verified===true&&codeReceiptKey(result.receipt)===codeReceiptKey(receipt)&&result.destination?.provider==='host'&&typeof result.destination.resource?.ref==='string')await openResource(result.destination.resource.ref,{isCurrent:selection.isCurrent});
      }});return {ok:true,message:'Summary preview opened.'};}
      if(kind==='navigate_comparison'){
        const target=selection.navigation;
        const targetID = target?.id || target?.file_id;
        if(!selection.isCurrent()||!target||!/^(file|decl):[0-9a-f]{64}$/.test(targetID||'')||target.receipt?.workspace_id!==target.workspace_id)return {ok:false};
        const verify=async(workspace,id,receipt,hash)=>{
          const response=await fetch(`${base}/api/memory/code/resource`,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},signal:selection.signal,
            body:JSON.stringify({workspace_id:workspace,operation:'resolve',reference:{kind:'code',id,receipt},excerpt_bytes:1})});
          if(!selection.isCurrent()||!response.ok)return false;
          const value=await response.json();
          return selection.isCurrent()&&value?.state==='current'&&value.current_source_verified===true&&value.validation_kind==='current_source'
            && value.workspace_id===workspace&&value.reference?.id===id&&codeReceiptKey(value.receipt)===codeReceiptKey(receipt)&&value.source?.source_hash===hash;
        };
        if(!await verify(target.workspace_id,targetID,target.receipt,target.source_hash))return {ok:false,message:'Target receipt or source is unavailable.'};
        if(!await verify(selection.workspaceId,selection.node.id,selection.receipt,target.original_source_hash))return {ok:false,message:'Source receipt or source is unavailable.'};
        return selection.isCurrent()?{ok:true}:{ok:false};
      }
      const composer=window.chatModule;
      const draft=['open','history'].includes(kind)?null:composer?.captureCodeEvidenceDraft?.();
      if(!['open','history'].includes(kind)&&!draft)return {ok:false,message:'Open a chat composer before adding evidence.'};
      const range=kind==='open'?selection.sourceRange:undefined;
      const response=await fetch(`${base}/api/memory/code/resource${range?'?exact_revision=true':''}`,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({workspace_id:selection.workspaceId,operation:'resolve',reference:{kind:'code',id:selection.node.id,receipt:selection.receipt},excerpt_bytes:1024}),signal:selection.signal});
      const result=response.ok?await response.json():null;
      if(!selection.isCurrent())return {ok:false};
      if(!result || result.schema!=='open-clank.code-resource/v1' || result.workspace_id!==selection.workspaceId
        || result.state!=='current' || result.current_source_verified!==true || result.validation_kind!=='current_source'
        || codeReceiptKey(result.receipt)!==codeReceiptKey(selection.receipt) || result.reference?.id!==selection.node.id)
        return {ok:false,message:`Source ${['stale','missing','erased','ambiguous','unavailable','denied','cancelled','invalid'].includes(result?.state)?result.state:'unavailable'}. No evidence was added or opened.`};
      if(kind==='history'){
        const resource=result.destination?.resource;
        if(result.destination?.provider!=='host'||typeof resource?.id!=='string')return {ok:false,message:'History destination unavailable.'};
        const live=()=>selection.isCurrent() && owner===getScope().accountId && epoch===getScope().epoch && codeEpoch===getCodeEpoch()
          && selectionCurrent() && selectedWorkspace.workspaceId===selection.workspaceId;
        if(!live())return {ok:false};
        const loading = ensureDocumentIndex();
        if (loading) {
          await loading;
          if (!live()) return {ok:false};
        }
        const copalWorkspace=getScope().workspace;
        const changeSetContext={account:owner,workspace:copalWorkspace,epoch,isCurrent:()=>owner===getScope().accountId&&epoch===getScope().epoch&&getScope().workspace===copalWorkspace,
          choices:listNotes(),api};
        const expectedReceipt=structuredClone(selection.receipt);
        const onRecordedImpact=async({locator,resourceID,actionID,versionID,isCurrent})=>{
          const valid=()=>live() && getController()===workbench && typeof isCurrent==='function' && isCurrent()===true;
          if(!valid())return false;
          const response=await fetch(`${base}/api/memory/code/recorded-impact`,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_id:selection.workspaceId,locator,resource_id:resourceID,expected_receipt:expectedReceipt}),signal:selection.signal});
          if(!valid()||!response.ok)return false;
          const value=await response.json();
          const comparison=value?.comparison;
          const keys=['action_id','current_sha256','current_size','file_id','index','recorded_sha256','recorded_size','resource_id','state','version','version_id','workspace_id'];
          if(valid()&&value?.schema==='openclank.recorded-code-impact/v1'&&value.state==='unavailable'&&value.graph===null
              && comparison && typeof comparison==='object' && JSON.stringify(Object.keys(comparison).sort())===JSON.stringify(keys)
              && comparison.version===1 && ['recorded_matches_current','current_differs_from_recorded'].includes(comparison.state)
              && ['current','unknown'].includes(comparison.index) && comparison.workspace_id===selection.workspaceId
              && comparison.resource_id===resourceID && comparison.action_id===actionID && comparison.version_id===versionID
              && /^file:[0-9a-f]{64}$/.test(comparison.file_id||'') && /^[0-9a-f]{64}$/.test(comparison.recorded_sha256||'')
              && /^[0-9a-f]{64}$/.test(comparison.current_sha256||'') && Number.isSafeInteger(comparison.recorded_size)
              && comparison.recorded_size>=1 && comparison.recorded_size<=1048576 && Number.isSafeInteger(comparison.current_size)
              && comparison.current_size>=0 && comparison.current_size<=1048576
              && ((comparison.recorded_sha256===comparison.current_sha256 && comparison.recorded_size===comparison.current_size)===(comparison.state==='recorded_matches_current')))
            { const retro=value.retrospective_declarations;
              const ids=x=>Array.isArray(x)&&x.length<=200&&x.every(id=>/^decl:[0-9a-f]{64}$/.test(id))&&new Set(x).size===x.length;
              const validRetro=retro?.state==='complete' && Object.keys(retro).sort().join(',')==='basis,current_only,matched,recorded_only,state'
                && retro.basis==='retrospective_current_parser' && Number.isSafeInteger(retro.matched) && retro.matched>=0 && retro.matched<=200
                && ids(retro.recorded_only) && ids(retro.current_only);
              return {kind:'recorded-comparison',state:comparison.state,index:comparison.index,
                retrospective:validRetro?{matched:retro.matched,recordedOnly:retro.recorded_only.length,currentOnly:retro.current_only.length}:null}; }
          if(!valid()||value?.schema!=='openclank.recorded-code-impact/v1'||value.state!=='current'||value.coverage!=='indexed_declarations_in_one_recorded_file'
              ||value.workspace_id!==selection.workspaceId||value.resource_id!==resourceID||value.recorded_after?.action_id!==actionID||value.recorded_after?.version_id!==versionID
              ||value.recorded_after?.sha256!==value.source?.sha256||value.recorded_after?.size_bytes!==value.source?.size_bytes
              ||codeReceiptKey(value.query?.expected_receipt)!==codeReceiptKey(expectedReceipt)||codeReceiptKey(value.graph?.receipt)!==codeReceiptKey(expectedReceipt))return false;
          // Applying may retire the originating selection; successful apply is final.
          return await workbench.applyQualifiedImpact(value,{expectedReceipt,isCurrent:valid});
        };
        if(!openResourceHistory({resourceId:resource.id,name:selection.node.name||'Selected source',provider:'host',isContextCurrent:live,onRecordedImpact,exactOnly:true,managedGroups:true,changeSetContext}))return {ok:false,message:'History is busy or unavailable.'};
        return {ok:true,message:'Opened recorded change fragments for this resource.'};
      }
      if(kind==='open'){
        if(result.destination?.provider!=='host'||typeof result.destination.resource?.ref!=='string')return {ok:false,message:'Editor destination unavailable.'};
        const expectedRevision = result.destination.expected_revision;
        if(range&&(expectedRevision?.kind!=='hostFingerprint'||range.sourceHash!==result.source?.source_hash))
          return {ok:false,message:'The exact indexed source range is no longer available.'};
        const opened=await openResource(result.destination.resource.ref,{isCurrent:selection.isCurrent,
          ...(range?{expectedRevision,sourceRange:range}:{}),
          handoffCurrent:()=>owner===getScope().accountId && epoch===getScope().epoch && codeEpoch===getCodeEpoch()
            && selectionCurrent() && selectedWorkspace.workspaceId===selection.workspaceId});
        return opened?{ok:true,message:range?'Opened witnessed source range in Editor.':'Opened current resource in Editor.'}:{ok:false};
      }
      return composer.appendCodeEvidence(result,{expected:draft,isCurrent:selection.isCurrent,ask:kind==='ask'});
    },
    readResourceCapabilities:async(workspaceId,signal)=>{
      const response=await fetch(`${base}/api/memory/code/resource`,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_id:workspaceId,operation:'capabilities'}),signal});
      if(!response.ok)return {available:false,reason:'Source bridge unavailable.'};
      const result=await response.json();
      if(result.schema!=='open-clank.code-resource/v1'||result.workspace_id!==workspaceId)return {available:false,reason:'Invalid source capability.'};
      return result.capabilities?.find(cap=>cap.kind==='code')||{available:false,reason:'Code source producer unavailable.'};
    },readPreference:()=>preference(),writePreference:value=>preference(value),
    async saveRecordedInvestigation({workspaceId, receipt, pages, title, isCurrent}) {
      const target = getScope();
      const valid = () => current() && isCurrent() && sameSaveScope(target, getScope()) &&
        selectedWorkspace.workspaceId === workspaceId && receipt?.workspace_id === workspaceId;
      const {buildRecordedInvestigation} = await import('./codeInvestigation.js');
      if (!valid()) throw new Error('The workspace changed.');
      const manifest = buildRecordedInvestigation(pages, receipt);
      const key = JSON.stringify([title, manifest]);
      if (!investigationActions.has(key)) investigationActions.set(key, crypto.randomUUID().replaceAll('-', ''));
      const body = {version:1, workspace:target.workspace, name:title, title, ...manifest, action_id:investigationActions.get(key)};
      const result = await api('/logical-change-sets', {method:'POST',body:JSON.stringify(body)}, target.workspace);
      if (!valid() || !(result?.state === 'complete' || result?.state === 'status_only' && result.receipt?.state === 'complete') ||
          !result.receipt?.document_id || !result.receipt.head) throw new Error('Save outcome is pending.');
      const documentId = result.receipt.document_id;
      return {documentId, open:async () => {
        if (!valid()) return;
        await refreshIndexedDocument(documentId, target);
        if (valid()) openDocument(documentId, 'notes');
      }};
    },
    async readRecordedActivity({workspaceId, receipt, signal, relativePath = '', cursor = null}) {
      const valid = () => current() && !signal?.aborted && workspaceId === selectedWorkspace.workspaceId
        && receipt?.workspace_id === workspaceId && typeof receipt.checkout_id === 'string';
      if (!valid()) throw new Error('Graph workspace changed');
      const issued = await filesFacadeClient.workspaceResource(workspaceId, relativePath, {signal});
      if (!valid() || issued.workspace?.id !== workspaceId || issued.resource?.provider !== 'host'
          || !/^resource-[0-9a-f]{64}$/.test(issued.resource.id))
        throw new Error('Recorded workspace activity unavailable');
      const params = new URLSearchParams({graph_activity:'true', graph_workspace_id:workspaceId,
        graph_checkout_id:receipt.checkout_id});
      if (cursor) params.set('cursor', cursor);
      const response = await fetch(`${base}/api/history/resources/${encodeURIComponent(issued.resource.id)}/workspace-recorded-activity?${params}`,
        {signal, credentials:'same-origin', cache:'no-store'});
      if (!response.ok) throw new Error('Recorded workspace activity unavailable');
      const data = await response.json(), scope = data.projection?.graph_scope;
      if (!valid() || scope?.workspace_id !== workspaceId || scope.checkout_id !== receipt.checkout_id
          || scope.workspace_revision !== issued.workspace.revision || scope.policy_generation !== issued.generation)
        throw new Error('Recorded activity scope changed');
      return data;
    },
    readPromptBudget:()=>preference(undefined,'code_context_prompt_budget'),
    writePromptBudget:value=>preference(value,'code_context_prompt_budget')});
  // From Editor focuses the supplied file once. Subsequent mounts restore the selected symbol.
  selectedWorkspace.openRelative = '';
  // A minimized native window retains its scope/subscription, not GPU work.
  // Actual close, mode replacement and scope invalidation still dispose it.
  const graphWindow=graphContext?.window;
  const syncVisibility=()=>workbench.setVisible?.(graphWindow?.visible !== false);
  const visibilityObserver=new MutationObserver(syncVisibility);
  visibilityObserver.observe(graphWindow.root,{attributes:true,attributeFilter:['class','style']});
  const disposeWorkbench=workbench.dispose;
  workbench.dispose=()=>{folderRestore?.abort();folderRestore=null;visibilityObserver.disconnect();disposeWorkbench.call(workbench);};
  syncVisibility();
  setController(workbench);
  wrap._copalDestroy=()=>workbench.dispose();
  void restoreCodeFolder();
}
