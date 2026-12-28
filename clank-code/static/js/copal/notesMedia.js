import { uiMessage as t } from '../util/uiMessage.js';
import { styledConfirm, styledPrompt } from '../dialogPrimitives.js';
import { filesFacadeClient } from '../filesFacadeClient.js';
import { captureFeedbackScope } from '../editor/feedbackScope.js';
import { createImagePersistence } from '../editor/imagePersistence.js';
import { metadataDetails, metadataLabel, readIwiPreview } from '../editor/previewModel.js';
import { createEditorLifetime } from '../editor/state.js';
import { captureDeliverableAppearance } from '../theme.js';
import { findWorkspaceLeaf, groupForLeaf, setWorkspaceLeafMode } from './notesWorkspace.js';
import { createResourcePicker } from './resourcePicker.js';

function disposeDeliverable(cache, type) {
  cache[type + 'Mount'] = null;
  cache[type + 'Unsubscribe']?.();
  cache[type + 'Unsubscribe'] = null;
  cache[type + 'View']?.dispose();
  cache[type + 'View'] = null;
}

export function disposeMediaLeaf(cache) {
  cache.videoReview?.dispose();
  cache.videoReview = null;
  cache.videoSignature = null;
  cache.videoMount = null;
  cache.iwiController?.abort();
  cache.iwiController = null;
  cache.iwiSignature = null;
  if (cache.iwiObjectURL) URL.revokeObjectURL(cache.iwiObjectURL);
  cache.iwiObjectURL = null;
  disposeDeliverable(cache, 'workbook');
  disposeDeliverable(cache, 'slide');
}

