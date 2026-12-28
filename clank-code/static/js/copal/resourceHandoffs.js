import { createSharedTextClient } from './sharedTextClient.js';
import { sharedTextHandle, createSharedTextSaveAdapter } from './sharedTextBuffer.js';
import { openSharedTextStream } from '../sharedTextStream.js';
import { parseWorkbook } from '../editor/workbookModel.js';
import { parseSlideDeck } from '../editor/slideModel.js';
import { openScopedImageRef } from './resourceDestinations.js';
import { filesFacadeClient } from '../filesFacadeClient.js';
import { sameSaveScope } from './documentSave.js';
import { normalizeResourceHandle, sameResourceKey, snapshotEnvelope } from './resourceModel.js';
import { appletPath } from '../appletRoutes.js';

export function createResourceHandoffs({
  open, saveScope, getNotesFeature, getEditor, getDocuments, installFilesMutationBridge,
  getActiveFilesBrowser, loadDocuments, editorHandoffCurrent, startNavigation, navigationTicketForEditor,
}) {

  /** Create an unbound image in the current authenticated Editor scope. */
  async function openBlankImage(options = {}) {
    const scope=Object.freeze({...saveScope()});
    if (!scope.accountId || !scope.storageNamespace) throw new Error('Image Editor account authority is unavailable.');
    const opening=open('notes',false), ticket=navigationTicketForEditor(); await opening;
    if (!sameSaveScope(scope,saveScope()) || !editorHandoffCurrent(ticket) || (options.isCurrent && !options.isCurrent())) throw new Error('The originating account or Editor view changed.');
    if (!getNotesFeature()?.openBlankImage) throw new Error('Blank image Editor is unavailable.');
    return getNotesFeature().openBlankImage({name:options.name,presetSize:options.presetSize});
  }

  async function openRetainedHostImage(resourceRef,{expectedRevision,isCurrent=()=>true,groupId=null}={}) {
    const scope=Object.freeze({...saveScope()});
    if (!scope.accountId || !scope.storageNamespace || !isCurrent() ||
        expectedRevision?.kind !== 'hostFingerprint' || typeof resourceRef !== 'string' || !resourceRef) throw new Error('Saved image authority is unavailable.');
    const opening=open('notes',false), ticket=navigationTicketForEditor();
    await opening;
    const current=()=>sameSaveScope(scope,saveScope()) && editorHandoffCurrent(ticket) && isCurrent();
    if (!current() || !getNotesFeature()?.openRetainedHostImage) throw new Error('The original account or Editor view changed.');
    return getNotesFeature().openRetainedHostImage(resourceRef,expectedRevision,current,groupId);
  }

  async function openPendingAttachment(file,isCurrent,provenance) {
    const scope=Object.freeze({...saveScope()});
    if (!scope.accountId || !scope.storageNamespace || typeof isCurrent!=='function' || !isCurrent()) throw new Error('Attachment Editor authority is unavailable.');
    if (!provenance) {
      const {prepareFile}=await import('./orbImageDrop.js');
      provenance=(await prepareFile(file,scope)).initialProvenance;
      if (!sameSaveScope(scope,saveScope()) || !isCurrent()) throw new Error('The originating attachment changed.');
    }
    const opening=open('notes',false), ticket=navigationTicketForEditor(); await opening;
    if (!sameSaveScope(scope,saveScope()) || !editorHandoffCurrent(ticket) || !isCurrent()) throw new Error('The originating attachment changed.');
    return getNotesFeature().openPendingAttachment(file,isCurrent,provenance);
  }

  /** Create one blank image and deliver a captured Files gesture to its exact view. */
  async function openFilesImageInBlank(handoff) {
    const scope=Object.freeze({...saveScope()});
    if (!scope.accountId || !scope.storageNamespace || typeof handoff?.getContext !== 'function' || handoff?.context?.owner!==scope.accountId || handoff?.context?.workspace!==String(scope.workspace || 'default')) throw new Error('Files image handoff authority is unavailable.');
    const opening=open('notes',false), ticket=navigationTicketForEditor(); await opening;
    if (!sameSaveScope(scope,saveScope()) || !editorHandoffCurrent(ticket)) throw new Error('The originating account or Editor view changed.');
    if (!getNotesFeature()?.openFilesCanvasHandoff) throw new Error('Canvas image import is unavailable.');
    return getNotesFeature().openFilesCanvasHandoff(handoff);
  }

  /** Admit an exact Files image into the existing owner-scoped Editor workspace. */
  async function openImageResource(resourceRef, options = {}) {
    const externalCurrent=typeof options.isCurrent === 'function' ? options.isCurrent : () => true;
    return openScopedImageRef(resourceRef, {
      captureScope:saveScope, sameScope:sameSaveScope, expectedRevision:options.expectedRevision || null,
      activateEditor:async () => { const opening=open('notes',false), ticket=navigationTicketForEditor(); await opening; return ticket; },
      navigationCurrent:ticket => externalCurrent() && editorHandoffCurrent(ticket),
      openImage:(ref,guard) => { if (!getNotesFeature()?.openResourceRef) throw new Error('Image Editor exact-open is unavailable.'); return getNotesFeature().openResourceRef({resourceRef:ref,...guard}); },
    });
  }

  /** Open one journal page through an owner-bound opaque Files ref. */
  async function openSharedText({publicationID, name = 'Shared text', isCurrent = () => true} = {}) {
    const scope=saveScope(), ticket=startNavigation();
    const current=()=>sameSaveScope(scope,saveScope()) && isCurrent();
    if (!scope.accountId || !current()) throw new Error('Shared text authority unavailable.');
    const makeClient=(format)=>createSharedTextClient({accountID:scope.accountId,publicationID,format,
      getScope:()=>current()?{accountID:scope.accountId,publicationID,epoch:scope.epoch}:null,
      exchange:async(phase,body)=>{
        const response=await fetch(`/api/files-v1/shared-${format==='workbook'?'workbook':format==='slides'?'slides':'text'}/${phase}`,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        if (!response.ok) throw new Error('Shared resource unavailable.');
        return response.json();
      }});
    let client=makeClient('text'), data=await client.read(), format='text';
    if (!current() || ticket!==navigationTicketForEditor()) return null;
    let workbook=false;try{parseWorkbook(data.text);workbook=true}catch{}
    if(workbook){
      const prior=data;client=makeClient('workbook');data=await client.read();
      if (!current() || ticket!==navigationTicketForEditor()) return null;
      if(data.resource_id!==prior.resource_id || data.role!==prior.role)throw Error('Shared workbook changed.');
      parseWorkbook(data.text);format='workbook';
    } else {
      let slides=false;try{parseSlideDeck(data.text);slides=true}catch{}
      if(slides){const prior=data;client=makeClient('slides');data=await client.read();
        if(!current()||ticket!==navigationTicketForEditor())return null;
        if(data.resource_id!==prior.resource_id||data.role!==prior.role)throw Error('Shared slides changed.');
        parseSlideDeck(data.text);format='slides';}
    }
    const handle=sharedTextHandle({accountID:scope.accountId,publicationID,resourceID:data.resource_id,revision:data.revision,name,role:data.role});
    const adapter=data.role==='editor'?createSharedTextSaveAdapter({client,publicationID,initialText:data.text,initialRevision:data.revision,role:data.role,format}):null;
    const opening=open('notes',false), navigationTicket=navigationTicketForEditor();
    await opening;
    if (!current() || !editorHandoffCurrent(navigationTicket) || !getNotesFeature()?.openSharedText) return null;
    history.pushState({copal:'notes'},'',appletPath('editor'));
    const shared={adapter,isCurrent:current,format,publicationID,role:data.role};
    const opened=getNotesFeature().openSharedText(handle,{name,text:data.text},shared), id=opened.id;
    if (opened.shared!==shared) return id;
    const openedContext=getEditor();
    openSharedTextStream({publicationID,isCurrent:()=>current() && Boolean(openedContext?.window?.body?.isConnected),readCurrent:()=>client.read(),onSnapshot:fresh=>{
      if (fresh.resource_id!==data.resource_id || fresh.role!==data.role || !current()) return;
      getNotesFeature().acceptSharedSnapshot(id,shared,fresh);
    }});
    return id;
  }

  /** Read a named shared image through its existing publication authority. */
  async function openSharedImage({publicationID, name='Shared image', isCurrent=()=>true}={}) {
    const scope=saveScope(), ticket=startNavigation();
    const current=()=>sameSaveScope(scope,saveScope()) && isCurrent();
    if(!scope.accountId || !current()) throw Error('Shared image unavailable.');
    const response=await fetch('/api/files-v1/shared-image/read',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:1,publication_id:publicationID})});
    if(!response.ok || !current() || ticket!==navigationTicketForEditor()) throw Error('Shared image unavailable.');
    const data=await response.json();
    if(!current() || ticket!==navigationTicketForEditor()) return null;
    const opening=open('notes',false), navigationTicket=navigationTicketForEditor(); await opening;
    if(!current() || !editorHandoffCurrent(navigationTicket)) return null;
    const owner=getEditor();
    const {openSharedImageFeedback}=await import('../editor/sharedImageFeedback.js');
    return openSharedImageFeedback({data,name,publicationID,isCurrent:()=>current() && Boolean(owner?.window?.body?.isConnected)});
  }

  async function openResource(resourceRef, options = {}) {
    const guarded = typeof options.isCurrent === 'function' || typeof options.handoffCurrent === 'function';
    const isCurrent = options.isCurrent || (() => true), handoffCurrent = options.handoffCurrent || (() => true);
    if (!isCurrent()) return null;
    const {sourceLine,sourceRange} = options;
    const groupId = options.groupId || (getActiveFilesBrowser() && getNotesFeature().filesTabGroup());
    const anchored = sourceLine !== undefined || sourceRange !== undefined;
    if (anchored && (options.expectedRevision?.kind !== 'hostFingerprint' || !guarded ||
        sourceLine !== undefined && (!Number.isSafeInteger(sourceLine) || sourceLine < 1) ||
        sourceRange !== undefined && (!sourceRange || !Number.isSafeInteger(sourceRange.startByte) ||
          !Number.isSafeInteger(sourceRange.endByte) || sourceRange.startByte < 0 || sourceRange.endByte <= sourceRange.startByte))) {
      throw new Error('A captured Host revision and valid source location are required.');
    }
    const requestTicket = startNavigation();
    const scope = saveScope();
    const response = await filesFacadeClient.openResource(resourceRef, { expectedRevision:options.expectedRevision || null, purpose:options.purpose || null });
    if (guarded && (!isCurrent() || requestTicket !== navigationTicketForEditor())) return null;
    if (!sameSaveScope(scope, saveScope())) throw new Error('The active account changed. Open the file again.');
    if (!response?.resource?.ref || !response?.payload) {
      throw new Error('This Files resource cannot be opened in Editor');
    }
    // Files returns an authorized, provider-neutral ResourceHandle. Validate it
    // before entering the shared workspace so a rotating ref can never become a
    // buffer identity and a filename suffix cannot choose presentation mode.
    const payload = response.payload;
    if (response.target?.app === 'editor' && response.resource.provider === 'host' && payload.kind === 'host-image' && !anchored) {
      return openRetainedHostImage(response.resource.ref, {
        expectedRevision:response.resource.revision,
        isCurrent:() => sameSaveScope(scope, saveScope()) && isCurrent() && handoffCurrent(),
        groupId,
      });
    }
    const resource = normalizeResourceHandle(payload.resource);
    if (options.expectedRevision?.kind === 'copalHead' && (resource.key.provider !== 'copal' ||
        resource.key.resourceId !== response.resource.id || resource.revision.kind !== 'copalHead' ||
        resource.revision.value !== options.expectedRevision.value)) {
      throw new Error('The captured Journal revision has changed.');
    }
    if (anchored && (resource.key.provider !== 'host' ||
        resource.revision.kind !== options.expectedRevision.kind || resource.revision.value !== options.expectedRevision.value)) {
      throw new Error('The captured match revision has changed.');
    }
    const snapshotText = String(payload.text ?? payload.content ?? '');
    let sourceSelection;
    if (sourceRange !== undefined) {
      // The editor consumes UTF-16 offsets after line ending normalization. Only
      // convert when the actual decoded file payload matches the captured bytes.
      const bytes = new TextEncoder().encode(snapshotText);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      if (!isCurrent() || !sameSaveScope(scope, saveScope()) || requestTicket !== navigationTicketForEditor()) return null;
      const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,'0')).join('');
      if (options.expectedRevision.value !== `sha256:${hash}:${bytes.length}` || sourceRange.endByte > bytes.length)
        throw new Error('The captured source bytes have changed.');
      const lengthAt = offset => new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,offset)).replace(/\r\n?|\n/g,'\n').length;
      sourceSelection = {from:lengthAt(sourceRange.startByte),to:lengthAt(sourceRange.endByte)};
      if (sourceSelection.from >= sourceSelection.to) throw new Error('The captured source selection cannot be shown.');
    }
    const snapshot = snapshotEnvelope({
      key:resource.key,
      expectedRevision:resource.revision,
      envelope:{ text:snapshotText, ...(resource.metadata ? { metadata:resource.metadata } : {}) },
    });
    // Enter the existing Editor surface without putting either a legacy document
    // id or the opaque ResourceRef into browser history.
    if (!isCurrent()) return null;
    const opening = open('notes', false);
    const navigationTicket = navigationTicketForEditor();
    await opening;
    if (!sameSaveScope(scope, saveScope()) || (guarded && (!editorHandoffCurrent(navigationTicket) || !handoffCurrent()))) return null;
    if (resource.key.provider === 'copal' && !getDocuments().some(doc =>
        sameResourceKey(doc.resource?.key, resource.key) && doc.resource.revision?.value === resource.revision.value)) {
      await loadDocuments(false);
      if (!sameSaveScope(scope, saveScope()) || (guarded && (!editorHandoffCurrent(navigationTicket) || !handoffCurrent()))) return null;
    }
    history.pushState({ copal:'notes' }, '', appletPath('editor'));
    // Install the Files mutation bridge before opening the shared buffer. The
    // notes feature returns its active resource immediately, so a listener
    // placed after that return would never preserve a dirty tab's renamed path.
    installFilesMutationBridge();
    if (getNotesFeature()?.openResource) {
      return getNotesFeature().openResource(resource, {
        ...payload, openedFilesResource:response.resource, ...(groupId ? {groupId} : {}),
        recordingJobHint: guarded && response.resource?.format?.formatId === 'video' && /^[a-f0-9]{32}$/.test(String(options.recordingJobHint || '')) ? options.recordingJobHint : null,
        recordingEvidence:guarded && response.resource?.format?.formatId === 'video' && options.recordingEvidence?.resourceRef === resourceRef &&
          options.recordingEvidence.revision?.kind === resource.revision.kind && options.recordingEvidence.revision?.value === resource.revision.value ? options.recordingEvidence : null,
        name:String(payload.name || response.resource.name || resource.locator.displayName || 'Untitled'),
        text:snapshot.envelope.text,
        ...(anchored ? {
          matchedSourceLine: sourceLine,
          matchedSourceRange: sourceSelection,
          matchedSourceCurrent: () => handoffCurrent() && navigationTicket === navigationTicketForEditor() && sameSaveScope(scope, saveScope()),
        } : {}),
        snapshot,
        resourceRef,
    });
  }
    if (anchored) throw new Error('The captured match requires the Editor source view.');
    const existing = getDocuments().find((doc) => sameResourceKey(doc.resource?.key, resource.key));
    if (existing) { getNotesFeature().open(existing.id); return existing.id; }
    const id = `resource:${resource.key.provider}:${resource.key.resourceId}`;
    const injected = {
      id, name:String(payload.name || response.resource.name || 'Untitled'), kind:String(payload.kind || 'text'), corpus:String(payload.corpus || 'host'),
      text:snapshot.envelope.text, properties:payload.properties && typeof payload.properties === 'object' ? payload.properties : {}, relations:[],
      tags:Array.isArray(payload.tags) ? payload.tags : [], readOnly:resource.capabilities.edit !== true, resourceRef, resource,
      resourceKey:resource.key, resourceSnapshot:snapshot, savePolicy:'explicit', sourceKind:resource.key.provider,
    };
    const index = getDocuments().findIndex((doc) => doc.id === id);
    if (index >= 0) getDocuments()[index] = injected; else getDocuments().push(injected);
    getNotesFeature().open(id); return id;
  }

  return { openBlankImage, openRetainedHostImage, openPendingAttachment, openFilesImageInBlank, openImageResource, openSharedText, openSharedImage, openResource };
}
