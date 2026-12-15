import { hasBrowserPreview } from '../editor/previewModel.js';
import { makeDefaultBase, parseDataviewQuery, serializeBase } from './bases.js';
import { databaseRelations } from './notesModel.js';
import { wireDialog } from './overlays.js';
import { filesFacadeClient } from '../filesFacadeClient.js';
import { sameSaveScope } from './documentSave.js';
import { codeReceiptKey } from './codeGraphModel.js';
import { extractReferenceSection } from './markdownResources.js';
import { officialArticleId } from './documentNavigation.js';
import { createMarkdownRenderer, registerAppDestination } from './markdownRenderer.js';
import { navigationIntentFromEvent } from './notesWorkspace.js';

export function createDocumentLinks({
  getDocuments, getApiBase, getSelectedId, getCodeSelection, getCodeReceipt, featureFor, h,
  getViewContext, activateView, setStatus, findByName, loadDocuments, open, openDocument,
  saveScope, showForm, renderView, ensureViewWindow, openResource, api,
}) {
  function convertPluginBlock(source, lang) {
    if (lang !== 'dataview') {
      // Non-dataview blocks: create as note (existing behavior)
      showForm('Convert plugin block', [
        ['name', 'Base name', `${lang}-converted.base`],
      ], async ({ name }) => {
        const properties = { source_block: lang, original_source: source };
        const relations = databaseRelations(source, getDocuments(), { name });
        await api('/documents', { method:'POST', body:JSON.stringify({ name, kind:'note', content:source, properties, relations }) });
        await loadDocuments(false);
        setStatus(`Created ${name} from ${lang} block`);
      });
      return;
    }
    // D2: Dataview → Base conversion with preview
    const parsed = parseDataviewQuery(source);
    const dialog = h('dialog', { class: 'copal-dialog' });
    const name = h('input', { value: 'Dataview.base', 'aria-label': 'Base name' });
    let previewBody;
    if (parsed) {
      const cols = parsed.fields.map((f) => h('th', { text: f.label }));
      const headerRow = h('tr', {}, ...cols);
      previewBody = h('div', {},
        h('p', { text: `Type: ${parsed.type}` }),
        h('p', { text: `Columns: ${parsed.fields.map((f) => f.label).join(', ')}` }),
        parsed.folder ? h('p', { text: `Source folder: ${parsed.folder}` }) : null,
        parsed.filter ? h('p', { text: `Filter: ${JSON.stringify(parsed.filter)}` }) : null,
        h('table', { class: 'copal-table', style: 'margin-top:8px' }, h('thead', {}, headerRow), h('tbody', {}, h('tr', {}, ...parsed.fields.map(() => h('td', { text: '—' }))))),
        h('p', { class: 'copal-base-diagnostic', text: 'Rows will be populated from live documents on creation.' }),
      );
    } else {
      previewBody = h('p', { class: 'copal-base-diagnostic', text: 'Could not parse this Dataview query. A default Base will be created.' });
    }
    dialog.append(h('h2', { text: 'Convert Dataview to Base' }), name, previewBody);
    dialog.append(h('div', { class: 'copal-dialog-actions' },
      h('button', { class: 'copal-btn', text: 'Cancel', onclick: () => dialog.close() }),
      h('button', { class: 'copal-btn primary', text: 'Create Base', onclick: async () => {
        const safeName = name.value.trim().endsWith('.base') ? name.value.trim() : `${name.value.trim()}.base`;
        if (!safeName || safeName === '.base') return;
        const def = makeDefaultBase(safeName.replace(/\.base$/i, ''));
        if (parsed && parsed.fields.length) {
          def.views[0].columns = parsed.fields.map((f) => ({ property: f.property, label: f.label }));
          if (parsed.filter) def.views[0].filters = parsed.filter;
        }
        try {
          await api('/documents', { method:'POST', body:JSON.stringify({ name: safeName, kind:'base', content: serializeBase(def) }) });
          await loadDocuments(false);
          dialog.close();
          setStatus(`Created Base ${safeName} from dataview block`);
        } catch (error) { setStatus(error.message, true); }
      } })));
    wireDialog(dialog); document.body.append(dialog); dialog.showModal(); name.focus(); name.select();
  }

  // Resolve Host media through owner-bound Files refs, never a guessed host URL.
  async function resolveHostCommentAsset(reference, origin, vaultAsset = null) {
    if (vaultAsset) {
      const key = vaultAsset.resource?.key;
      const scope = saveScope(), capturedHead = String(vaultAsset.head || '');
      const current = () => sameSaveScope(scope, saveScope()) && getDocuments().some(doc => doc.id === vaultAsset.id
        && doc.resource?.key?.resourceId === key?.resourceId && doc.resource?.key?.accountId === key?.accountId
        && doc.resource?.key?.workspaceId === key?.workspaceId && String(doc.head || '') === capturedHead);
      if (vaultAsset.kind !== 'asset' || key?.provider !== 'copal' || !vaultAsset.id || !key.accountId || !key.workspaceId || !key.resourceId || !current()) return null;
      const resolved = await filesFacadeClient.resolveResource({provider:'copal', resource_id:vaultAsset.id,
        account_id:key.accountId, workspace_id:key.workspaceId});
      if (!current() || resolved.id !== key.resourceId || !resolved.ref) return null;
      const checked = await filesFacadeClient.stat(resolved.ref);
      if (!current() || checked.id !== key.resourceId || !hasBrowserPreview(checked)) return null;
      return {target:{kind:'asset', name:checked.name, mimeType:checked.mime_type,
        resourceRef:checked.ref, resourceID:checked.id, revision:checked.revision, accountScope:scope.accountId,
        workspaceScope:scope.workspace, browserPreview:true, isCurrent:current}};
    }
    if (origin?.resource?.key?.provider !== 'host') return null;
    let path;
    try {path=decodeURIComponent(String(reference.target || '').split('#')[0]);} catch {return null;}
    if (!path || path.startsWith('/') || path.includes('\\') || /^[a-z][a-z\d+.-]*:/i.test(path) || !/\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico|mp3|wav|ogg|m4a|flac|aac|mp4|webm|mov|m4v|pdf|html?|xhtml|clankbook)$/i.test(path)) return null;
    const parts=path.split('/').filter(part=>part && part!=='.');
    if (!parts.length || parts.length>32) return null;
    const scope=saveScope(), originalParent=origin.hostParentResourceRef;
    const sourceRef=origin.resourceRef || origin.resource?.locator?.opaqueRef;
    let parentRef=originalParent;
    const current=()=>sameSaveScope(scope,saveScope()) && origin.hostParentResourceRef===originalParent;
    if (!parentRef && sourceRef) parentRef=(await filesFacadeClient.reveal(sourceRef))?.parent?.ref;
    if (!parentRef || !current()) return null;
    for (let index=0;index<parts.length;index++) {
      const name=parts[index];
      if (name==='..') {parentRef=(await filesFacadeClient.reveal(parentRef))?.parent?.ref;if(!parentRef||!current())return null;continue;}
      let cursor=null, match=null;
      // Exact names are selected only from currently authorized child pages.
      for(let pageIndex=0;pageIndex<20;pageIndex++) {
        const page=await filesFacadeClient.children(parentRef,{query:name,limit:200,cursor});
        if(!current())return null;
        const matches=(page.entries || []).filter(item=>item.name===name);
        if(matches.length>1 || (match && matches.length))return null;
        if(matches.length)match=matches[0];
        cursor=page.next_cursor || null;
        if(!cursor)break;
        if(pageIndex===19)throw new Error('Media folder lookup is incomplete; retry after narrowing the path.');
      }
      if(!match?.ref)return null;
      const has=cap=>Array.isArray(match.capabilities)?match.capabilities.includes(cap):match.capabilities?.[cap]===true;
      if(index<parts.length-1){if(!has('children'))return null;parentRef=match.ref;continue;}
      if(!has('preview'))return null;
      if (/\.clankbook$/i.test(name)) {
        if (!has('stat') || !has('open')) return null;
        const checked = await filesFacadeClient.stat(match.ref);
        const format=checked?.format, revision=checked?.revision, capturedResource=origin.resource, capturedHead=origin.head;
        if (!current() || checked?.provider!=='host' || checked.id!==match.id || !checked.ref || !revision
            || format?.variant!=='openclank-workbook-v1' || format?.resourceRef!==checked.ref
            || format?.providerRevision?.kind!==revision.kind || format?.providerRevision?.value!==revision.value
            || format?.policyGeneration!==checked.policy_generation || format?.operations?.workbookView?.available!==true
            || format?.operations?.workbookView?.requires!=='workbook-v1') return null;
        let fragment=''; try {fragment=decodeURIComponent(String(reference.target||'').split('#').slice(1).join('#'));} catch (_) {return null;}
        const sourceCurrent=()=>current() && origin.resource===capturedResource && origin.head===capturedHead;
        return {target:{kind:'asset',name:checked.name,workbookEmbed:true,resourceRef:checked.ref,resourceID:checked.id,
          revision,policyGeneration:checked.policy_generation,accountScope:scope.accountId,workspaceScope:scope.workspace,fragment,isCurrent:sourceCurrent,
          load:async (isCurrent,signal)=>{const {loadWorkbookSnapshot}=await import('./editor/workbookResourceLoader.js');
            return loadWorkbookSnapshot({client:filesFacadeClient,resourceRef:checked.ref,resourceId:checked.id,revision,
              policyGeneration:checked.policy_generation,accountId:scope.accountId,fragment,isCurrent,signal});},
          openEditor:(identity,isCurrent)=>openResource(identity.resourceRef,{expectedRevision:identity.revision,isCurrent:()=>sourceCurrent() && isCurrent()})}};
      }
      if (/\.(?:html?|xhtml)$/i.test(name)) {
        if (!has('stat')) return null;
        const checked = await filesFacadeClient.stat(match.ref);
        if (!current() || !hasBrowserPreview(checked) || !checked.id || checked.id !== match.id) return null;
        return {target:{kind:'asset',name:checked.name,mimeType:checked.mime_type,
          resourceRef:checked.ref || checked.resource_ref,resourceID:checked.id,revision:checked.revision,
          accountScope:scope.accountId,workspaceScope:scope.workspace,browserPreview:true,isCurrent:current}};
      }
      return {target:{kind:'asset',name:match.name,mimeType:match.mime_type,resourceRef:match.ref},url:filesFacadeClient.contentUrl(match.ref,{purpose:'preview'})};
    }
    return null;
  }

  function chooseRelocatedPassage(result, isCurrent) {
    if (result?.state === 'relocated' && result.candidates?.length === 1) return Promise.resolve(result.candidates[0]);
    if (result?.state !== 'ambiguous' || !Array.isArray(result.candidates)
        || result.candidates.length < 2 || result.candidates.length > 16 || !isCurrent()) return Promise.resolve(null);
    return new Promise(resolve => {
      const dialog = h('dialog', {class:'copal-dialog','aria-label':'Choose a moved citation'});
      const options = result.candidates.map(candidate => h('li',{},h('button',{type:'button',class:'copal-btn',
        text:`Open line ${candidate.line}`,onclick:() => {
          if (isCurrent()) selected = candidate;
          dialog.close();
        }})));
      let selected = null;
      dialog.append(h('h2',{text:'Choose a moved citation'}),
        h('p',{text:'More than one passage has the original citation text. Choose a line to inspect.'}),
        h('ul',{},...options),
        ...(result.omittedCandidates ? [h('p',{text:`${result.omittedCandidates} more matches omitted.`})] : []),
        h('button',{type:'button',class:'copal-btn',text:'Cancel',onclick:()=>dialog.close()}));
      dialog.addEventListener('close',()=>resolve(isCurrent() ? selected : null),{once:true});
      wireDialog(dialog); document.body.append(dialog); dialog.showModal();
    });
  }

  async function openCommittedCitation(citation, {isCurrent = () => true, intent = 'current'} = {}) {
    const scope = saveScope();
    const current = () => sameSaveScope(scope,saveScope());
    if (!isCurrent() || !scope.accountId || typeof citation?.documentId !== 'string' || typeof citation.revisionId !== 'string'
        || typeof citation.spelling !== 'string' || !Number.isSafeInteger(citation.line) || citation.line < 1
        || !Number.isSafeInteger(citation.startByte) || !Number.isSafeInteger(citation.endByte)
        || citation.startByte < 0 || citation.endByte <= citation.startByte) return null;
    const documentPath = `/documents/${encodeURIComponent(citation.documentId)}`;
    const doc = await api(documentPath, {}, scope.workspace).catch(() => null);
    const stillCurrent = () => isCurrent() && current();
    if (!stillCurrent() || doc?.id !== citation.documentId) return null;
    if (String(doc.head) !== citation.revisionId) {
      if (!/^[0-9a-f]{64}$/.test(citation.anchorProof || '')) return null;
      const result = await api(documentPath + '/citation-locate', {method:'POST',readOnly:true,
        body:JSON.stringify({spelling:citation.spelling,anchorProof:citation.anchorProof})},scope.workspace).catch(() => null);
      if (!stillCurrent()) return null;
      const selected = await chooseRelocatedPassage(result, stillCurrent);
      if (!selected || selected.documentId !== citation.documentId || selected.spelling !== citation.spelling
          || selected.anchorProof !== citation.anchorProof || selected.revisionId !== String(doc.head) || !stillCurrent()) {
        if (result?.state === 'unresolved' && stillCurrent()) setStatus('The citation could not be located in the current revision.',true);
        return null;
      }
      citation = selected;
    }
    const raw = new TextEncoder().encode(String(doc.text || ''));
    const decoded = new TextDecoder().decode(raw.slice(citation.startByte,citation.endByte));
    if (citation.endByte > raw.length || decoded !== citation.spelling) return null;
    let witnessedLine = 1;
    for (let offset = 0; offset < citation.startByte; offset++) if (raw[offset] === 10) witnessedLine++;
    if (witnessedLine !== citation.line) return null;
    if (!getDocuments().some(item => item.id === doc.id && String(item.head) === citation.revisionId)) {
      await loadDocuments(false);
      if (!isCurrent() || !current() || !getDocuments().some(item => item.id === doc.id && String(item.head) === citation.revisionId)) return null;
    }
    const view = doc.kind === 'wiki' ? 'wiki' : 'notes';
    const feature = featureFor(view);
    const exactText = () => {
      const snapshot = feature?.getDraftSnapshot?.(doc.id) || feature?.getAuthoritativeSnapshot?.(doc.id);
      return !snapshot || (snapshot.expectedRevision?.value === citation.revisionId && snapshot.envelope?.text === doc.text);
    };
    if (!exactText()) {
      setStatus('This passage is in a different revision than the open draft.',true);
      return null;
    }
    openDocument(doc.id, view, true, {intent});
    feature?.focusSourceLine(doc.id, citation.line, () => current() && exactText()
      && getDocuments().some(item => item.id === doc.id && String(item.head) === citation.revisionId));
    const cache = [...(getViewContext(view)?.noteLeafViews?.values() || [])].find(item => item.docId === doc.id && item.root?.isConnected && item.root.getClientRects().length);
    return resolvedElement(cache?.root, doc.id);
  }

  async function openCommittedCodeMention({document:doc, revisionId, spelling, startLine, endLine, isCurrent}) {
    const scope = saveScope(), selection = getCodeSelection();
    const current = () => sameSaveScope(scope,saveScope()) && getCodeSelection() === selection;
    try {
      if (!isCurrent() || !scope.accountId || selection?.owner !== scope.accountId || !selection.workspaceId) {
        if (isCurrent()) setStatus('Choose an authorized workspace in Code Graph first.',true);
        return;
      }
      const workspace = selection.workspaceId;
      let receipt = getCodeReceipt();
      if (!receipt || receipt.workspace_id !== workspace) {
        const response = await fetch(`${getApiBase()}/api/memory/code/graph`,{method:'POST',credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json'},body:JSON.stringify({workspace_id:workspace, query:{operation:'capabilities', fields:[], channels:[]}})});
        if (!response.ok) throw new Error('The Code Graph index is unavailable.');
        receipt = (await response.json())?.receipt;
      }
      if (!isCurrent() || !current() || !receipt || receipt.workspace_id !== workspace) return;
      const result = await api(`/documents/${encodeURIComponent(doc.id)}/code-mention`, {
        method:'POST',readOnly:true,
        body:JSON.stringify({codeWorkspaceId:workspace,codeReceipt:receipt,revisionId,spelling,startLine,endLine}),
      },scope.workspace);
      if (!isCurrent() || !current()) return;
      const destination = result?.destination;
      if (result?.state !== 'current' || result?.reference?.kind !== 'code' || codeReceiptKey(result.reference.receipt) !== codeReceiptKey(receipt)
          || destination?.provider !== 'host' || typeof destination.resource?.ref !== 'string') {
        setStatus(result?.state === 'ambiguous' ? 'This reference names more than one current code target.' : 'No single current code target was found.',true);
        return;
      }
      const expectedRevision = destination.expected_revision;
      const sourceLine = result.source?.span?.start_line;
      if (expectedRevision?.kind !== 'hostFingerprint' || !Number.isSafeInteger(sourceLine) || sourceLine < 1) return;
      await openResource(destination.resource.ref,{expectedRevision,sourceLine,isCurrent:()=>isCurrent()&&current(),handoffCurrent:current});
    } catch (error) {
      if (isCurrent() && current()) setStatus(error.message || 'This code reference is unavailable.',true);
    }
  }

  const markdownRenderer = createMarkdownRenderer({
    h,
    documents:() => getDocuments(),
    findByName,
    resolveAsset:resolveHostCommentAsset,
    assetUrl:target => target.resourceRef ? null : `${getApiBase()}/api/copal/assets/${encodeURIComponent(target.id)}?workspace=${encodeURIComponent(saveScope().workspace)}`,
    openTarget:(target, fragment, event, { navigation } = {}) => {
      if (navigation && !navigation.isCurrent()) return null;
      if (target?.kind === 'app-destination-error') {
        setStatus(target.name || 'Unknown app destination.', true);
        return;
      }
      const article = officialArticleId(target);
      const view = navigation?.presentation === 'notes' && article
        ? 'notes'
        : (target.kind === 'wiki' ? 'wiki' : 'notes');
      const intent = navigationIntentFromEvent(event);
      openDocument(target.id, view, true, { intent });
      if (fragment && ['notes', 'wiki'].includes(view)) {
        const section = extractReferenceSection(target.text, fragment);
        if (section.status === 'resolved') featureFor(view)?.focusSourceLine(target.id, section.line);
        else setStatus(`${section.status === 'ambiguous' ? 'Ambiguous' : 'Missing'} section: ${fragment}`, true);
      }
      const cache = [...(getViewContext(view)?.noteLeafViews?.values() || [])].find(item => item.docId === target.id && item.root?.isConnected && item.root.getClientRects().length);
      return { documentId:cache?.docId, element:cache?.root };
    },
    onConvertPluginBlock:convertPluginBlock,
    openCodeMention:openCommittedCodeMention,
  });

  // Register the default app destinations. Screens open/focus and preserve
  // drafts; they never toggle a window closed or start an unrelated chat.
  const resolvedElement = (element, documentId = null) => ({ element, documentId, destinationExists:!!element });
  registerAppDestination('chat', () => {
    const input = document.getElementById('message');
    if (!input || !window.sessionModule?.getCurrentSessionId?.()) return null;
    input.focus({ preventScroll:true }); input.scrollIntoView?.({ block:'nearest' });
    return resolvedElement(input);
  });
  registerAppDestination('settings', async ({ panel }) => {
    if (typeof window.settingsModule?.open !== 'function') return null;
    await window.settingsModule.open(panel || 'appearance');
    return resolvedElement(document.getElementById('settings-modal'));
  });
  registerAppDestination('files', async () => {
    if (typeof window.filesModule?.open !== 'function') return null;
    const browser = await window.filesModule.open();
    return resolvedElement(browser?.root?.closest('[data-files-embedded]'));
  });
  const resolveLinkedAppDocument = async ({ panel, event, screen }) => {
    const doc = panel ? getDocuments().find(item => item.id === panel || item.name === panel)
      : getDocuments().find(item => item.id === getSelectedId() && (screen !== 'wiki' || item.kind === 'wiki')) || getDocuments().find(item => screen !== 'wiki' || item.kind === 'wiki');
    if (!doc || doc.kind === 'asset') return null;
    const view = screen === 'wiki' ? 'wiki' : 'notes';
    openDocument(doc.id, view, true, { intent:navigationIntentFromEvent(event) });
    const cache = [...(getViewContext(view)?.noteLeafViews?.values() || [])].find(item => item.docId === doc.id && item.root?.isConnected && item.root.getClientRects().length);
    return resolvedElement(cache?.root, cache?.docId);
  };
  registerAppDestination('editor', resolveLinkedAppDocument);
  registerAppDestination('wiki', resolveLinkedAppDocument);
  registerAppDestination('citation', async ({panel,event}) => {
    const fields = String(panel || '').split('/');
    if (fields.length !== 6 && fields.length !== 7) return null;
    const [documentId,revisionId,line,startByte,endByte,spelling,anchorProof] = fields.map(decodeURIComponent);
    return openCommittedCitation({documentId,revisionId,line:Number(line),startByte:Number(startByte),
      endByte:Number(endByte),spelling,anchorProof},{intent:navigationIntentFromEvent(event)});
  });
  for (const view of ['graph','mind','galaxy']) {
    registerAppDestination(view, async () => {
      await open(view);
      const context = getViewContext('graph');
      return context?.window.visible ? resolvedElement(context.window.body) : null;
    });
  }
  for (const [screen, view] of [['achievements','achievements'], ['treehouse','treehouse'], ['timeline','timeline'], ['tasks','todo']]) {
    registerAppDestination(screen, async () => {
      const context = ensureViewWindow(view); activateView(view); context.window.show(document.activeElement);
      await renderView(view); return resolvedElement(context.window.body);
    });
  }
  registerAppDestination('memory', () => {
    const opener = document.getElementById('tool-memory-btn') || document.getElementById('rail-memory');
    if (!opener) return null;
    const modal = document.getElementById('memory-modal');
    if (!modal || modal.classList.contains('hidden')) opener.click();
    return resolvedElement(modal);
  });

  return { markdownRenderer, openCommittedCitation, openCommittedCodeMention };
}