export function createNotesMedia({
  h, state, context, currentScope, bufferScope, activeLeaf, pickerScope, capturePickerOrigin, pickerOriginCurrent, registerReadingContextMenu,
  restoreEmptyCanvas, recoverBlankLeaf, imageRecoveryInScope, commandButton, openSavedImage, showImageMountRecovery, closeImage,
  chooseWritableHostFolder, disposeRawEditor, sourceEditBuffer, sourceValue, bindDeliverableContext,
  applyDocumentTransaction, updateSourceLeaf, updateLeafStatus, persist, render,
}) {
  function renderMediaLeaf(cache, leaf, doc, current) {
    if(doc.kind==='host-video') {
      const resource=doc.resource, ref=resource?.locator?.opaqueRef, revision=resource?.revision, format=doc.previewFormat;
      const signature=JSON.stringify([ref,revision,format?.policyGeneration,doc.recordingJobHint,doc.recordingCoverage]);
      cache.header.replaceChildren(h('strong',{text:doc.name}),h('span',{class:'copal-leaf-mode',text:'Read-only recording'}));
      if(cache.videoSignature!==signature || cache.videoResource!==resource) {
        cache.videoReview?.dispose();cache.videoSignature=signature;cache.videoResource=resource;
        const owner=current, scope=currentScope(owner), generation=state.filesGeneration, policy=state.filesPolicyGeneration;
        const bound=()=>context()===owner && currentScope(owner)===scope && state.filesGeneration===generation && state.filesPolicyGeneration===policy && owner.noteLeafViews?.get(leaf.id)===cache && cache.doc===doc && doc.resource===resource && resource?.locator?.opaqueRef===ref;
        const valid=()=>bound() && cache.root.isConnected;
        if(!ref || !revision || format?.formatId!=='video' || !bound()) {cache.body.textContent='Recording source is unavailable.';return cache.root;}
        const url=filesFacadeClient.contentUrl(ref,{purpose:'preview',expectedRevision:revision});
        const attempts=owner.noteVideoFrameAttempts ||= new Map(), attempt=attempts.get(doc.id) || {};attempts.set(doc.id,attempt);
        const trimAttempts=owner.noteVideoTrimAttempts ||= new Map(), trimAttempt=trimAttempts.get(doc.id) || {};trimAttempts.set(doc.id,trimAttempt);
        const scopeCurrent=()=>context()===owner && currentScope(owner)===scope && state.filesGeneration===generation && state.filesPolicyGeneration===policy;
        const exportAttempts=owner.noteVideoExportAttempts ||= new Map(), exportAttempt=exportAttempts.get(doc.id) || {};exportAttempts.set(doc.id,exportAttempt);
        const mount = Symbol();
        cache.videoMount = mount;
        cache.body.textContent = 'Loading recording…';
        void import('../editor/videoReview.js').then(({mountVideoReview}) => {
          if (!valid() || cache.suspended || cache.videoMount !== mount) return;
          cache.videoReview=mountVideoReview(cache.body,{url,name:doc.name,resourceRef:ref,isCurrent:valid,
            recordingCoverage:doc.recordingCoverage,nativeRecording:Boolean(doc.recordingJobHint),hasPendingFrame:()=>Boolean(attempt.unknown || attempt.handles?.length),
            hasPendingTrim:()=>Boolean(trimAttempt.jobID),
            hasPendingExport:()=>Boolean(exportAttempt.operationID),
            onCheckExport:async()=>{if(!scopeCurrent() || !exportAttempt.operationID || exportAttempt.busy)throw Error('Original export status is unavailable.');
              exportAttempt.busy=true;try{const id=exportAttempt.operationID;const result=await filesFacadeClient.operationReceipt(id);
                if(!scopeCurrent() || exportAttempt.operationID!==id)throw Error('Original account or Files scope changed.');
                if(['complete','failed','cancelled'].includes(result?.state))exportAttempt.operationID=null;
                return `Original export: ${result?.state || 'unknown'}. ${exportAttempt.operationID?'Check status again; do not resubmit.':''}`;
              }finally{exportAttempt.busy=false;}},
            onExport:async(selectionCurrent)=>{if(exportAttempt.busy || exportAttempt.operationID)throw Error('Check the original export status first.');
              const chat=String(window.sessionModule?.getCurrentSessionId?.() || ''),origin=capturePickerOrigin();
              const frozenRevision={kind:revision.kind,value:revision.value},resourceID=String(resource.key?.resourceId || ''), recordingJobHint=doc.recordingJobHint || null;
              const stillCurrent=()=>valid() && selectionCurrent() && pickerOriginCurrent(origin) && activeLeaf(owner.noteWorkspace)?.id===leaf.id
                && String(window.sessionModule?.getCurrentSessionId?.() || '')===chat && resource?.revision?.kind===frozenRevision.kind
                && resource?.revision?.value===frozenRevision.value && String(resource.key?.resourceId || '')===resourceID && (doc.recordingJobHint || null)===recordingJobHint;
              if(!chat || !resourceID || !stillCurrent())throw Error('The original task or recording changed.');
              exportAttempt.busy=true;try{
                const response=await fetch(`/api/session/${encodeURIComponent(chat)}/plan/feedback`,{credentials:'same-origin',cache:'no-store'});
                const data=await response.json();if(!stillCurrent() || !response.ok || !Array.isArray(data.entries))throw Error('Feedback is unavailable.');
                const notes=data.entries.filter(entry=>entry?.resourceTarget?.resource?.resourceID===resourceID
                  && entry.resourceTarget.resource.revision?.kind===frozenRevision.kind && entry.resourceTarget.resource.revision?.value===frozenRevision.value
                  && ['frame','time_range'].includes(entry.resourceTarget.anchor?.kind) && typeof entry.id==='string').slice(0,64);
                if(!notes.length)throw Error('No matching recorded feedback is available.');
                const chosen=await styledPrompt(notes.map((entry,i)=>`${i+1}. ${String(entry.text || '').slice(0,160)}`).join('\n')+'\n\nEnter note numbers separated by commas.',{title:'Choose feedback to export'});
                if(chosen==null)return;if(!stillCurrent())throw Error('The original recording changed.');
                const numbers=chosen.split(',').map(value=>value.trim());
                if(!numbers.length || numbers.some(value=>!/^\d+$/.test(value) || +value<1 || +value>notes.length) || new Set(numbers.map(Number)).size!==numbers.length)throw Error('Choose distinct listed note numbers.');
                const selected=numbers.map(value=>notes[Number(value)-1].id);
                const includeSource=await styledConfirm('Include the original recording in the ZIP? Playback times remain unverified.',{title:'Recording export',confirmText:'Include recording'});
                if(!stillCurrent())throw Error('The original recording changed.');
                const destination=await new Promise(resolve=>{const picker=createResourcePicker({client:filesFacadeClient,purpose:'folder',...pickerScope(),originWindow:origin.window,
                  getGeneration:()=>Number(state.filesGeneration || state.contextEpoch || 0),getAccountScope:()=>String(state.accountId || ''),getWorkspaceScope:()=>String(state.workspace || ''),
                  isOriginCurrent:stillCurrent,isCompatible:item=>item.provider==='host' && item.capabilities?.write===true ? '' : 'Choose a writable Host folder.',
                  onSelect:item=>{resolve(item.ref);return true;},onCancel:()=>resolve(null),onClose:()=>resolve(null)});void picker.open();});
                if(!destination)return;if(!stillCurrent())throw Error('The original recording changed.');
                const name=await styledPrompt('Name the new ZIP.',{title:'Export feedback',defaultValue:`${String(doc.name || 'recording').replace(/\.webm$/i,'')}-feedback.zip`});
                if(name==null)return;if(!stillCurrent())throw Error('The original recording changed.');
                if(!await styledConfirm(`Export ${selected.length} selected feedback item(s)${includeSource?' with the recording':''} to ${name}? Times are unverified playback hints.`,{title:'Review export',confirmText:'Export'}))return;
                if(!stillCurrent())throw Error('The original recording changed.');
                const id=crypto.randomUUID();exportAttempt.operationID=id;
                const result=await fetch('/api/files-v1/recording-bundle',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:1,session_id:chat,source_ref:ref,expected_revision:frozenRevision,feedback_ids:selected,include_source:includeSource,operation_id:id,item_id:'bundle',destination_ref:destination,name,...(recordingJobHint ? {original_job_id:recordingJobHint} : {})})});
                const payload=await result.json();if(!scopeCurrent() || exportAttempt.operationID!==id)throw Error('Original export outcome is unknown; check status.');
                if(!result.ok)throw Error('Original export outcome is unknown; check status.');
                if(['complete','failed','cancelled'].includes(payload?.state))exportAttempt.operationID=null;
                if(payload?.state!=='complete')throw Error('Export pending; check original status.');
                return true;
              }finally{exportAttempt.busy=false;}},
            onTeach:async(anchor,selectionCurrent)=>{
              const frozenRevision={kind:revision.kind,value:revision.value};
              const selectionValid=()=>valid() && selectionCurrent() && resource?.revision?.kind===frozenRevision.kind && resource?.revision?.value===frozenRevision.value;
              if(!selectionValid())throw Error('The original recording changed.');
              const {reviewRecordingSkillDraft}=await import('../skills.js');
              if(!selectionValid())throw Error('The original recording changed.');
              const intentCurrent=()=>currentScope(owner)===scope && state.filesGeneration===generation && state.filesPolicyGeneration===policy;
              const statusCurrent=()=>currentScope(owner)===scope;
              if(!reviewRecordingSkillDraft({sourceLabel:String(doc.name || 'Recording'),target:{resourceRef:ref,expectedRevision:frozenRevision,anchor},isCurrent:intentCurrent,statusCurrent}))
                throw Error('Finish the existing Skills draft first.');
              const modal=document.getElementById('memory-modal');
              if(!modal || modal.classList.contains('hidden')) (document.getElementById('tool-memory-btn') || document.getElementById('rail-memory'))?.click();
              document.querySelector('.memory-tab[data-memory-tab="add"]')?.click();
            },
            onCheckTrim:async()=>{const checkCurrent=()=>scopeCurrent() && valid();
              if(!checkCurrent() || trimAttempt.busy || !trimAttempt.jobID)throw Error('Original trim status is unavailable.');
              trimAttempt.busy=true;try{const {describeTrimTiming}=await import('../mediaJobFlow.js');const id=trimAttempt.jobID;
                if(!checkCurrent())throw Error('Original recording view changed.');
                let result=await filesFacadeClient.mediaAction('status',id);if(!checkCurrent() || trimAttempt.jobID!==id)throw Error('Original recording view changed.');
                if(result?.state==='collecting'){result=await filesFacadeClient.mediaAction('collect',id);if(!checkCurrent() || trimAttempt.jobID!==id)throw Error('Original recording view changed.');}
                const timing=result?.trimTiming ? ` ${describeTrimTiming(result.trimTiming)}` : '';
                if(['complete','failed','cancelled'].includes(result?.state))trimAttempt.jobID=null;
                return `Trim job ${id}: ${result?.state || 'unknown'}.${timing}${result?.state==='unknown_outcome'?' Check the original job in Media jobs; do not resubmit.':''}`;
              }finally{trimAttempt.busy=false;}},
            onTrim:async(range,selectionCurrent)=>{if(trimAttempt.busy || trimAttempt.jobID)throw Error('Check the original trim job first.');
              const chat=String(window.sessionModule?.getCurrentSessionId?.() || ''), origin=capturePickerOrigin();
              const frozenRevision={kind:revision.kind,value:revision.value}, frozenResourceID=String(resource.key?.resourceId || ''), frozenName=String(doc.name || '');
              const stillCurrent=()=>valid() && selectionCurrent() && pickerOriginCurrent(origin) && activeLeaf(owner.noteWorkspace)?.id===leaf.id
                && String(window.sessionModule?.getCurrentSessionId?.() || '')===chat && resource?.revision?.kind===frozenRevision.kind && resource?.revision?.value===frozenRevision.value
                && String(resource.key?.resourceId || '')===frozenResourceID;
              if(!chat || !frozenResourceID || !stillCurrent())throw Error('The original task or recording changed.');
              const chooseDestination=()=>new Promise(resolve=>{const picker=createResourcePicker({client:filesFacadeClient,purpose:'folder',...pickerScope(),originWindow:origin.window,
                getGeneration:()=>Number(state.filesGeneration || state.contextEpoch || 0),getAccountScope:()=>String(state.accountId || ''),getWorkspaceScope:()=>String(state.workspace || ''),
                isOriginCurrent:stillCurrent,isCompatible:item=>item.provider==='host' && item.capabilities?.write===true ? '' : 'Choose a writable Host folder.',
                onSelect:item=>{resolve(item.ref);return true;},onCancel:()=>resolve(null),onClose:()=>resolve(null)});void picker.open();});
              trimAttempt.busy=true;try{const {runTrimMediaFlow}=await import('../mediaJobFlow.js');
                await runTrimMediaFlow({client:filesFacadeClient,ui:{styledPrompt,styledConfirm},sessionID:chat,current:stillCurrent,chooseDestination,
                  source:{resourceRef:ref,resourceID:frozenResourceID,name:frozenName,revision:frozenRevision,startMs:range.startMs,endMs:range.endMs},
                  onIssued:id=>{trimAttempt.jobID=id;},status:(message,error=false)=>{if(stillCurrent())cache.status.textContent=message;}});
              }finally{trimAttempt.busy=false;}},
            onCheckFrame:async()=>{if(!scopeCurrent())throw Error('Original account or Files scope changed.');if(attempt.unknown)throw Error('Original frame save outcome is unknown; do not resubmit.');if(!attempt.handles?.length)return 'No frame save is pending.';const files=await import('../files.js');const result=await files.reconcileBrowserReportImport(attempt.handles,{isCurrent:scopeCurrent});if(!scopeCurrent())throw Error('Original account or Files scope changed.');if(!result?.terminal){attempt.handles=result?.receiptHandles || attempt.handles;throw Error('Frame save remains pending.');}attempt.handles=null;return result.committed?'Frame copy saved; source correspondence is unverified.':'Frame copy was not saved.';},
            onSaveFrame:async(blob,timeMs,selectionCurrent)=>{if(attempt.busy || attempt.unknown || attempt.handles?.length)throw Error('Check the previous frame save status first.');attempt.busy=true;try{
              const files=await import('../files.js');if(!valid()||!selectionCurrent())throw Error('Recording or selected frame changed.');
              const frameFile=new File([blob],`${doc.name.replace(/\.webm$/i,'')}-frame.png`,{type:'image/png'}), source={version:1,kind:'video_frame_copy',sourceRef:ref,expectedRevision:revision,timeHintMs:timeMs};
              let result,dispatched=false;try{result=await files.importBrowserReportFile(frameFile,{purpose:'video-frame',videoFrameSource:source,isCurrent:()=>valid()&&selectionCurrent(),beforeDispatch:async()=>{const stat=await filesFacadeClient.stat(ref);const ok=valid()&&selectionCurrent()&&stat?.id===resource.key.resourceId&&stat?.revision?.kind===revision.kind&&stat?.revision?.value===revision.value;if(ok)dispatched=true;return ok;}});}catch(error){if(dispatched)attempt.unknown=true;throw error;}
              if(result?.receiptHandles?.length){attempt.handles=result.receiptHandles;throw Error('Frame save pending; check its status.');}
              if(result?.submitted && !result?.committed && !result?.rejected){attempt.unknown=true;throw Error('Frame save outcome unknown; do not resubmit.');}
              if(!result?.committed)throw Error(result?.cancelled?'Frame save cancelled.':'Frame copy was not saved.');
            }finally{attempt.busy=false;}},onFeedback:async(anchor,selectionCurrent,explaining)=>{
            const chat=String(window.sessionModule?.getCurrentSessionId?.() || '');
            const stillCurrent=()=>valid() && selectionCurrent() && String(window.sessionModule?.getCurrentSessionId?.() || '')===chat && activeLeaf(owner.noteWorkspace)?.id===leaf.id;
            if(!chat || !stillCurrent())throw Error('The original task or recording changed.');
            const witness=await captureFeedbackScope(chat,stillCurrent);if(!stillCurrent())throw Error('The original task or recording changed.');
            const detail={chat,target:{resourceRef:ref,expectedRevision:revision,anchor,scope:witness},label:'Recording playback position · unverified',isCurrent:stillCurrent,accepted:false};
            detail.text=explaining ? 'Explain the selected recording position or range. No video frames or transcript were supplied; state when the available tools cannot inspect them.' : 'Recording annotation: ';
            document.dispatchEvent(new CustomEvent('openclank:resource-feedback-draft',{detail}));
            if(!detail.accepted)throw Error('Open the original task feedback panel and finish its current draft first.');
          }});
          cache.status.textContent='Playback position is an unverified hint; original recording is unchanged.';
        }).catch(error => {
          if (valid() && !cache.suspended && cache.videoMount === mount) {
            cache.body.textContent = error.message || 'Recording preview is unavailable.';
          }
        });
      }
      return cache.root;
    }
    if (['safetensors-inspect','model-header-inspect'].includes(doc.kind)) {
      const ref=doc.resource?.locator?.opaqueRef, revision=doc.resource?.revision, format=doc.previewFormat;
      const signature=JSON.stringify([ref,revision,format?.policyGeneration]);
      cache.header.replaceChildren(h('strong',{text:doc.name || metadataLabel(format?.formatId)}),h('span',{class:'copal-leaf-mode',text:'Read-only declarations'}));
      if (cache.iwiSignature !== signature) {
        cache.iwiController?.abort(); cache.iwiSignature=signature;
        const owner=current, scope=currentScope(owner), generation=state.filesGeneration, policy=state.filesPolicyGeneration;
        const controller=new AbortController(); cache.iwiController=controller;
        const valid=()=>!controller.signal.aborted && context()===owner && currentScope(owner)===scope && state.filesGeneration===generation
          && state.filesPolicyGeneration===policy && owner.noteLeafViews?.get(leaf.id)===cache && cache.doc===doc;
        cache.body.replaceChildren(h('p',{text:format?.formatId === 'wasm' ? 'Reading bounded section framing…' : format?.formatId === 'fastfile' ? 'Scanning bounded FastFile candidates…' : format?.formatId === 'asar' ? 'Reading bounded archive header…' : 'Reading bounded model header…'}));
        void (async()=>{ try {
          const result=await filesFacadeClient.inspectModelHeader(ref,revision,{signal:controller.signal,format:format.formatId});
          if (!valid()) return;
          cache.body.replaceChildren(h('pre',{text:metadataDetails(result,ref,revision,format.policyGeneration,format.formatId)}));
          cache.status.replaceChildren(h('span',{text:format.formatId === 'wasm' ? 'Framing only; module and payload not validated' : format.formatId === 'fastfile' ? 'Heuristic candidates; payload not verified' : 'Header declarations; payload not verified'}));
        } catch(error) { if(valid()) cache.body.replaceChildren(h('p',{class:'copal-inspector-error',text:error.message || 'Inspection unavailable.'})); } })();
      }
      return cache.root;
    }
    if (doc.kind === 'derived-iwi-preview') {
      const ref = doc.resource?.locator?.opaqueRef, revision = doc.resource?.revision, format = doc.previewFormat;
      const signature = JSON.stringify([ref, revision, format?.decoderGeneration, format?.policyGeneration]);
      cache.header.replaceChildren(h('strong', { text:doc.name || 'IWI preview' }), h('span', { class:'copal-leaf-mode', text:'Read-only preview' }));
      if (cache.iwiSignature !== signature) {
        cache.iwiController?.abort();
        if (cache.iwiObjectURL) URL.revokeObjectURL(cache.iwiObjectURL);
        cache.iwiObjectURL = null; cache.iwiSignature = signature;
        const owner = current, scope = currentScope(owner), generation = state.filesGeneration, policy = state.filesPolicyGeneration;
        const controller = new AbortController(); cache.iwiController = controller;
        const valid = () => !controller.signal.aborted && context() === owner && currentScope(owner) === scope
          && state.filesGeneration === generation && state.filesPolicyGeneration === policy && owner.noteLeafViews?.get(leaf.id) === cache
          && cache.doc === doc && JSON.stringify([doc.resource?.locator?.opaqueRef, doc.resource?.revision,
            doc.previewFormat?.decoderGeneration, doc.previewFormat?.policyGeneration]) === signature;
        cache.body.replaceChildren(h('p', { text:'Loading read-only preview…' }));
        void (async () => {
          try {
            if (!ref || format?.resourceRef !== ref || (Number(policy) > 0 && Number(format.policyGeneration) !== Number(policy))) throw new Error('The preview scope changed. Reopen the source.');
            const response = await fetch(filesFacadeClient.contentUrl(ref, { purpose:'preview', expectedRevision:revision }), { signal:controller.signal });
            if (!valid()) return;
            const result = await readIwiPreview(response, { descriptor:format, revision, signal:controller.signal });
            if (!valid()) return;
            cache.iwiObjectURL = URL.createObjectURL(result.blob);
            const preview = h('div', { class:'copal-asset-view image' }, h('img', { src:cache.iwiObjectURL, alt:doc.name || 'IWI preview', 'data-copal-image-preview':'', tabindex:'0' }));
            registerReadingContextMenu(preview, cache);
            cache.body.replaceChildren(preview);
            cache.status.replaceChildren(h('span', { text:`Read-only ${result.evidence.variant} preview` }));
          } catch (error) {
            if (valid()) cache.body.replaceChildren(h('p', { class:'copal-inspector-error', text:error.message || 'The IWI preview is unavailable.' }));
          }
        })();
      }
      return cache.root;
    }
    if (doc.kind === 'image-session') {
      const image = current.noteImages?.get(doc.id) || restoreEmptyCanvas(current, leaf);
      cache.root.classList.add('orb-image-leaf');
      cache.header.hidden = true;
      if (!image || !leaf.image?.viewId) {
        if (!image && leaf.image?.recovery?.sourceKey == null && leaf.image?.recovery?.draftId && !cache.blankRecoveryStarted) { cache.blankRecoveryStarted=true; cache.body.textContent='Checking image draft…'; void recoverBlankLeaf(current,leaf,cache).catch(error=>{if (current.noteLeafViews?.get(leaf.id)===cache) cache.body.textContent=error.message || 'Blank image recovery is unavailable.';}); }
        else if (!cache.blankRecoveryStarted) {
          const recovery=leaf.image?.recovery;
          const status=h('p',{text:'Image recovery is unavailable. The saved recovery details are preserved.'});
          cache.body.replaceChildren(status);
          if (recovery?.sourceKey?.provider==='files' && recovery.opaqueRef && recovery.sourceRevision && imageRecoveryInScope(recovery,current)) {
            const scope=currentScope(current);
            const isCurrent=()=>context()===current && currentScope(current)===scope &&
              findWorkspaceLeaf(current.noteWorkspace,leaf.id)===leaf && leaf.image.recovery===recovery &&
              current.noteLeafViews?.get(leaf.id)===cache && current.window?.visible;
            cache.body.append(commandButton('Reopen saved image',async ()=>{
              if (!isCurrent()) return;
              try {
                await openSavedImage({resourceRef:recovery.opaqueRef,expectedRevision:recovery.sourceRevision,
                  expectedApp:'imps',isCurrent,validateResponse:response=>{
                    if (response?.resource?.id!==recovery.sourceKey.resourceId) throw new Error('The saved image identity changed.');
                  }});
              } catch (_) {
                if (isCurrent()) status.textContent='The saved image is unavailable. Try again when Files is available, or reopen the exact image from Files.';
              }
            }));
          }
        }
        return cache.root;
      }
      image.views ||= new Map();
      const viewId=leaf.image.viewId;
      let imageView=image.views.get(viewId);
      if (!imageView) { imageView={id:viewId,leafId:leaf.id,runtime:null,lifetime:null,mounting:false,mountAttempt:0,mountBlocked:false}; image.views.set(viewId,imageView); }
      if (imageView.leafId !== leaf.id) { cache.body.textContent='Image view identity conflict.'; return cache.root; }
      cache.imageId=doc.id; cache.imageViewId=viewId;
      cache.photoActions ||= h('div', { class:'copal-popover-menu orb-photo-actions' });
      if (imageView.runtime && !imageView.mounting && !imageView.runtime.isEditorOpen()) { imageView.lifetime?.dispose(); imageView.lifetime=null; imageView.runtime=null; }
      if (imageView.mountBlocked && !imageView.mounting) showImageMountRecovery(current,image,imageView,cache,leaf.id);
      if (!imageView.runtime && !imageView.mounting && !imageView.mountBlocked) {
        imageView.mounting=true;
        imageView.mountAttempt++;
        const owner=current, scope=image.scope, session=image.session, root=cache.body, view=imageView;
        const currentView=()=>context()===owner && currentScope(owner)===scope && owner.noteImages?.get(doc.id)===image && image.views.get(viewId)===view && owner.noteLeafViews.get(leaf.id)===cache;
        const authority={isActive:()=>context()===owner,validateScope:target=>currentScope(owner)===scope && target.scope.accountId===state.accountId && target.scope.workspaceId===String(state.workspace || '') && document.body.dataset.accountId===target.scope.accountId,
          validate:target=>authority.validateScope(target) && (image.blank ? target.sessionId===session.sessionId && target.sourceKey==null && target.sourceRevision==null && target.sourceDigest==null && target.opaqueRef==null && target.projectId==null && target.projectRevision==null : target.sourceKey?.provider==='files')};
        (async()=>{ try {
          if (image.initialLoad) await image.initialLoad;
          if (!currentView()) return;
          const {createImageRuntime}=await import('../editor/photoCraft.js');
          if (image.initialLoad) await image.initialLoad;
          if (!currentView()) return;
          if (!authority.validateScope(session.captureTarget())) throw new Error('Image authority changed');
          const retained=Boolean(session.getPersistenceController()?.opened);
          view.lifetime=createEditorLifetime();
          const persistence=session.getPersistenceController()?.adapter || createImagePersistence({session,authority,filesClient:filesFacadeClient});
          const visible = () => root.isConnected && authority.isActive() && owner.window.visible && !owner.window.body.hidden
            && groupForLeaf(owner.noteWorkspace,leaf.id)?.activeLeafId === leaf.id;
          root.replaceChildren();
          const status=(message,error=false)=>{ if (currentView()) owner.window?.setStatus(message,error); };
          const saveExport=async file=>{
            const valid=()=>currentView() && visible() && authority.validateScope(session.captureTarget());
            const folder=await chooseWritableHostFolder(owner,valid,t('Image editor'));
            if (!folder || !valid()) return;
            const chosen=await styledPrompt(t('Save as copy'),{defaultValue:file.name,maxLength:200});
            if (chosen==null || !valid()) return;
            const ext=file.name.slice(file.name.lastIndexOf('.'));
            const name=chosen.trim()+(chosen.trim().toLowerCase().endsWith(ext.toLowerCase()) ? '' : ext);
            if (name.length>200 || name===ext || /[\/\\\x00-\x1f]/.test(name)) throw Error(t('Enter a file name.'));
            const operationId=crypto.randomUUID();
            const receipt=await filesFacadeClient.importFile(file,{operationId,itemId:operationId,
              generation:folder.generation,destinationRef:folder.ref,name,collision:'fail'});
            if (!valid()) return;
            const result=receipt?.items?.find(item=>item.item_id===operationId);
            if (result?.outcome==='conflict') throw Error(t('That file already exists. Choose another name.'));
            if (receipt?.state!=='complete' || !['committed','unchanged'].includes(result?.outcome) || !result.resource_ref) {
              throw Error(t('Check the destination before retrying. The copy could not be confirmed.'));
            }
            status(t('Saved')+' · '+name);
          };
          view.runtime=createImageRuntime({session,root,lifetime:view.lifetime,authority,persistence,windowRoot:owner.window.content || owner.window.root,
            viewId,hostOriginal:image.hostOriginal,actions:cache.photoActions,saveExport,status,
            close:()=>currentView() && visible() && !leaf.pinned && closeImage(leaf)});
          root.style.visibility='hidden';
          view.runtime.setVisible(visible());
          const runtime=view.runtime, attachmentSource=image.initialAttachment;
          const load=(async()=>{
            const result=retained ? await runtime.mountRetained() :
              attachmentSource ? await runtime.openAttachmentSource(attachmentSource,doc.name,image.initialProvenance) :
              image.blank ? await runtime.openEditor(null,null,image.presetSize,doc.name) : await runtime.openResource(session.captureTarget().opaqueRef);
            if (result?.status==='unavailable' || !runtime.isSceneReady()) throw new Error(result?.reason || 'Image opening did not finish.');
            session.markInitialized();
            if (!authority.validateScope(session.captureTarget())) throw new Error('Image authority changed');
            image.initialAttachment=null; image.initialProvenance=null;
            if (!attachmentSource && (!retained || image.restoreDraft) && session.captureTarget().draftId) {
              image.restoreDraft=true;
              const restored=await session.restoreDraft(viewId);
              if (restored?.status!=='restored') throw new Error(restored?.reason || 'Image draft restore unavailable');
              image.restoreDraft=false;
            }
          })();
          if (!retained || image.restoreDraft) image.initialLoad=load;
          try { await load; } finally { if (image.initialLoad===load) image.initialLoad=null; }
          if (!currentView()) { view.runtime?.retireView?.(); return; }
          root.style.visibility='';
          view.runtime.setSharedCommands(Boolean(current.noteWorkbenchMenu));
          if (view.runtime.isPhotoCraft && activeLeaf(owner.noteWorkspace)?.id === leaf.id) {
            current.noteWorkbenchMenu?.setContextualMenus?.('photocraft');
            owner.window.root?.classList.add('orb-photo-active');
          }
          view.runtime.setFocused(activeLeaf(owner.noteWorkspace)?.id === leaf.id);
          view.runtime.setVisible(visible());
          cache.status.hidden=true;
          cache.status.style.display='none';
          owner.window?.setStatus('');
          image.readyViews?.get(viewId)?.resolve(view.runtime); image.readyViews?.delete(viewId);
        } catch (error) {
          image.readyViews?.get(viewId)?.reject(error); image.readyViews?.delete(viewId);
          view.lifetime?.dispose(); view.lifetime=null; view.runtime=null; view.mountBlocked=true;
          root.style.visibility='';
          if (currentView()) { root.replaceChildren(); showImageMountRecovery(owner,image,view,cache,leaf.id,error?.message); }
        }
        finally { if (!currentView()) { image.readyViews?.get(viewId)?.reject(new Error('The target image view was superseded.')); image.readyViews?.delete(viewId); } view.mounting=false; } })();
      }
      imageView.runtime?.setVisible(true);
      return cache.root;
    }
    return null;
  }

  function renderDeliverableLeaf(cache, leaf, doc, workspace, current) {
    const type = doc.kind === 'slides' ? 'slide' : doc.kind === 'workbook' ? 'workbook' : null;
    if (type !== 'slide' && (cache.slideView || cache.slideMount)) disposeDeliverable(cache, 'slide');
    if (type !== 'workbook' && (cache.workbookView || cache.workbookMount)) disposeDeliverable(cache, 'workbook');
    if (!type) return null;
    if (leaf.mode === 'source' || leaf.rawSource) {
      disposeDeliverable(cache, type);
      if (doc.readOnly || doc.sharedText?.format === doc.kind) {
        disposeRawEditor(cache);
        cache.body.replaceChildren(h('pre', {class:'copal-readonly-source', tabindex:'0', 'aria-label':'Read-only source'},
          h('code', {text:sourceValue(doc)})));
      } else updateSourceLeaf(cache, leaf, doc, workspace);
      updateLeafStatus(cache);
      return cache.root;
    }
    if (cache.editor) disposeRawEditor(cache);
    const bindingFor = () => JSON.stringify([doc.resource?.key, doc.resource?.capabilities?.edit, doc.readOnly]);
    const binding = bindingFor();
    if (cache[type + 'Doc'] !== doc || cache[type + 'Binding'] !== binding) {
      disposeDeliverable(cache, type);
      cache[type + 'Doc'] = doc;
      cache[type + 'Binding'] = binding;
    }
    if (!cache[type + 'View'] && !cache[type + 'Mount']) {
      const scope = currentScope(current);
      const mount = Symbol();
      cache[type + 'Mount'] = mount;
      const valid = () => context() === current && currentScope(current) === scope
        && current.noteLeafViews?.get(leaf.id) === cache && cache.doc === doc
        && !cache.suspended && cache[type + 'Mount'] === mount && bindingFor() === binding;
      const viewOptions = {
        bindContext:(node, hit) => bindDeliverableContext(node, hit, leaf, doc, valid),
        getSource:() => sourceValue(doc),
        readOnly:doc.readOnly === true,
        isCurrent:valid,
        captureAppearance:captureDeliverableAppearance,
        onOpenSource:() => { if (valid()) { setWorkspaceLeafMode(workspace, leaf.id, 'source'); persist(true); render(); } },
        transact:transform => valid() ? applyDocumentTransaction(doc, transform, {origin:doc.kind})
          : {outcome:'failed', message:type === 'slide' ? 'The original slide deck is unavailable.' : 'The original workbook is unavailable.'},
      };
      cache.body.textContent = type === 'slide' ? 'Loading slides…' : 'Loading workbook…';
      void (async () => {
        try {
          const loadView = type === 'slide' ? import('../editor/slideView.js') : import('../editor/workbookView.js');
          const modules = await loadView;
          if (!valid()) return;
          const buffer = sourceEditBuffer(doc);
          if (type === 'slide') cache.slideView = mountSlides(cache, doc, current, valid, modules.mountSlideView, viewOptions);
          else cache.workbookView = modules.mountWorkbookView(cache.body, {...viewOptions, sharedCellMode:doc.sharedText?.format === 'workbook'});
          if (buffer) cache[type + 'Unsubscribe'] = buffer.subscribe(() => { if (valid()) cache[type + 'View']?.refresh(); });
          updateLeafStatus(cache);
        } catch (error) {
          if (valid()) {
            disposeDeliverable(cache, type);
            cache.body.textContent = error.message || 'Editor preview is unavailable.';
          }
        }
      })();
    }
    updateLeafStatus(cache);
    return cache.root;
  }

  function mountSlides(cache, doc, owner, valid, mountSlideView, options) {
    let assets = new Map(), assetController = null, assetTimer = null, disposed = false;
    const view = mountSlideView(cache.body, {...options, sharedTextMode:doc.sharedText?.format === 'slides', getAssets:() => assets});
    function refreshAssets() {
      assetController?.abort();
      assetController = null;
      clearTimeout(assetTimer);
      assets = new Map();
      if (!valid() || disposed) return;
      const source = sourceValue(doc), resource = doc.resource, ref = resource?.locator?.opaqueRef;
      const revision = resource?.revision, accountId = bufferScope(owner)?.accountId;
      if (!ref || !revision || !accountId) return;
      const expectedRevision = JSON.stringify(revision);
      const controller = new AbortController();
      assetController = controller;
      const same = () => !disposed && !controller.signal.aborted && valid() && sourceValue(doc) === source
        && doc.resource === resource && resource?.locator?.opaqueRef === ref && JSON.stringify(resource?.revision) === expectedRevision
        && bufferScope(owner)?.accountId === accountId;
      assetTimer = setTimeout(async () => {
        assetTimer = null;
        try {
          const {acquireSlideAssets} = await import('../editor/slideAssets.js');
          if (!same()) return;
          const result = await acquireSlideAssets({
            source, sourceRef:ref, sourceRevision:revision, filesClient:filesFacadeClient, accountId,
            signal:controller.signal, isCurrent:same,
          });
          if (same() && (result.state === 'ready' || result.state === 'partial')) {
            assets = result.assets;
            view.refresh();
          }
        } catch (_) { /* Retain placeholders when acquisition is unavailable. */ }
      }, 160);
    }
    refreshAssets();
    return {
      refresh() { view.refresh(); refreshAssets(); },
      getSelection:() => view.getSelection(),
      dispose() {
        if (disposed) return;
        disposed = true;
        clearTimeout(assetTimer);
        assetController?.abort();
        assets = new Map();
        view.dispose();
      },
    };
  }

  return { renderMediaLeaf, renderDeliverableLeaf };
}
