import { orderJournalRows, insertJournalRow } from './journalTreeOrder.js';
import { createOrbImageDrop } from './orbImageDrop.js';
import { beginNoteCreation, confirmedNote } from '../humanActivity.js';
import { hostRasterMime, hostRasterTrail, hostRasterFingerprint, writeHostRaster } from '../editor/hostRasterOriginal.js';
import { CANVAS_MAX_IMPORT_BYTES, readBoundedImportBlob } from '../editor/clipboard-and-drop.js';
import { extractDocumentReferences, mountInlinePreviewHydration } from './markdownResources.js';
import { newSlideDeckSource, parseSlideDeck, serializeSlideDeck } from '../editor/slideModel.js';
import { newWorkbookSource, parseWorkbook, serializeWorkbook } from '../editor/workbookModel.js';
import { captureFeedbackScope } from '../editor/feedbackScope.js';
import { captureDeliverableAppearance } from '../theme.js';
import { showExplorerCustomization } from '../editor/explorerLayout.js';
import {mountImageRegion} from '../graphics/imageRegion.js';
import { dispatchFilesDestination, isChatResource, editorDestinationReason } from './resourceDestinations.js';
import { recordPresentation, acknowledgeVisible, achievementOwner } from '../achievementProducer.js';
import {
  NOTES_PANELS,
  activateWorkspaceLeaf,
  stageWorkspaceImageReopen, commitWorkspaceClose, clearExplorerBinding,
  findWorkspaceGroup,
  findWorkspaceLeaf,
  groupForLeaf,
  moveWorkspaceLeaf,
  navigationIntentFromEvent,
  normalizeNotesSettings,
  normalizeNotesWorkspace,
  noteViewType, editorTabView,
  openWorkspaceDocument,
  openWorkspaceImage,
  refreshWorkspaceImage,
  resizeWorkspaceSplit,
  serializeNotesWorkspace,
  setWorkspaceLeafMode,
  setWorkspacePanelPlacement,
  splitWorkspaceLeaf,
  workspaceGroups,
  workspaceLeaves,
  workspacePanelsForSide,
} from './notesWorkspace.js';
import { showResourceInFiles } from '../showInFiles.js';
import { CODE_GRAPH_LABEL, graphResource, graphDisabledReason, executeCodeGraphNavigation } from './resourceGraphCommands.js';
import {
  coercePropertyValue,
  databaseRelations,
  fuzzyScore,
  linkedMentions,
  moveHeadingSection,
  moveHeadingSectionTo,
  moveFrontmatterProperty,
  outlineEntries,
  parseCanvasDocument,
  parseFrontmatter,
  propertyType,
  renameFrontmatterProperty,
  removeFrontmatterProperty,
  resolveDocumentLink,
  setFrontmatterProperty,
  unlinkedMentions,
  wordCount,
} from './notesModel.js';
import { wireDialog, wirePopover as wireBasePopover } from './overlays.js';
import { classifyWikiPages, planWikiAppend } from './wikiGenerate.js';
import { LANGUAGE_REGISTRY } from '../editor/languageRegistry.js';
import { copalStorageKey } from './storage.js';
import { registerMenuDismiss } from '../escMenuStack.js';
import { parseTable, createTableWidget, applyTableEdit } from './tableModel.js';
import { createBufferRegistry } from './documentBuffers.js';
import { changedTextRange, createHostFileWatch, replaceEditorTextPreservingView } from '../editor/hostFileUpdates.js';
import { createSheetController } from './sheetController.js';
import { mountSheet } from './sheetView.js';
import { cloneEnvelope, normalizeResourceHandle, sameResourceKey, snapshotEnvelope } from './resourceModel.js';
import { createSaveActionId, sameSaveScope } from './documentSave.js';
import { capturePanelPositions, restorePanelPositions } from './panelPosition.js';
import { createCodeMirrorContextAdapter, registerAdapter } from '../custom-context-menu.js';
import { languageForPath, languageDialectForPath } from '../editor/entryModel.js';
// Keep model/save imports usable in Node renderers.  The prompt primitive
// touches the DOM only when invoked, while ui.js initializes the full shell.
import { styledPrompt, styledConfirm } from '../dialogPrimitives.js';
import { filesFacadeClient } from '../filesFacadeClient.js';
import { fileResourceCanCopyPath, fileResourceCanOpenCodeGraph, fileResourceCanReveal, fileResourceCopyPath } from '../filesResourceActions.js';
import { metadataFormatForName, metadataFormatId, normalizeRecordingCoverage } from '../editor/previewModel.js';
import { attachDerivedImage } from '../fileHandler.js';
import { createResourcePicker, normalizeAuthorizedResource } from './resourcePicker.js';
import { filesBrowserResource, installEditorFilesStyles, mountEditorFilesBrowser, resolveEditorHostFolder, runFilesNavigation } from './editorFilesBrowser.js';
import { createImagePersistence } from '../editor/imagePersistence.js';
import { createJournalDocuments } from './journalDocuments.js';
import { createNotesMedia, disposeMediaLeaf } from './notesMedia.js';
import { createNotesDocumentBuffers } from './notesDocumentBuffers.js';
import { createNotesCloseTransactions } from './notesCloseTransactions.js';
import { canonicalEditorResourceKey, createNotesResourceNavigation } from './notesResourceNavigation.js';
import { createNotesSaveTransactions } from './notesSaveTransactions.js';
import { createNotesTabSelection } from './notesTabSelection.js';
import { fileIcon, uiIcon } from '../langIcons.js';
import {
  expandTemplate as expandTemplateModel,
  formatTemplateDate as formatTemplateDateModel,
  normalizeTemplateFolderSelection,
  createInsertionDescriptors,
} from './templateModel.js';
import { FILES_TRANSFER_MIME, parseInternalDragPayload, validateDropTarget, resourceKey, scopeKey } from '../filesSelectionModel.js';
import { createWindowNavigation } from './navigation.js';
import { createDisposer } from './disposer.js';
import { isOfficialDocument } from './graphModel.js';
import { openResourceHistory } from '../historyView.js';
import { visibleWindowBounds } from '../windowResize.js';
import { createImageSessionRegistry, saveDistinctImageSessions, admitRecoveredBlank, hasBlankIdentity } from '../editor/imageSession.js';

// Existing dismissal/keyboard ownership stays in overlays; only presentation
// is clamped to the owning applet when its local action menu opens.
function wirePopover(details) {
  wireBasePopover(details);
  // The image canvas lives above the workspace stacking context. Lift the
  // tab menus over it without reparenting their buttons or the live iframe.
  const popup = details.querySelector('.copal-popover-menu');
  if (popup?.showPopover && details.matches('.orb-image-menu, .copal-group-menu')) {
    popup.popover = 'manual';
    details.addEventListener('toggle', () => {
      if (!details.isConnected) return;
      if (details.open) popup.showPopover();
      else popup.hidePopover();
    });
  }
  details.addEventListener('toggle', () => {
    if (!details.open || !details.isConnected) return;
    const menu = details.querySelector('.copal-popover-menu');
    if (!menu) return;
    const bounds = visibleWindowBounds(details);
    const anchor = details.querySelector('summary').getBoundingClientRect();
    const left = bounds.left + 8, top = bounds.top + 8;
    const right = Math.max(left, bounds.right - 8), bottom = Math.max(top, bounds.bottom - 8);
    menu.style.position = 'fixed'; menu.style.right = 'auto';
    menu.style.maxWidth = `${Math.max(1, Math.min(280, right - left))}px`;
    menu.style.maxHeight = `${Math.max(1, bottom - top)}px`;
    menu.style.left = `${Math.max(left, Math.min(anchor.right - menu.offsetWidth, right - menu.offsetWidth))}px`;
    menu.style.top = `${Math.max(top, Math.min(anchor.bottom + 3, bottom - menu.offsetHeight))}px`;
  });
  return details;
}
const SELECTABLE_LANGUAGES = LANGUAGE_REGISTRY.filter(entry => entry.selectable).sort((a, b) => (a.modeName || a.displayName).localeCompare(b.modeName || b.displayName));

const OPERATIONAL_KINDS = new Set(['planning', 'calendar-projection', 'treehouse-state', 'copal-operation', 'copal-tracks', 'copal-event', 'copal-migration']);
const PROPERTY_TYPES = ['text', 'list', 'number', 'checkbox', 'date', 'datetime', 'tags', 'object'];

function boundedEditorSelection(selection, length) {
  if (!selection || typeof selection !== 'object') return selection;
  const max = Math.max(0, Number(length) || 0);
  const sourceRanges = Array.isArray(selection.ranges) && selection.ranges.length
    ? selection.ranges
    : [{ anchor:selection.anchor, head:selection.head }];
  const ranges = sourceRanges.map((range) => {
    const anchor = Math.max(0, Math.min(max, Number(range.anchor) || 0));
    const head = Math.max(0, Math.min(max, Number(range.head) || 0));
    return { ...range, anchor, head };
  });
  const mainIndex = Math.max(0, Math.min(ranges.length - 1, Number(selection.mainIndex) || 0));
  return { ...selection, ranges, mainIndex, anchor:ranges[mainIndex].anchor, head:ranges[mainIndex].head };
}
const TIMELINE_DOCUMENT = Object.freeze({
  id:'copal:timeline', name:'Timeline', kind:'timeline', virtual:true, text:'', properties:{}, tags:[], links:[],
});
const NOTES_NARROW_QUERY = '(max-width: 760px)';
const NOTES_COMPACT_QUERY = '(max-width: 1100px)';

const TEMPLATE_TOKENS = Object.freeze({
  title: ({ title }) => String(title ?? ''),
  date: ({ date }) => String(date ?? ''),
  time: ({ time }) => String(time ?? ''),
  datetime: ({ datetime }) => String(datetime ?? ''),
});

const EDITOR_IDLE_MS = 1200;
const JOURNAL_PUBLISH_IDLE_MS = 2000;

function isHostDocument(doc) {
  return doc?.sourceKind === 'host' || (doc?.resource?.key || doc?.resourceKey)?.provider === 'host';
}

function canManageCopalDocument(doc) {
  // Content write authority does not grant Copal's note rename/trash adapter
  // authority over a Host file. Host listing actions use the Files facade.
  return Boolean(doc && !doc.readOnly && !doc.virtual && !isHostDocument(doc));
}

/** Serialize only the strict S01 insertion descriptor into safe Markdown. */
export function serializeAttachmentInsertion(insertion, { mode = 'link' } = {}) {
  if (!insertion || typeof insertion !== 'object' || Array.isArray(insertion)
    || Object.keys(insertion).some(key => !['format', 'link_target', 'label', 'media_kind'].includes(key))
    || insertion.format !== 'markdown') throw new Error('Attachment insertion format is unsupported.');
  const target = String(insertion.link_target || '').trim();
  const label = String(insertion.label || '').trim();
  const mediaKind = String(insertion.media_kind || '').trim();
  if (!target || !label || !mediaKind || target.length > 2048 || label.length > 512 || /[\u0000-\u001f\u007f]/u.test(target)) throw new Error('Attachment insertion descriptor is invalid.');
  if (/^(?:javascript|data|vbscript):/iu.test(target) || /[<>]/u.test(target)) throw new Error('Attachment link target is unsafe.');
  if (!['link', 'embed'].includes(mode)) throw new Error('Attachment action is unsupported.');
  const safeLabel = label.replace(/[\\[\]]/gu, '\\$&').replace(/[\r\n]/gu, ' ');
  const safeTarget = target.replace(/[\\()\r\n]/gu, '\\$&');
  const embed = mode === 'embed' && /^(?:image|video|audio)(?:\/|$)/iu.test(mediaKind);
  return `${embed ? '!' : ''}[${safeLabel}](<${safeTarget}>)`;
}

function attachmentPreparationMayHaveCommitted(error) {
  if (!error || error.name === 'AbortError') return false;
  const code = String(error.code || '').toLowerCase();
  if (code === 'operation_pending') return true;
  const message = String(error.message || '').toLowerCase();
  const status = Number(error.status || 0);
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return false;
  if (new Set(['resource_unavailable', 'resource_ref_stale', 'policy_generation_changed', 'permission_denied', 'access_denied', 'denied', 'conflict', 'invalid_resource_request', 'unsupported_provider_kind', 'upload_too_large']).has(code)) return false;
  if (/invalid|stale|denied|forbidden|unauthori[sz]ed|policy|revision|conflict|unsupported|too.large/.test(message)) return false;
  return true;
}

/**
 * Unwrap and bind the typed S01 preparation status returned after a lost POST.
 * S01 binds source/item/mode inside the operation; when a future descriptor
 * projects those fields, compare them here as well rather than accepting a
 * descriptor for a different source or target.
 */
export function validateAttachmentPreparationRecovery(result, {
  operationId, generation, sourceKey = '', sourceRef = '', sourceItemId = '', sourceRevision = null,
  targetKey = '', targetRef = '', targetRevision = null, mode = 'link',
  rootRef = '', rootRevision = null,
  accountId = '', workspace = '', policyGeneration = null,
} = {}) {
  const operation = String(operationId || '');
  if (!result || typeof result !== 'object' || Array.isArray(result)
    || result.operation_id !== operation || result.generation !== Number(generation)
    || result.state !== 'complete' || !result.preparation || typeof result.preparation !== 'object') {
    throw new Error('Attachment preparation recovery is unavailable; retry the Files gesture.');
  }
  const preparation = result.preparation;
  if (preparation.operation_id !== operation || preparation.generation !== Number(generation)) throw new Error('Attachment preparation recovery belongs to another operation.');
  for (const [field, expected] of [['account_id', accountId], ['workspace_id', workspace], ['workspace', workspace], ['policy_generation', policyGeneration]]) {
    if (expected == null || expected === '') continue;
    if (preparation[field] != null && String(preparation[field]) !== String(expected)) throw new Error(`Attachment ${field.replace('_', ' ')} changed; retry the drop.`);
    if (result[field] != null && String(result[field]) !== String(expected)) throw new Error(`Attachment ${field.replace('_', ' ')} changed; retry the drop.`);
  }
  if (!['link', 'embed'].includes(String(mode || '').toLowerCase())) throw new Error('Attachment mode is invalid.');
  if (preparation.mode != null && String(preparation.mode).toLowerCase() !== String(mode).toLowerCase()) throw new Error('Attachment preparation mode changed; retry the drop.');
  if (JSON.stringify(preparation.source_revision) !== JSON.stringify(sourceRevision)) throw new Error('Attachment source revision changed; retry the drop.');
  const sourceIdentity = preparation.source_identity || preparation.sourceIdentity || preparation.source || null;
  const sourceRefValue = sourceIdentity?.resource_ref ?? sourceIdentity?.resourceRef ?? preparation.source_resource_ref ?? preparation.sourceRef;
  const sourceKeyValue = sourceIdentity?.resource_key ?? sourceIdentity?.resourceKey ?? preparation.source_resource_key ?? preparation.sourceKey;
  const sourceItemValue = sourceIdentity?.item_id ?? sourceIdentity?.itemId ?? preparation.item_id ?? preparation.itemId;
  if (sourceRefValue != null && String(sourceRefValue) !== String(sourceRef)) throw new Error('Attachment source changed; retry the drop.');
  if (sourceKeyValue != null && canonicalEditorResourceKey(sourceKeyValue) !== String(sourceKey)) throw new Error('Attachment source identity changed; retry the drop.');
  if (sourceItemValue != null && String(sourceItemValue) !== String(sourceItemId)) throw new Error('Attachment source item changed; retry the drop.');
  const identity = preparation.target_identity;
  const recoveredRef = String(identity?.resource_ref || identity?.resourceRef || '').trim();
  if (!['copal_document', 'host_document'].includes(String(identity?.kind || '')) || (targetRef && recoveredRef !== String(targetRef))) throw new Error('Attachment target changed; retry the drop.');
  if (rootRef && (identity?.root_ref !== rootRef || identity?.root_revision?.kind !== rootRevision?.kind || identity?.root_revision?.value !== rootRevision?.value)) throw new Error('Attachment root changed; retry the drop.');
  const recoveredKey = identity?.resource_key || identity?.resourceKey;
  if (recoveredKey != null && canonicalEditorResourceKey(recoveredKey) !== String(targetKey)) throw new Error('Attachment target identity changed; retry the drop.');
  if (JSON.stringify(preparation.target_revision) !== JSON.stringify(targetRevision)) throw new Error('Attachment target revision changed; retry the drop.');
  // Validate the descriptor during recovery, before any target-buffer check or
  // transaction can consume it. This keeps malformed/legacy receipts inert.
  serializeAttachmentInsertion(preparation.insertion, { mode });
  return preparation;
}

function templateDateParts(timestamp, timeZone) {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp || Date.now());
  if (Number.isNaN(date.getTime())) throw new TypeError('Template timestamp is invalid');
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone:timeZone || undefined, year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false,
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, value]));
  const dateValue = `${parts.year}-${parts.month}-${parts.day}`;
  const hour = parts.hour === '24' ? '00' : parts.hour;
  const timeValue = `${hour}:${parts.minute}:${parts.second}`;
  return { date:dateValue, time:timeValue, datetime:`${dateValue}T${timeValue}`, timestamp:date.toISOString() };
}

/** Format Obsidian-style date/time tokens without evaluating template code. */
export function formatTemplateDate(format = 'YYYY-MM-DD', timestamp = new Date(), timeZone = undefined) {
  // Compatibility export for older Notes callers. Keep one date/token engine
  // for Insert, New from Template, and Daily Note; the historical body below
  // remains as inert source context until the compatibility surface is retired.
  return formatTemplateDateModel(format, timestamp, timeZone);
  const values = templateDateParts(timestamp, timeZone);
  const tokenValues = {
    YYYY:values.date.slice(0, 4), YY:values.date.slice(2, 4), MM:values.date.slice(5, 7), DD:values.date.slice(8, 10),
    HH:values.time.slice(0, 2), mm:values.time.slice(3, 5), ss:values.time.slice(6, 8),
  };
  return String(format).replace(/YYYY|YY|MM|DD|HH|mm|ss/g, token => tokenValues[token]);
}

function validTemplateDateFormat(format) {
  return /^(?:(?:YYYY|YY|MM|DD|HH|mm|ss)|[-/.:_, T])+$/.test(String(format || ''));
}

/** Expand ordinary core variables and retain unsupported variables visibly. */
export function expandTemplate(source, { title = '', now = new Date(), timeZone = undefined } = {}) {
  // Compatibility export for older Notes callers. The canonical S04 model
  // owns token grammar, diagnostics, timezone handling, and safe inert syntax.
  return expandTemplateModel(source, { title, now, timeZone });
  const parts = templateDateParts(now, timeZone);
  const values = { ...parts, title:String(title ?? '') };
  const diagnostics = [];
  const text = String(source ?? '').replace(/\{\{\s*(title|date|time|datetime)(?::([^}]+))?\s*\}\}/gi, (whole, name, format) => {
    const key = String(name).toLowerCase();
    if (format) {
      const normalizedFormat = format.trim();
      if (!validTemplateDateFormat(normalizedFormat)) {
        diagnostics.push(`Unsupported template date format: {{${key}:${normalizedFormat}}}`);
        return whole;
      }
      return formatTemplateDate(normalizedFormat, now, timeZone);
    }
    return TEMPLATE_TOKENS[key]?.(values) ?? whole;
  }).replace(/\{\{\s*([^}]+?)\s*\}\}/g, (whole, name) => {
    diagnostics.push(`Unsupported template variable: {{${String(name).trim()}}}`);
    return whole;
  });
  if (/<%[\s\S]*?%>/.test(text)) diagnostics.push('Executable template expressions are unsupported and were left unchanged.');
  return { text, diagnostics, timestamp:parts.timestamp };
}

export function expandTemplateVariables(source, options = {}) {
  return expandTemplate(source, options).text;
}

/** Merge template metadata without silently replacing destination properties. */
export function mergeTemplateProperties(destination = {}, incoming = {}) {
  const properties = { ...(destination && typeof destination === 'object' ? destination : {}) };
  const collisions = [];
  for (const [key, value] of Object.entries(incoming && typeof incoming === 'object' ? incoming : {})) {
    if (key === 'type' || key === 'sourceDocumentId' || key === 'template') continue;
    if (Object.prototype.hasOwnProperty.call(properties, key) && JSON.stringify(properties[key]) !== JSON.stringify(value)) {
      collisions.push({ key, destination:properties[key], template:value });
      continue;
    }
    properties[key] = value;
  }
  return { properties, collisions };
}

/** Keep ordinary destination metadata while dropping template identity fields. */
export function copyTemplateProperties(incoming = {}) {
  return Object.fromEntries(Object.entries(incoming && typeof incoming === 'object' ? incoming : {})
    .filter(([key]) => !['type', 'sourceDocumentId', 'template'].includes(key)));
}

function templatePath(value) {
  return String(value || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function pathDirectory(value) {
  const normalized = templatePath(value);
  const index = normalized.lastIndexOf('/');
  return index < 0 ? '' : normalized.slice(0, index);
}

function normalizeRelativePath(base, value) {
  const parts = `${templatePath(base)}/${String(value || '')}`.split('/');
  const output = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') output.pop();
    else output.push(part);
  }
  return output.join('/');
}

function relativePath(fromDirectory, target) {
  const from = templatePath(fromDirectory).split('/').filter(Boolean);
  const to = templatePath(target).split('/').filter(Boolean);
  while (from.length && to.length && from[0] === to[0]) { from.shift(); to.shift(); }
  return [...from.map(() => '..'), ...to].join('/') || './';
}

/** Rebase relative Markdown links and wiki embeds between ordinary resources. */
export function rebaseTemplateLinks(source, templateName, destinationName) {
  const text = String(source ?? '');
  const sourceDirectory = pathDirectory(templateName);
  const destinationDirectory = pathDirectory(destinationName);
  const isPortable = (target) => target && !/^(?:[a-z][a-z0-9+.-]*:|\/|#|data:)/i.test(target);
  const rebase = (target) => {
    if (!isPortable(target)) return target;
    const match = String(target).match(/^([^?#]*)([?#].*)?$/);
    const pathPart = match?.[1] || target;
    const suffix = match?.[2] || '';
    if (!pathPart || pathPart.startsWith('<')) return target;
    return `${relativePath(destinationDirectory, normalizeRelativePath(sourceDirectory, pathPart))}${suffix}`;
  };
  return text
    .replace(/(!?\[[^\]]*\]\()([^\s)]+)([^)]*\))/g, (_whole, prefix, target, suffix) => `${prefix}${rebase(target)}${suffix}`)
    .replace(/(!?\[\[)([^\]|#]+)([^\]]*\]\])/g, (_whole, prefix, target, suffix) => `${prefix}${rebase(target)}${suffix}`);
}

export function createNotesFeature({
  h, api, state, createMarkdownEditor, createSourceEditor = createMarkdownEditor, renderMarkdown, renderPreview = null, renderComment = null, formatBaseCell,
  saveDocument, showDocumentConflict, renameNote, deleteDocument, showHistory, showTrash, showForm,
  importVault, loadDocuments, openDocument:openOtherView, mountEditorActivity = null, persistActiveContext, deleteDocuments,
  activateNotes, renderTimeline, openEventEditor, renderBaseEditor = null, baseAdapter = null, loadBaseAdapter = null, resourceBufferRegistry = null, saveResource = null, uploadAttachment = null, commitAttachment = null, abortAttachment = null,
  makeEditableWikiCopy = null, canCopyWikiArticle = null, getContext = null, getDocumentContexts = null, registerGlobalOpener = true,
  presentationId = 'notes', getSharedDocumentState = null, onSourceChanged = null, onSaveStateChanged = null, afterRender:onRendered = null, wikiCommands = null, closeWikiTab = null, toggleParentSidebar = null, manualFooter = null,
  loadJournalPage = null, loadJournalDocument = null, onJournalCreated = () => {}, loadDocumentIndex = () => loadDocuments(false),
  createWikiArticle = null, importWikiMemes = null, exportWikiMemes = null, onEditorTabActive = null, editorModePanel = null,
}) {
  let persistTimer = null;
  const hostTextParents = new WeakMap();
  // Memory-only quarantine holds refused scene disposal across scope changes.
  const retiredImages = new Map(); let retiredUnloadBound = false;
  const retiredImageUnload = event => { if (retiredImages.size) { event.preventDefault(); event.returnValue = ''; } };
  const registry = resourceBufferRegistry || createBufferRegistry();
  const editorConsumer = presentationId === 'notes';
  const documentContexts = () => getDocumentContexts?.() || state.windows?.values?.() || [context()];
  const ownsSessionDocuments = owner => Boolean((owner?.window?.physicalVisible ?? owner?.window?.visible) || owner?.window?.root?.classList.contains('modal-minimized'));
  const {
    buffers, bindSharedDocumentState, subscribeToDocumentBuffer, sourceEditBuffer, registerPendingSourceEdit,
    removePendingSourceEdit, flushPendingSourceEdits, pruneSessionHistory, persistRecovery, publishBufferDraft, undoDocument,
  } = createNotesDocumentBuffers({
    registry, state, context, currentScope, bufferScope, workspaceDocuments, documentContexts, ownsSessionDocuments,
    getSharedDocumentState, editorConsumer, idleDelay:EDITOR_IDLE_MS, isJournalPage, scheduleJournalSave, saveDocument, saveResource,
    saveHostBuffer, updateLeafStatus, setLeafSaveState, syncDocumentEditors,
  });

  const {
    savedHostRelativePath, withHostRelativePath, withHostChildRelativePath,
    isHostLocationsRoot, revalidateSavedResourceRoot, loadEditorResourceFolder,
  } = createNotesResourceNavigation({
    state, context, bufferScope, currentScope, pickerScope, closeFolderWorkspace, persist, render,
  });

  const {
    saveDraft, resolveDirtyDocuments, prepareDelete, flushAll, detachSaveStatus,
  } = createNotesSaveTransactions({
    api, state, context, bufferScope, currentScope, buffers, workspaceDocuments, saveDocument,
    documentContexts, ownsSessionDocuments, flushPendingSourceEdits, flushScheduledJournalSave, scheduleJournalSave,
    setLeafSaveState, syncDocumentEditors, transitionRevision, isHostDocument,
  });

  const {
    activeLeaf, activeGroup, activeDoc, inspectorDoc, setActive, syncSelectionToModel,
    filesTabGroup, syncFilesTabs, filesTabPanel, openFilesTab, openViewTab,
  } = createNotesTabSelection({
    h, state, context, currentScope, ensureWorkspace, workspaceDocuments, editorConsumer, activateNotes,
    persistActiveContext, persist, render, shellViewport, afterRender, requestCloseLeaves:(...args) => requestCloseLeaves(...args), trackDocumentNavigation,
    syncFocusedImage, syncImageExplorer, onEditorTabActive,
  });

  const {
    requestCloseLeaves, beforeWindowClose,
  } = createNotesCloseTransactions({
    h, state, presentationId, context, currentScope, commandButton, imageRecoveryInScope,
    resolveDirtyDocuments, cancelPendingPersist:() => clearTimeout(persistTimer), disposeLeaf, syncSelectionToModel, render,
  });

  const { renderMediaLeaf, renderDeliverableLeaf } = createNotesMedia({
    h, state, context, currentScope, bufferScope, activeLeaf, pickerScope, capturePickerOrigin, pickerOriginCurrent, registerReadingContextMenu,
    restoreEmptyCanvas, recoverBlankLeaf, imageRecoveryInScope, commandButton, openSavedImage:(options) => resourceOpener(options), showImageMountRecovery,
    closeImage:leaf=>requestCloseLeaves([leaf]),
    saveImageToChosenHost, chooseWritableHostFolder, sendImageRegionFeedback, disposeRawEditor, sourceEditBuffer, sourceValue, bindDeliverableContext,
    applyDocumentTransaction, updateSourceLeaf, updateLeafStatus, persist, render,
  });

  const journalDocuments = loadJournalPage && createJournalDocuments({
    loadPage:loadJournalPage, render,
    isCurrent:binder => context()?.noteWorkspace?.left.binderContext === binder
      && binder.accountId === state.accountId && binder.workspace === state.workspace,
  });

  function journalPage(workspace) {
    const binder = workspace?.left.binderContext;
    return journalDocuments && binder && journalDocuments.get(binder, {
      hidden:workspace.left.showDotFolders,
      sort:workspace.left.sort === 'modified' ? 'modified' : 'name',
    });
  }

  function invalidateJournalDocuments() {
    journalDocuments?.invalidate();
    if (context()?.noteWorkspace?.left.binderContext) render();
  }

  function needsFullIndex() {
    return Boolean(loadJournalPage && state.documentsLoaded === false);
  }

  function loadFullIndex() {
    const owner = context(), scope = currentScope(owner);
    if (!owner || !needsFullIndex()) return Promise.resolve(true);
    if (owner.noteFullIndex?.scope === scope) return owner.noteFullIndex.load;
    const record = {scope, load:null};
    record.load = loadDocumentIndex().then(() => {
      if (context() !== owner || currentScope(owner) !== scope) return false;
      if (needsFullIndex()) throw new Error('The document index is unavailable.');
      return true;
    }).finally(() => { if (owner.noteFullIndex === record) owner.noteFullIndex = null; });
    owner.noteFullIndex = record;
    return record.load;
  }

  function journalRow(id, workspace) {
    return state.docs.find(doc => doc.id === id) || journalPage(workspace)?.docs.find(doc => doc.id === id);
  }

  function isJournalPage(doc) {
    const catalog = state.journalCatalog, resource = doc?.resource, key = resource?.key;
    if (!catalog || catalog.accountId !== state.accountId || key?.provider !== 'copal' ||
        key.accountId !== state.accountId || key.workspaceId !== state.workspace ||
        resource.revision?.kind !== 'copalHead' || resource.capabilities?.edit !== true && resource.capabilities?.write !== true ||
        !['note', 'wiki', 'markdown'].includes(doc.kind) || doc.builtin || doc.readOnly || doc.rawPreserved ||
        doc.note_error || doc.hidden || isOfficialDocument(doc) || noteViewType(doc) === 'event') return false;
    const directory = String(doc.name || '').split(/[/\\]/).filter(Boolean).slice(0, -1);
    const corpus = doc.corpus || (doc.kind === 'wiki' ? 'wiki' : 'notes');
    return catalog.configuredIds.some(id => {
      const binder = catalog.descriptors[id], source = binder?.source;
      return binder?.enabled && binder.provider === 'copal' && source.workspaceId === key.workspaceId &&
        source.corpus === corpus && source.root.every((part, index) => part === directory[index]);
    });
  }

  function canAutosaveJournal(doc, buffer) {
    return isJournalPage(doc) && buffer?.journalRecovery && buffer.state().dirty && !buffer.pendingEdits.size &&
      (!buffer.uncertainSave || buffer.journalReplayOnRecovery) && !buffer.conflict &&
      (buffer.status !== 'error' || buffer.journalReplayOnRecovery);
  }

  function flushScheduledJournalSave(id) {
    const owner = context(), buffer = owner?.noteBuffers?.get(id);
    const doc = state.docs.find(item => item.id === id);
    if (state.saveTimers.has(id) && canAutosaveJournal(doc, buffer) && !editorCompositionActive(owner, id)) {
      return saveDraft(id);
    }
  }

  function scheduleJournalSave(doc, buffer) {
    const id = doc.id;
    clearTimeout(state.saveTimers.get(id));
    state.saveTimers.delete(id);
    if (!canAutosaveJournal(doc, buffer)) return;
    const owner = context(), scope = currentScope(owner);
    const timer = setTimeout(async () => {
      // A receipt can arrive after another edit, navigation or explicit Save.
      // Only the timer for the latest edit may publish the next snapshot.
      const previous = owner.noteSaveRuns.get(id);
      if (previous) await previous;
      if (state.saveTimers.get(id) !== timer) return;
      state.saveTimers.delete(id);
      const current = state.docs.find(item => item.id === id);
      if (context() !== owner || currentScope(owner) !== scope || owner.noteBuffers.get(id) !== buffer ||
          !canAutosaveJournal(current, buffer)) return;
      if (editorCompositionActive(owner, id)) { scheduleJournalSave(current, buffer); return; }
      void saveDraft(id);
    }, JOURNAL_PUBLISH_IDLE_MS);
    state.saveTimers.set(id, timer);
  }
  const previousResourceOpener = globalThis.__openClankOpenResourceHandle;
  const resourceOpener = async (input = {}) => {
    const resourceRef = String(input.resourceRef || input.resource_ref || input.ref || '').trim();
    if (!resourceRef) throw new TypeError('Files resource reference is required');
    const owner = input.origin?.current || context();
    const scope = currentScope(owner);
    const groupId = input.origin?.groupId || input.imageGroupId || filesTabGroup(owner);
    if (input.signal?.aborted || input.isCurrent && !input.isCurrent() || input.origin && !pickerOriginCurrent(input.origin)) throw new Error('The original Editor pane is unavailable. Open the file again.');
    const generation = state.filesGeneration;
    const activation = owner ? (owner.noteActivationSequence = Number(owner.noteActivationSequence || 0) + 1) : 0;
    const purpose = (metadataFormatId(input.inspectionHint?.formatId) || metadataFormatForName(input.name)) ? 'inspect' : null;
    const response = await filesFacadeClient.openResource(resourceRef, { signal:input.signal || null, purpose, expectedRevision:input.expectedRevision || null });
    if (owner !== context() || generation !== state.filesGeneration || scope !== currentScope()
      || input.signal?.aborted || input.isCurrent && !input.isCurrent() || input.origin && !pickerOriginCurrent(input.origin)) throw new Error('The active account or workspace changed. Open the file again.');
    if (input.expectedApp && response?.target?.app !== input.expectedApp) throw new Error('This Files resource is not an image.');
    input.validateResponse?.(response);
    const openedKey = response.payload?.resource?.key;
    if (openedKey?.provider === 'copal' && !state.docs.some(doc =>
        sameResourceKey(doc.resource?.key, openedKey) && doc.resource.revision?.value === response.payload.resource.revision?.value)) {
      await loadDocuments(false);
      if (owner !== context() || generation !== state.filesGeneration || scope !== currentScope() ||
          input.signal?.aborted || input.isCurrent && !input.isCurrent() || input.origin && !pickerOriginCurrent(input.origin)) throw new Error('The active account or workspace changed. Open the file again.');
    }
    if (response?.target?.app === 'editor' && response.resource?.provider === 'host' && response.payload?.kind === 'host-image') {
      const current = () => context() === owner && state.filesGeneration === generation
        && owner?.noteActivationSequence === activation && !input.signal?.aborted
        && (!input.isCurrent || input.isCurrent()) && (!input.origin || pickerOriginCurrent(input.origin));
      return openRetainedHostImage(response.resource.ref, response.resource.revision, current, groupId);
    }
    return dispatchFilesDestination(response, {
      resourceRef, surface:'editor', selectionOnly:input.selectionOnly === true,
      openImage:(opened, ref) => openImageResource(opened, ref, {activate:owner?.noteActivationSequence === activation, groupId, imageGroupId:input.imageGroupId, isCurrent:input.isCurrent}),
      openEditor:(resource, payload) => {
        const handle = normalizeResourceHandle(resource);
        return openResource(handle, {
          ...payload, openedFilesResource:response.resource, name:payload.name || input.name || handle.locator.displayName,
          text:payload.text ?? payload.content ?? '',
          parent_resource_ref:payload.parent_resource_ref || input.parentResourceRef || null,
          ...(input.intent ? { intent:input.intent } : {}),
          ...(groupId ? { groupId } : {}),
        }, { activate:owner?.noteActivationSequence === activation });
      },
    });
  };

  function context() {
    return typeof getContext === 'function' ? getContext() : state.windows.get('notes');
  }

  function shellViewport() {
    // Orb windows can be much narrower than the desktop. Keep the user's
    // saved pane sizes independent of this temporary layout.
    const width = context()?.window?.body?.clientWidth || window.innerWidth;
    return {
      narrow:width <= 760 || window.matchMedia(NOTES_NARROW_QUERY).matches,
      compact:width <= 1100 || window.matchMedia(NOTES_COMPACT_QUERY).matches,
    };
  }

  function syncImageExplorer(current, leaf) {
    const imageLeafId = leaf?.image ? leaf.id : null;
    if (imageLeafId === (current.noteImageExplorer?.leafId ?? null)) return;
    current.noteImageExplorer = imageLeafId ? { leafId:imageLeafId, left:false, right:false } : null;
    current.noteDrawer = null;
  }

  function dismissDrawer(current) {
    const side = current.noteDrawer;
    current.noteDrawer = null;
    render();
    const selector = side === 'left' ? '[data-orb-sidebar-toggle]'
      : '.active-group .copal-shell-toggle.right';
    current.window.root.querySelector(selector)?.focus({preventScroll:true});
  }

  function toggleSidebar(side, pane = null) {
    if (side === 'left' && toggleParentSidebar) return toggleParentSidebar();
    const current = context();
    const workspace = ensureWorkspace();
    if (!current || !workspace) return;
    const retarget = pane && workspace.activeLeafId !== pane.leafId;
    if (retarget) {
      if (!activateWorkspaceLeaf(workspace, pane.groupId, pane.leafId)) return;
      syncSelectionToModel(workspace);
      trackDocumentNavigation(current, workspace);
    }
    if (side === 'left' && !shellViewport().narrow && sidebarKind(activeLeaf(workspace)) === 'document' && manualWorkspace(workspace,current)) {
      current.noteManualExplorerOpen = current.noteManualExplorerOpen === false;
      render();
      return;
    }
    const viewport = shellViewport();
    const drawer = viewport.narrow || (side === 'right' && viewport.compact);
    syncImageExplorer(current, activeLeaf(workspace));
    if (drawer) current.noteDrawer = !retarget && current.noteDrawer === side ? null : side;
    else if (current.noteImageExplorer) {
      current.noteImageExplorer[side] = retarget || !current.noteImageExplorer[side];
    } else {
      workspace[side].open = retarget || !workspace[side].open;
      persist(true);
    }
    render();
  }

  function ensureShellControls() {
    const current = context();
    if (!current) return null;
    current.noteShellControls ||= { right:h('button', {
      id:'copal-notes-right-sidebar-toggle',
      type:'button',
      class:'copal-btn copal-shell-toggle right',
      'data-shell-side':'right',
      'aria-controls':`copal-${presentationId}-right-sidebar`,
      onclick:() => toggleSidebar('right'),
    }) };
    return current.noteShellControls;
  }

  function syncShellControl(button, expanded, slot) {
    const action = expanded ? 'Collapse' : 'Expand';
    button.textContent = slot === 'sidebar' ? 'Hide details' : 'Details';
    button.title = `${action} Editor details`;
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-expanded', String(expanded));
    button.dataset.shellSlot = slot;
  }

  function finishShellControlMove(controls, before, focusedSide) {
    requestAnimationFrame(() => {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      for (const [side, button] of Object.entries(controls)) {
        if (focusedSide === side) button.focus({ preventScroll:true });
        const previous = before[side];
        if (!previous || reduced || !button.isConnected) continue;
        const next = button.getBoundingClientRect();
        const dx = previous.left - next.left; const dy = previous.top - next.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        button.style.pointerEvents = 'none';
        const animation = button.animate(
          [{ transform:`translate(${dx}px, ${dy}px)` }, { transform:'translate(0, 0)' }],
          { duration:180, easing:'cubic-bezier(.2,.8,.2,1)' },
        );
        animation.finished.catch(() => {}).finally(() => { button.style.pointerEvents = ''; });
      }
    });
  }

  function documents() {
    return state.docs.filter((doc) => !OPERATIONAL_KINDS.has(doc.kind) && !isChatResource(doc));
  }

  // Documents visible in the explorer: excludes operational kinds and,
  // when dot-folders are hidden, documents whose path starts with a dot-folder.
  function explorerDocs() {
    const workspace = ensureWorkspace();
    const docs = documents();
    return docs.filter((doc) => {
      const sharedTutorial = doc.owner === 'shared' && String(doc.name || '').startsWith('OpenClank/');
      if (workspace?.settings?.showTutorialFolder === false && (isOfficialDocument(doc) || sharedTutorial)) return false;
      if (workspace?.left?.showDotFolders) return true;
      // Hide by path (.events/, .copal/, etc.)
      const parts = (doc.name || '').split('/');
      if (parts.some((part) => part.startsWith('.'))) return false;
      // Hide by kind (copal-event is always in .events)
      if (doc.kind === 'copal-event') return false;
      return true;
    });
  }

  // Check if a document lives in a dot-folder (hidden by the explorer toggle).
  function isHiddenDoc(doc) {
    const parts = (doc.name || '').split('/');
    return parts.some((part) => part.startsWith('.'));
  }

  function retainedImageDocuments() {
    const current = context();
    const scope = currentScope(current);
    if (!scope || !current?.noteImages?.size) return [];
    return state.docs.filter(doc => doc.kind === 'image-session' && current.noteImages.get(doc.id)?.scope === scope);
  }

  function workspaceDocuments() {
    const docs = [...documents(), TIMELINE_DOCUMENT], ids = new Set(docs.map(doc => doc.id));
    const workspace = context()?.noteWorkspace;
    for (const [id,recovery] of Object.entries(workspace?.closedImageRecovery || {})) {
      if (ids.has(id) || (!recovery?.unavailable && !imageRecoveryInScope(recovery))) continue;
      docs.push({id,kind:'image-session',name:recovery?.unavailable ? 'Image recovery unavailable' : recovery.sourceKey ? 'Image · reopen from Files' : recovery.draftId ? 'Image draft' : 'Image recovery',
        imageRecovery:recovery?.unavailable ? null : recovery});
      ids.add(id);
    }
    for (const leaf of workspace ? workspaceLeaves(workspace) : []) if (leaf.image?.recovery && !ids.has(leaf.docId)) { docs.push({id:leaf.docId,kind:'image-session',name:leaf.image.recovery.sourceKey ? 'Image · reopen from Files' : (context()?.noteImages?.get(leaf.docId)?.draftName || 'Image draft'),imageRecovery:leaf.image.recovery}); ids.add(leaf.docId); }
    return docs;
  }


  function focusOpenImage() {
    const workspace = ensureWorkspace();
    if (!workspace) return false;
    const active = activeLeaf(workspace);
    const group = groupForLeaf(workspace, workspace.activeLeafId);
    // Recovery placeholders and read-only image previews are not running image
    // editors. Keep those tabs, but let Images start a usable blank workspace.
    // A live session is registered before mounting, so repeated launch clicks
    // still focus the same editor while its assets are loading.
    const owner = context(), scope = currentScope(owner);
    const image = [active, ...(group?.tabs || []), ...workspaceLeaves(workspace)].find(leaf =>
      leaf?.view === 'image' && leaf.image?.viewId && owner.noteImages?.get(leaf.docId)?.scope === scope);
    if (!image) return false;
    setActive(groupForLeaf(workspace, image.id).id, image.id);
    return true;
  }

  function openBlankImage(options = {}) {
    const current=context(), scope=bufferScope(current), capturedScope=currentScope(current);
    if (!current || !scope || !capturedScope || document.body.dataset.accountId!==scope.accountId) throw new Error('Image Editor account authority is unavailable.');
    const size=options.presetSize || null;
    if (size && (!Number.isSafeInteger(size.w) || !Number.isSafeInteger(size.h) || size.w<1 || size.h<1 || size.w>16384 || size.h>16384 || size.w*size.h>67108864)) throw new Error('Invalid canvas size.');
    const workspace=ensureWorkspace(); current.noteImageRegistry ||= createImageSessionRegistry(); current.noteImages ||= new Map();
    const session=current.noteImageRegistry.open({scope:{accountId:scope.accountId,workspaceId:scope.workspace}}), id=`image-session:${session.sessionId}`;
    const name=String(options.name || 'Untitled image').slice(0,256);
    const image={session,scope:capturedScope,views:new Map(),initialLoad:null,blank:true,presetSize:size,restoreDraft:false,readyViews:new Map(),initialAttachment:options.initialAttachment || null,initialProvenance:options.initialProvenance || null,hostOriginal:options.hostOriginal || null};
    current.noteImages.set(id,image);
    state.docs.push({id,kind:'image-session',name,imageRecovery:session.serializeRecovery()});
    const leaf=openWorkspaceImage(workspace,session,{intent:'newTab',groupId:options.groupId}); current.selected=id; state.selected=id;
    let target=null;
    if (options.awaitView) { let resolve,reject; const ready=new Promise((ok,fail)=>{resolve=ok;reject=fail;}); image.readyViews.set(leaf.image.viewId,{resolve,reject}); target=Object.freeze({sessionId:session.sessionId,leafId:leaf.id,viewId:leaf.image.viewId,ready}); }
    persist(true); render(); return target || leaf.id;
  }

  async function openFilesCanvasHandoff(handoff) {
    if (!handoff?.payload || typeof handoff.getContext!=='function') throw new Error('Files image handoff is unavailable.');
    const owner=context(), scope=currentScope(owner), target=openBlankImage({name:handoff.name || 'Canvas',awaitView:true});
    const runtime=await target.ready;
    const image=owner.noteImages?.get(`image-session:${target.sessionId}`), view=image?.views?.get(target.viewId), leaf=findWorkspaceLeaf(owner.noteWorkspace,target.leafId);
    const targetScope=image?.session.captureTarget().scope;
    if (currentScope(owner)!==scope || !image || image.session.sessionId!==target.sessionId || targetScope?.accountId!==handoff.context?.owner || (targetScope?.workspaceId || 'default')!==handoff.context?.workspace || view?.runtime!==runtime || leaf?.image?.viewId!==target.viewId || typeof runtime?.importFilesImage!=='function') throw new Error('The target image view is no longer available.');
    return runtime.importFilesImage(handoff.payload,handoff.context,handoff.getContext);
  }

  async function openRetainedHostImage(ref, expected, isCurrent, groupId = null) {
    const owner=context(), scope=bufferScope(owner), capturedScope=currentScope(owner);
    const current=()=>context() === owner && capturedScope === currentScope(owner) && isCurrent();
    const fingerprint=expected?.kind === 'hostFingerprint' && /^sha256:([a-f0-9]{64}):([1-9][0-9]*)$/.exec(expected.value || '');
    const size=Number(fingerprint?.[2]);
    if (!scope || !current() || !fingerprint || !Number.isSafeInteger(size) || size > CANVAS_MAX_IMPORT_BYTES) throw new Error('The saved image revision is unavailable.');
    const sameRevision=row=>row?.provider === 'host' && row.kind === 'file' && row.revision?.kind === expected.kind && row.revision?.value === expected.value;
    const first=await filesFacadeClient.stat(ref);
    const source=first?.resource || first;
    if (!current() || !sameRevision(source) || !/^resource-[a-f0-9]{64}$/.test(source.id || '') ||
        !source.capabilities?.includes('download') || !source.ref || !/^image[/](?:png|jpeg|gif|webp)$/i.test(source.mime_type || '')) {
      throw new Error('The exact saved image cannot be read.');
    }
    const response=await fetch(filesFacadeClient.contentUrl(source.ref,{purpose:'download',expectedRevision:expected}),
      {credentials:'same-origin',cache:'no-store'});
    const blob=await readBoundedImportBlob(response,size);
    if (!current() || blob.size !== size) throw new Error('The saved image changed.');
    const bytes=await blob.arrayBuffer();
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
    if (digest !== fingerprint[1] || !current()) throw new Error('The saved image bytes changed.');
    const checked=await filesFacadeClient.stat(source.ref), after=checked?.resource || checked;
    if (!current() || !sameRevision(after) || after.id !== source.id || !after.ref) throw new Error('The saved image changed.');
    const name=String(source.name || 'Saved image').slice(0,256);
    const provenance={v:1,kind:'host_file',id:source.id,locator:null,digest,owner:scope.accountId,workspace:scope.workspace,chatId:null};
    const trail=await hostRasterTrail(filesFacadeClient,after);
    if (!current()) throw new Error('The saved image view changed.');
    const hostOriginal={name,trail,resourceRef:after.ref,resourceId:after.id,revision:{...expected},
      mime:after.capabilities?.includes('write') ? hostRasterMime(bytes,source.mime_type.toLowerCase()) : null,stat:ref=>filesFacadeClient.stat(ref)};
    const target=openBlankImage({name,initialAttachment:new File([blob],name,{type:source.mime_type}),initialProvenance:provenance,hostOriginal,awaitView:true,groupId});
    const runtime=await target.ready;
    const image=owner.noteImages?.get(`image-session:${target.sessionId}`);
    if (capturedScope !== currentScope(owner) || image?.views?.get(target.viewId)?.runtime !== runtime) throw new Error('The saved image view was superseded.');
    return target.leafId;
  }

  async function openPendingAttachment(file,isCurrent,provenance) {
    if (!(file instanceof Blob) || typeof isCurrent!=='function' || !isCurrent()) throw new Error('The originating attachment changed.');
    const owner=context(), scope=currentScope(owner), target=openBlankImage({name:file.name || 'Attachment',initialAttachment:file,initialProvenance:provenance,awaitView:true});
    const runtime=await target.ready, image=owner.noteImages?.get(`image-session:${target.sessionId}`);
    if (context()!==owner || currentScope(owner)!==scope || image?.views?.get(target.viewId)?.runtime!==runtime) throw new Error('The attachment image view is unavailable.');
    return {session:image.session,runtime,viewId:target.viewId,installApply:fn=>{ if (typeof fn!=='function' || image.views?.get(target.viewId)?.runtime!==runtime) throw new Error('Attachment image view is unavailable.'); image.applyAttachment=fn; }};
  }

  async function openEditableImageCopy(payload,name,isCurrent) {
    if (!isCurrent()) throw new Error('The originating Editor changed.');
    const owner=context(), scope=currentScope(owner), target=openBlankImage({name,awaitView:true});
    const runtime=await target.ready;
    const current=() => { const image=owner.noteImages?.get(`image-session:${target.sessionId}`), leaf=findWorkspaceLeaf(owner.noteWorkspace,target.leafId); return context()===owner && currentScope(owner)===scope && image?.session.sessionId===target.sessionId && image?.views?.get(target.viewId)?.runtime===runtime && leaf?.image?.viewId===target.viewId; };
    if (!current() || typeof runtime?.importEditableCopy!=='function') throw new Error('The image copy target is unavailable.');
    await runtime.importEditableCopy(payload,current);
    owner.window?.setStatus('Download original layered project');
  }

  async function openImageDraftCopy(isCurrent) {
    const response=await fetch('/api/editor-drafts',{credentials:'same-origin'});
    if (!response.ok || !isCurrent()) throw new Error('Image drafts are unavailable or the Editor changed.');
    const listing=await response.json(); if (!isCurrent() || !Array.isArray(listing?.drafts)) throw new Error('Image draft list is unavailable.');
    const selected=await new Promise(resolve => {
      const dialog=h('dialog',{class:'copal-dialog'},h('h2',{text:'Open image draft'}),h('p',{text:'Download original layered project'}));
      let done=false; const finish=value=>{if(done)return;done=true;dialog.close();dialog.remove();resolve(value);};
      const search=h('input',{type:'search',placeholder:'Search image drafts', 'aria-label':'Search image drafts'}), list=h('select',{'aria-label':'Image drafts',size:Math.min(8,Math.max(2,listing.drafts.length))});
      const draw=()=>{const query=search.value.trim().toLocaleLowerCase(); list.replaceChildren(); for (const draft of listing.drafts) if (typeof draft.id==='string' && String(draft.name || 'Untitled').toLocaleLowerCase().includes(query)) list.append(h('option',{value:draft.id,text:String(draft.name || 'Untitled').slice(0,200)}));};
      search.addEventListener('input',draw); draw(); dialog.append(search,list,h('footer',{class:'copal-dialog-actions'},commandButton('Cancel',()=>finish(null)),commandButton('Open',()=>{if(list.value)finish(list.value);}))); wireDialog(dialog); document.body.append(dialog); dialog.addEventListener('cancel',event=>{event.preventDefault();finish(null);});dialog.showModal(); search.focus();
    });
    if (!selected) return; if (!isCurrent()) throw new Error('The originating Editor changed.');
    const result=await fetch(`/api/editor-drafts/${encodeURIComponent(selected)}`,{credentials:'same-origin'});
    if (!result.ok || !isCurrent()) throw new Error('Image draft is unavailable or the Editor changed.');
    const draft=await result.json(); if (!isCurrent() || draft?.id!==selected) throw new Error('Image draft identity changed.');
    if (draft.payload?._imageSessionRecovery) {
      const owner=context(), local=bufferScope(owner), scope=currentScope(owner), saved={...draft.payload._imageSessionRecovery,draftId:draft.id};
      if (!local || saved.scope?.accountId!==local.accountId || saved.scope?.workspaceId!==local.workspace || saved.sourceKey!=null || saved.sourceRevision!=null || saved.sourceDigest!=null || saved.opaqueRef!=null || saved.projectId!=null || saved.projectRevision!=null || document.body.dataset.accountId!==local.accountId) throw new Error('This source-bound draft requires its original authorized image recovery.');
      owner.noteImageRegistry ||= createImageSessionRegistry(); owner.noteImages ||= new Map();
      const matches=[]; for (const [oldScope,entries] of retiredImages) for (const [oldId,entry] of entries) if (entry.session.sessionId===saved.sessionId) matches.push({oldScope,oldId,entry});
      if (matches.length>1) throw new Error('Multiple retained images conflict; none was replaced.');
      const id=`image-session:${saved.sessionId}`, workspace=ensureWorkspace(); let entry;
      if (matches.length) {
        const match=matches[0], session=match.entry.session, controller=session.getPersistenceController(), registry=owner.noteImageRegistry, imageMap=owner.noteImages;
        if (JSON.stringify(session.captureTarget())!==JSON.stringify(saved) || !controller?.canReauthorize()) throw new Error('This retained image has an unresolved operation; recovery remains preserved.');
        if (!await styledConfirm('Recover retained edits for this image?',{title:'Recover retained image',confirmText:'Recover retained edits',cancelText:'Cancel'})) return;
        const current=()=>context()===owner && currentScope(owner)===scope && owner.noteWorkspace===workspace && owner.noteImageRegistry===registry && owner.noteImages===imageMap && retiredImages.get(match.oldScope)?.get(match.oldId)===match.entry;
        const authority={isActive:()=>context()===owner,validateScope:target=>currentScope(owner)===scope && target.scope.accountId===state.accountId && target.scope.workspaceId===String(state.workspace || '') && document.body.dataset.accountId===target.scope.accountId,validate:target=>authority.validateScope(target) && target.sourceKey===null};
        const adapter=createImagePersistence({session,authority,filesClient:filesFacadeClient});
        const verifyBlank=async candidate=>{const response=await fetch(`/api/editor-drafts/${encodeURIComponent(candidate.draftId)}`,{credentials:'same-origin'}); if (!response.ok || !current()) return false; const fresh=await response.json(); return current() && fresh?.id===candidate.draftId && JSON.stringify({...fresh.payload?._imageSessionRecovery,opaqueRef:null})===JSON.stringify({...candidate,draftId:null,opaqueRef:null});};
        const proof=await controller.proveReauthorization({candidate:saved,newAdapter:adapter,newAuthority:authority,isCurrent:current,verifyBlank});
        if (!current()) throw new Error('The Editor scope changed; retained edits remain preserved.');
        registry.transferFrom(match.entry.registry,session,()=>controller.commitReauthorization(proof));
        const entries=retiredImages.get(match.oldScope); entries.delete(match.oldId); if (!entries.size) retiredImages.delete(match.oldScope);
        if (!retiredImages.size && retiredUnloadBound) {window.removeEventListener('beforeunload',retiredImageUnload); retiredUnloadBound=false;}
        entry={session,scope,views:new Map(),initialLoad:null,blank:true,presetSize:{w:1,h:1},restoreDraft:false}; imageMap.set(id,entry);
      } else entry=admitRecoveredBlank(owner.noteImages,owner.noteImageRegistry,saved,scope);
      let doc=state.docs.find(item=>item.id===id); if (!doc) { doc={id,kind:'image-session',name:String(draft.name || 'Image draft').slice(0,256),imageRecovery:entry.session.serializeRecovery()}; state.docs.push(doc); }
      const existing=workspaceLeaves(workspace).find(leaf=>leaf.image?.sessionId===entry.session.sessionId);
      if (existing) { const group=groupForLeaf(workspace,existing.id); if (group) setActive(group.id,existing.id); }
      else openWorkspaceImage(workspace,entry.session,{intent:'newTab'});
      owner.selected=id; state.selected=id; persist(true); render(); return;
    }
    return openEditableImageCopy(draft,String(draft.name || 'Image draft')+' copy',isCurrent);
  }

  async function importImageProject(isCurrent) {
    const file=await new Promise(resolve=>{const input=document.createElement('input');input.type='file';input.accept='application/json,.json';input.addEventListener('change',()=>resolve(input.files?.[0] || null),{once:true});input.addEventListener('cancel',()=>resolve(null),{once:true});input.click();});
    if (!file) return; if (!isCurrent() || file.size>32*1024*1024) throw new Error('The Editor changed or the project exceeds the import limit.');
    const text=await file.text(); if (!isCurrent()) throw new Error('The originating Editor changed.');
    const project=JSON.parse(text); let payload;
    if (project?.kind==='imps-project') { const response=await fetch('/api/imps/projects/validate-bundle',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:text}); if (!response.ok || !isCurrent()) throw new Error('Image project validation failed or the Editor changed.'); const validated=await response.json(); if (!isCurrent()) throw new Error('The originating Editor changed.'); payload=validated.state; }
    else if (project?.type==='openclank-imps-editor-project') payload=project;
    else throw new Error('Not an image project.');
    return openEditableImageCopy(payload,`${String(file.name || 'Image project').slice(0,180)} copy`,isCurrent);
  }

  function imageRecoveryInScope(recovery, owner = context()) {
    const local=bufferScope(owner);
    return !!local && !!recovery?.scope && recovery.scope.accountId===local.accountId &&
      recovery.scope.workspaceId===local.workspace && document.body.dataset.accountId===local.accountId;
  }

  function restoreEmptyCanvas(owner, leaf) {
    const saved = leaf.image?.recovery, scope = currentScope(owner);
    if (!scope || !leaf.image?.viewId || !imageRecoveryInScope(saved, owner) ||
        !hasBlankIdentity(saved) || saved.sessionId !== leaf.image.sessionId ||
        leaf.docId !== 'image-session:' + saved.sessionId) return;
    for (const entries of retiredImages.values()) {
      if (entries.has(leaf.docId)) return;
    }
    owner.noteImageRegistry ||= createImageSessionRegistry();
    owner.noteImages ||= new Map();
    const session = owner.noteImageRegistry.restore(saved);
    const image = {session, scope, views:new Map(), readyViews:new Map(), blank:true,
      draftName:'Untitled image', presetSize:null, restoreDraft:false};
    owner.noteImages.set(leaf.docId, image);
    return image;
  }

  async function recoverBlankLeaf(owner,leaf,cache) {
    const saved=leaf.image?.recovery, savedIdentity=JSON.stringify(leaf.image?.recovery), scope=currentScope(owner), local=bufferScope(owner);
    if (!saved || saved.sourceKey != null || saved.sourceRevision != null || saved.sourceDigest != null || saved.opaqueRef != null || saved.projectId != null || saved.projectRevision != null || !saved.draftId || !local || saved.scope.accountId!==local.accountId || saved.scope.workspaceId!==local.workspace || document.body.dataset.accountId!==local.accountId) throw new Error('Blank image recovery is unavailable.');
    for (const entries of retiredImages.values()) for (const entry of entries.values()) if (entry.session.sessionId===saved.sessionId) throw new Error('Retained image requires explicit recovery in its original scope.');
    const response=await fetch(`/api/editor-drafts/${encodeURIComponent(saved.draftId)}`,{credentials:'same-origin'});
    if (!response.ok) throw new Error('Blank image draft is unavailable.');
    const draft=await response.json(), recorded=draft?.payload?._imageSessionRecovery;
    if (draft?.id!==saved.draftId || context()!==owner || currentScope(owner)!==scope || owner.noteLeafViews?.get(leaf.id)!==cache || findWorkspaceLeaf(owner.noteWorkspace,leaf.id)!==leaf || JSON.stringify(leaf.image?.recovery)!==savedIdentity || JSON.stringify({...recorded,opaqueRef:null})!==JSON.stringify({...saved,draftId:null,opaqueRef:null})) throw new Error('Blank image draft identity or scope changed.');
    owner.noteImageRegistry ||= createImageSessionRegistry(); owner.noteImages ||= new Map();
    const existing=owner.noteImages.get(leaf.docId);
    const entry=admitRecoveredBlank(owner.noteImages,owner.noteImageRegistry,saved,scope);
    entry.draftName=draft.name;
    if (existing) return;
    owner.noteShellCache=null; render();
  }

  async function openImageResource(opened, ref, options = {}) {
    const current = context(), scope = bufferScope(current), row = opened?.resource;
    const externalCurrent = typeof options.isCurrent === 'function' ? options.isCurrent : () => true;
    if (options.activate === false || !externalCurrent()) throw new Error('The originating Editor view changed; reopen the image.');
    if (!current || !scope || opened?.target?.app !== 'imps' || row?.provider !== 'files' || !row.id || row.ref !== ref || !row.capabilities?.includes('open') || !row.capabilities?.includes('preview') || row.revision?.kind !== 'imageSha256' || !/^(?:sha256:)?[a-f0-9]{64}$/.test(row.revision?.value || '')) throw new Error('This image lacks an authorized stable revision; reopen it from Files.');
    const imageScope = {accountId:scope.accountId,workspaceId:scope.workspace};
    const workspace = ensureWorkspace(), key = {...imageScope,provider:'files',resourceId:row.id};
    const savedLeaf = workspaceLeaves(workspace).find(leaf => leaf.image?.recovery?.sourceKey?.provider === 'files' && leaf.image.recovery.sourceKey.resourceId === row.id);
    current.noteImageRegistry ||= createImageSessionRegistry(); current.noteImages ||= new Map();
    const matches=[];
    for (const [oldScope,entries] of retiredImages) for (const [oldId,entry] of entries) {
      const target=entry.session.captureTarget();
      if (target.scope.accountId !== imageScope.accountId || target.scope.workspaceId !== imageScope.workspaceId) continue;
      if (sameResourceKey(target.sourceKey,key) || savedLeaf?.image?.sessionId === target.sessionId) matches.push({oldScope,oldId,entry,target});
    }
    if (matches.length > 1) throw new Error('Multiple retained image recoveries conflict; none was replaced.');
    let session;
    if (matches.length) {
      const match=matches[0], saved=match.target, capturedScope=currentScope(current), destinationRegistry=current.noteImageRegistry, imageMap=current.noteImages;
      if (!sameResourceKey(saved.sourceKey,key) || (savedLeaf && savedLeaf.image.sessionId !== saved.sessionId) || JSON.stringify(saved.sourceRevision)!==JSON.stringify(row.revision) || String(saved.sourceDigest || '').replace(/^sha256:/,'')!==String(row.revision.value).replace(/^sha256:/,'')) throw new Error('Retained image identity or revision conflicts; its edits remain preserved.');
      const controller=match.entry.session.getPersistenceController();
      if (!controller?.canReauthorize()) throw new Error('Retained image has an unresolved operation; recovery remains preserved in its original scope.');
      const answer=await styledConfirm('Recover the retained edits for this image?',{title:'Recover retained image',confirmText:'Recover retained edits',cancelText:'Cancel'});
      if (answer !== true) return null;
      const isCurrent=() => externalCurrent() && context()===current && currentScope(current)===capturedScope && current.noteWorkspace===workspace && current.noteImageRegistry===destinationRegistry && current.noteImages===imageMap && retiredImages.get(match.oldScope)?.get(match.oldId)===match.entry;
      if (!isCurrent()) throw new Error('The Editor scope changed; retained edits remain preserved.');
      const candidate={...saved,opaqueRef:ref};
      const authority={isActive:() => context()===current,validateScope:target => currentScope(current)===capturedScope && target.scope.accountId===state.accountId && target.scope.workspaceId===String(state.workspace || '') && document.body.dataset.accountId===target.scope.accountId,
        validate:target => authority.validateScope(target) && target.sourceKey?.provider==='files'};
      const freshAdapter=createImagePersistence({session:match.entry.session,authority,filesClient:filesFacadeClient});
      const proof=await controller.proveReauthorization({candidate,newAdapter:freshAdapter,newAuthority:authority,isCurrent});
      if (!isCurrent()) throw new Error('The Editor scope changed; retained edits remain preserved.');
      session=destinationRegistry.transferFrom(match.entry.registry,match.entry.session,() => controller.commitReauthorization(proof));
      const entries=retiredImages.get(match.oldScope); entries.delete(match.oldId); if (!entries.size) retiredImages.delete(match.oldScope);
      if (!retiredImages.size && retiredUnloadBound) {window.removeEventListener('beforeunload',retiredImageUnload); retiredUnloadBound=false;}
      if (savedLeaf) savedLeaf.image.recovery=session.serializeRecovery();
    } else if (savedLeaf && !current.noteImages.has(savedLeaf.docId)) {
      const saved = savedLeaf.image.recovery;
      if (!sameResourceKey(saved.sourceKey,key) || JSON.stringify(saved.sourceRevision) !== JSON.stringify(row.revision) || String(saved.sourceDigest || '').replace(/^sha256:/,'') !== String(row.revision.value).replace(/^sha256:/,'')) throw new Error('Saved image revision or scope changed; its recovery remains preserved.');
      session = current.noteImageRegistry.restore({...saved,opaqueRef:row.ref});
      savedLeaf.image.recovery = session.serializeRecovery();
    } else session = current.noteImageRegistry.open({scope:imageScope,sourceKey:key,sourceRevision:row.revision,sourceDigest:row.revision.value,opaqueRef:row.ref});
    const recovery = session.serializeRecovery(), id = `image-session:${session.sessionId}`;
    if (!current.noteImages.has(id)) current.noteImages.set(id, {session,scope:currentScope(current),views:new Map(),initialLoad:null});
    let doc = state.docs.find(item => item.id === id);
    if (!doc) { doc = {id,kind:'image-session',name:row.name || 'Image',imageRecovery:recovery}; state.docs.push(doc); }
    else doc.imageRecovery = recovery;
    const existing = (options.imageGroupId ? findWorkspaceGroup(workspace, options.imageGroupId)?.tabs || [] : workspaceLeaves(workspace)).find(item => item.image?.sessionId === session.sessionId);
    if (existing) { current.noteShellCache = null; const group = groupForLeaf(workspace, existing.id); if (options.activate !== false && group) setActive(group.id, existing.id); return existing.id; }
    const leaf = openWorkspaceImage(workspace,session,{intent:'newTab',...(options.groupId ? {groupId:options.groupId} : {})});
    if (options.activate !== false) { current.selected = id; state.selected = id; }
    persist(true); render(); return leaf.id;
  }

  function ensureWorkspace() {
    const current = context();
    if (!current) return null;
    bindSharedDocumentState(current);
    syncBufferScope(current);
    const docs = workspaceDocuments();
    const signature = docs.map((doc) => doc.id).sort().join(':');
    const currentLeaf = current.noteWorkspace ? findWorkspaceLeaf(current.noteWorkspace) : null;
    const requested = current.selected ?? null;
    if (
      current.noteWorkspace
      && !current.noteSaved
      && current.noteDocsSignature === signature
      && (!requested || currentLeaf?.docId === requested)
    ) return current.noteWorkspace;
    const source = current.noteWorkspace || current.noteSaved || {};
    if (source && Object.keys(source).length && (source.version !== 3 || !source.root)) {
      current.noteStorageNeedsMigration = true;
      console.info('Saved Notes layout preserved; convert its export with .clanker/tools/browser-storage.mjs (see browser-storage.md).');
    }
    current.noteWorkspace = normalizeNotesWorkspace(source, docs, requested);
    current.noteDocsSignature = signature;
    current.noteSaved = null;
    current.noteLeafViews ||= new Map();
    current.noteBufferCreationListeners ||= new Map();
    current.noteDrafts ||= new Map();
    current.noteBuffers ||= new Map();
    current.noteAcceptedEnvelopes ||= new Map();
    for (const doc of documents()) doc.savePolicy = 'explicit';
    for (const doc of documents()) if (!current.noteAcceptedEnvelopes.has(doc.id)) current.noteAcceptedEnvelopes.set(doc.id, cloneEnvelope({
      text:doc.text, ...(doc.sourceMetadata ? { metadata:doc.sourceMetadata } : {}), properties:doc.properties, relations:doc.relations,
      ...(doc.extensions == null ? {} : { extensions:doc.extensions }),
    }));
    const recoveryScope = bufferScope(current);
    const wikiDrafts = !editorConsumer && recoveryScope ? registry.wikiRecoveryIndex() : null;
    if (wikiDrafts) for (const doc of documents()) {
      const resource = doc.resource;
      if (!resource?.key || current.noteBuffers.has(doc.id)) continue;
      try {
        const recoveryOptions = {
          envelope:current.noteAcceptedEnvelopes.get(doc.id),
          actorId:`${recoveryScope.accountId}:${recoveryScope.workspace}`,
          epoch:recoveryScope.epoch,
          scope:recoveryScope,
          save:async (snapshot, flushOptions = {}) => {
            if (flushOptions.scope && !sameSaveScope(flushOptions.scope, recoveryScope)) return false;
            if (!sameSaveScope(recoveryScope, bufferScope(current))) return false;
            if (snapshot.key?.provider === 'host') {
              if (typeof saveResource !== 'function') return { outcome:'failed', retryable:false, message:'Host resource saving is unavailable' };
              return saveHostBuffer(snapshot, { resource:doc.resource, document:doc, scope:recoveryScope });
            }
            return saveDocument({ ...doc, head:snapshot.expectedRevision.value }, snapshot.envelope?.text || '', false, 'notes', { snapshot, returnReceipt:true, scope:recoveryScope, viaBuffer:true, sheet:flushOptions.sheet === true });
          },
        };
        current.noteRecoveryChoices ||= new Set();
        if (!current.noteRecoveryChoices.has(doc.id)) {
          const offers = registry.wikiRecoveryOffers(resource, recoveryOptions, wikiDrafts);
          if (offers.length) {
            current.noteRecoveryChoices.add(doc.id);
            current.noteRecoveryRun = (current.noteRecoveryRun || Promise.resolve()).then(() => offerRecovery(doc, resource, recoveryOptions, recoveryScope, offers));
          }
        }
      } catch (_) { /* an unavailable draft remains isolated from accepted server state */ }
    }
    current.noteRevisionCounters ||= new Map();
    current.noteSaveRuns ||= new Map();
    current.noteSelection ||= new Set();
    current.noteRenderVersion ||= 0;
    current.noteMetrics ||= { renders:0, editorConstructions:0, lastRenderMs:0 };
    revalidateSavedResourceRoot(current.noteWorkspace);
    const leaf = findWorkspaceLeaf(current.noteWorkspace);
    current.selected = leaf?.docId || null;
    return current.noteWorkspace;
  }

  function bufferScope(current = context()) {
    const accountId = String(state.accountId || '');
    if (!accountId) return null;
    return {
      accountId,
      workspace:String(state.workspace || ''),
      storageNamespace:String(state.storageNamespace || ''),
      epoch:Number(state.contextEpoch ?? 0),
    };
  }

  function syncBufferScope(current = context()) {
    if (!current) return null;
    const scope = bufferScope(current);
    if (!scope) return null;
    const actorScope = `${scope.accountId}:${scope.workspace}`;
    const value = `${actorScope}:${scope.epoch}`;
    if (current.noteBufferScope == null) {
      // The first scope adopts loadSaved's layout/settings. Detachment only
      // applies after an authenticated scope was already attached.
      buffers.setScope(actorScope, scope.epoch);
      current.noteBufferScope = value;
      return scope;
    }
    if (current.noteBufferScope === value) return scope;
    retireImages(current);
    journalDocuments?.invalidate();
    detachSaveStatus(current);
    for (const buffer of current.noteBuffers?.values() || []) buffers.persistDraft(buffer);
    buffers.setScope(actorScope, scope.epoch);
    // Detach all old in-memory owners after their dirty snapshots are safely
    // persisted. Late promises retain their old closures but cannot reach the
    // new maps or acknowledge a new owner's draft.
    if (!getSharedDocumentState) {
      current.noteDrafts?.clear(); current.noteAcceptedEnvelopes?.clear(); current.noteSaveRuns?.clear();
      current.noteBuffers?.clear(); current.noteBufferCreationListeners?.clear();
    }
    for (const leafId of [...(current.noteLeafViews?.keys() || [])]) disposeLeaf(leafId);
    current.noteSelection?.clear();
    disposeEditorFiles(current);
    current.noteFilesTabs?.dispose(); current.noteFilesTabs = null;
    current.noteFilesTabEvents?.abort(); current.noteFilesTabEvents = null;
    current.noteWorkspace = null;
    current.noteSaved = null;
    current.noteDocsSignature = null;
    current.noteShellCache = null;
    current.noteBufferScope = value;
    return scope;
  }

  function suspendScope() {
    const current = context();
    if (!current) return false;
    retireImages(current);
    detachSaveStatus(current);
    for (const buffer of current.noteBuffers?.values() || []) buffers.persistDraft(buffer);
    clearTimeout(persistTimer);
    persistTimer = null;
    for (const timer of state.saveTimers?.values?.() || []) clearTimeout(timer);
    for (const leafId of [...(current.noteLeafViews?.keys() || [])]) disposeLeaf(leafId);
    current.noteKeyHandler && current.window?.root?.removeEventListener('keydown', current.noteKeyHandler);
    current.noteJournalPagingObserver?.disconnect(); current.noteJournalPagingObserver = null;
    current.noteShellScope?.dispose(); current.noteShellScope = null;
    current.noteDrawerRelease?.();
    current.noteKeyHandler = null;
    current.noteDrawer = null;
    current.noteManualExplorerOpen = true;
    current.noteManualDismissedLeaf = null;
    current.noteImageExplorer = null;
    current.noteDrawerRelease = null;
    current.noteShellCache = null;
    disposeEditorFiles(current);
    current.noteFilesTabs?.dispose(); current.noteFilesTabs = null;
    current.noteFilesTabEvents?.abort(); current.noteFilesTabEvents = null;
    current.noteWorkbenchMenu?.dispose(); current.noteWorkbenchMenu = null;
    current.noteWorkbenchMountToken = null;
    current.noteWorkbenchDispose?.(); current.noteWorkbenchDispose = null; current.noteWorkbenchHost = null;
    buffers.invalidateAll();
    current.noteSaveRuns?.clear();
    current.noteDrafts?.clear();
    current.noteAcceptedEnvelopes?.clear();
    current.noteBuffers?.clear();
    current.noteBufferCreationListeners?.clear();
    current.noteSelection?.clear();
    current.noteBufferScope = null;
    return true;
  }

  function currentScope(current = context()) {
    const scope = bufferScope(current);
    return scope ? `${scope.accountId}:${scope.workspace}:${scope.storageNamespace}:${scope.epoch}` : null;
  }

  function retireImages(current) {
    if (!current) return;
    for (const [id, image] of current?.noteImages || []) { retireImage(current,id,image); const index = state.docs.findIndex(doc => doc.id === id); if (index >= 0) state.docs.splice(index, 1); }
    current.noteImages?.clear(); current.noteImageRegistry = null;
  }

  function retireImage(owner,id,image) {
    for (const waiter of image.readyViews?.values() || []) waiter.reject(new Error('The target image scope was retired.')); image.readyViews?.clear();
    if (image.session.dispose()) return true;
    for (const view of image.views?.values() || []) { view.runtime?.retireView?.(); view.lifetime?.dispose(); }
    image.views?.clear();
    const scoped = retiredImages.get(image.scope) || new Map();
    scoped.set(id,{session:image.session,registry:owner.noteImageRegistry}); retiredImages.set(image.scope,scoped);
    if (!retiredUnloadBound) { window.addEventListener('beforeunload',retiredImageUnload); retiredUnloadBound = true; }
    return false;
  }

  function describeOriginalImageSave(result) {
    if (result?.state === 'not_committed') return 'Original save was not committed. Image recovery remains preserved.';
    if (result?.state === 'available' && result.outcome === 'committed') {
      return result.historyStatus === 'unavailable' ? 'Original save committed. History recovery is unavailable. Image recovery remains preserved.' : 'Original save committed. Image recovery remains preserved.';
    }
    return 'Original save outcome is unknown. Image recovery remains preserved.';
  }

  function showImageMountRecovery(owner,image,view,cache,leafId,notice = '') {
    const sameOwner = () => context() === owner && currentScope(owner) === image.scope && owner.noteImages?.get(cache.docId) === image && image.views?.get(view.id) === view && owner.noteLeafViews?.get(leafId) === cache;
    if (!sameOwner() || !view.mountBlocked) return;
    cache.status.hidden=false; cache.status.style.display='';
    const status = image.session.recoveryStatus();
    const messages = {
      in_flight:'An image operation is still in progress. The retained scene remains open for recovery.',
      copy_pending:'A previous Save Copy needs reconciliation. The retained scene is preserved.',
      draft_uncertain:'A draft outcome is unknown. Recovery is required before reopening; the retained scene is preserved.',
      save_uncertain:'A save outcome is unknown. Recovery is required before reopening; the retained scene is preserved.',
      scope_unavailable:'The original image authority is unavailable. The retained scene is preserved.',
      ready:'The image could not be reopened. Its retained scene is preserved.',
      unavailable:!image.initialAttachment && image.session.canCloseUninitializedBlank() ?
        'The blank image did not open. Retry or close its tab.' : 'The image could not open. Its recovery remains preserved.',
    };
    const controls = [h('span',{text:notice || messages[status.state] || messages.unavailable})];
    if (status.canRetryCopy) controls.push(commandButton('Retry Save Copy',async () => {
      if (!sameOwner()) return;
      cache.status.replaceChildren(h('span',{text:'Reconciling the previous Save Copy…'}));
      try {
        const result = await image.session.retrySaveCopy();
        if (!sameOwner()) return;
        if (result?.status === 'unavailable' || image.session.recoveryStatus().state !== 'ready') { showImageMountRecovery(owner,image,view,cache,leafId,'Save Copy remains pending; the retained scene is preserved.'); return; }
        view.mountBlocked=false; owner.noteShellCache=null; render();
      } catch (_) { if (sameOwner()) showImageMountRecovery(owner,image,view,cache,leafId,'Save Copy could not be reconciled; the retained scene is preserved.'); }
    }));
    else if (status.state === 'draft_uncertain') controls.push(commandButton('Retry draft recovery',async () => {
      try {
        if (sameOwner() && await image.session.getPersistenceController()?.reconcileDraft?.() && sameOwner()) {
          view.mountBlocked=false; owner.noteShellCache=null; render(); return;
        }
      } catch (_) {}
      if (sameOwner()) showImageMountRecovery(owner,image,view,cache,leafId,messages.draft_uncertain);
    }));
    else if (status.state === 'save_uncertain') controls.push(commandButton('Check original save',async () => {
      if (!sameOwner()) return;
      const controller=image.session.getPersistenceController();
      cache.status.replaceChildren(h('span',{text:'Checking the original save…'}));
      let result;
      try { result=await controller?.observeSaveOutcome(); } catch (_) { result={state:'unknown'}; }
      if (sameOwner() && image.session.getPersistenceController()===controller) showImageMountRecovery(owner,image,view,cache,leafId,describeOriginalImageSave(result));
    }));
    else if (status.state === 'in_flight' || status.state === 'scope_unavailable') controls.push(commandButton('Check status',() => showImageMountRecovery(owner,image,view,cache,leafId)));
    else if (status.state === 'ready' || status.state === 'unavailable') controls.push(commandButton('Retry open',() => { if (!sameOwner()) return; view.mountBlocked=false; owner.noteShellCache=null; render(); }));
    cache.status.replaceChildren(...controls);
  }

  function persist(immediate = false, delay = 80) {
    const current = context();
    if (!current?.noteWorkspace) return;
    if (current.noteStorageNeedsMigration) {
      current.window?.setStatus('Saved Notes layout needs explicit workspace conversion. Its stored value is preserved.');
      return;
    }
    const write = () => {
      persistTimer = null;
      for (const [id, image] of current.noteImages || []) { const recovery = refreshWorkspaceImage(current.noteWorkspace, image.session); const doc = state.docs.find(item => item.id === id); if (doc) doc.imageRecovery = recovery; }
      localStorage.setItem(copalStorageKey(`openclank-copal-${presentationId}-layout`, state.workspace), serializeNotesWorkspace(current.noteWorkspace));
    };
    clearTimeout(persistTimer);
    if (immediate) write();
    else persistTimer = setTimeout(write, delay);
  }

  function persistImageWorkspace(owner, scope) {
    if (!owner?.noteWorkspace || currentScope(owner) !== scope) return false;
    for (const [id,image] of owner.noteImages || []) { const recovery=refreshWorkspaceImage(owner.noteWorkspace,image.session); const doc=state.docs.find(item=>item.id===id); if (doc) doc.imageRecovery=recovery; }
    localStorage.setItem(copalStorageKey(`openclank-copal-${presentationId}-layout`,state.workspace),serializeNotesWorkspace(owner.noteWorkspace)); return true;
  }

  function open(id, options = {}) {
    const doc = workspaceDocuments().find((item) => item.id === id);
    const workspace = ensureWorkspace();
    if (!workspace) return null;
    const owner = context(), binder = workspace.left.binderContext;
    const metadata = loadJournalDocument && binder && journalPage(workspace)?.docs.find(item => item.id === id);
    const buffer = owner?.noteBuffers?.get(id);
    const hasLocalChanges = owner?.noteDrafts?.has(id) || buffer?.state().dirty
      || buffer?.running || buffer?.drainPromise || buffer?.uncertainSave || buffer?.recoveryError;
    const needsExactBody = metadata && (!doc || metadata.head !== doc.head && !hasLocalChanges);
    if (needsExactBody && !options.journalHydrated) {
      const scope = currentScope(owner);
      const ticket = owner.noteActivationSequence = Number(owner.noteActivationSequence || 0) + 1;
      const isCurrent = () => context() === owner && currentScope(owner) === scope
        && owner.window.visible && !owner.window.body.hidden && owner.noteWorkspace === workspace
        && workspace.left.binderContext === binder && owner.noteActivationSequence === ticket;
      void loadJournalDocument(metadata, isCurrent).then(loaded => {
        if (loaded && isCurrent()) open(id, {...options, journalHydrated:true});
      }).catch(error => {
        if (!isCurrent()) return;
        if (error?.status === 409) invalidateJournalDocuments();
        owner.window.setStatus(error?.message || 'The Journal page is unavailable.', true);
      });
      return null;
    }
    if (!doc) return null;
    const activate = options.activate !== false;
    const openingManual = editorConsumer && isManualArticle(doc);
    const wasManual = manualWorkspace(workspace);
    if (activate && openingManual && !wasManual && options.intent === 'current') {
      options = { ...options, intent:undefined, reuse:true };
    }
    const scopeAtOpen = currentScope();
    const targetGroup = options.groupId ? findWorkspaceGroup(workspace, options.groupId) : activeGroup(workspace);
    if (options.groupId && !targetGroup) return null;
    const replacing = options.intent === 'current' && targetGroup?.tabs.find(tab => tab.id === targetGroup.activeLeafId);
    if (replacing?.docId && !replacing.pinned && replacing.docId !== doc.id && !options.resolvedDirty) {
      const owner=context();
      const activeBefore = workspace.activeLeafId;
      void requestCloseLeaves([replacing], { title:'Replace editor tab', replacing:true }).then(allowed => {
        if (!allowed || context()!==owner || scopeAtOpen!==currentScope() || owner.noteWorkspace!==workspace) return;
        const liveGroup = findWorkspaceGroup(workspace, targetGroup.id);
        if (liveGroup !== targetGroup || workspace.activeLeafId !== activeBefore) return;
        if (!findWorkspaceLeaf(workspace,replacing.id)) open(id,{...options,intent:'newTab',resolvedDirty:true});
        else if (liveGroup.activeLeafId === replacing.id) open(id,{...options,resolvedDirty:true});
      });
      return null;
    }
    const previousActive = workspace.activeLeafId;
    const previousGroups = new Map(workspaceGroups(workspace).map(group => [group.id, group.activeLeafId]));
    if (activate) context().noteActivationSequence = Number(context().noteActivationSequence || 0) + 1;
    // Route copal-event documents to the native event editor.
    if (noteViewType(doc) === 'event' && openEventEditor) {
      openEventEditor(doc.id);
      return null;
    }
    let leaf = options.leafId ? workspaceLeaves(workspace).find((item) => item.id === options.leafId && item.docId === doc.id) : doc.virtual ? workspaceLeaves(workspace).find((item) => item.docId === doc.id) : null;
    if (options.leafId && !leaf) return null;
    if (leaf) {
      const group = groupForLeaf(workspace, leaf.id);
      if (options.mode && ['live', 'source', 'reading'].includes(options.mode)) leaf.mode = options.mode;
      if (group) activateWorkspaceLeaf(workspace, group.id, leaf.id);
    } else leaf = openWorkspaceDocument(workspace, doc, options);
    if (leaf && (leaf.view === 'base' || leaf.view === 'canvas')) {
      // Base/Canvas source is a presentation of the addressed leaf rather
      // than the Markdown mode flag. Explicit source opens enter raw mode;
      // every typed open clears it so /bases can deterministically remount
      // the typed surface after a raw-source detour.
      leaf.rawSource = options.mode === 'source';
    }
    if (!activate && previousActive) {
      for (const group of workspaceGroups(workspace)) {
        const previous = previousGroups.get(group.id);
        if (group.tabs.some(tab => tab.id === previous)) group.activeLeafId = previous;
      }
      workspace.activeLeafId = previousActive;
    }
    if (activate && openingManual) {
      context().noteManualDismissedLeaf = null;
      if (!wasManual || options.manualEntry) context().noteManualExplorerOpen = true;
    } else if (activate && !isHostDocument(doc)) revealInExplorer(doc, workspace);
    context().selected = findWorkspaceLeaf(workspace)?.docId || id;
    state.selected = context().selected;
    persistActiveContext();
    persist(true);
    render();
    return leaf;
  }

  function openResource(resource, payload = {}, { activate = true } = {}) {
    const openOptions = { ...(activate ? (payload.intent ? { intent:payload.intent } : { reuse:true }) : { intent:'newTab', activate:false }), ...(payload.groupId ? { groupId:payload.groupId } : {}) };
    const handle = normalizeResourceHandle(resource);
    const key = handle.key;
    if (!key?.resourceId) throw new TypeError('Editor resource key is required');
    const existing = state.docs.find((doc) => doc.resource?.key && sameResourceKey(doc.resource.key, key));
    const id = existing?.id || `resource:${encodeURIComponent(key.accountId)}:${encodeURIComponent(key.workspaceId)}:${encodeURIComponent(key.provider)}:${encodeURIComponent(key.resourceId)}`;
    const current = context();
    const existingBuffer = existing && current?.noteBuffers?.get(existing.id);
    const existingDraft = existing && current?.noteDrafts?.get(existing.id);
    const existingDirty = Boolean(existingDraft || existingBuffer?.state?.()?.dirty || existingBuffer?.drainPromise);
    const { matchedSourceLine: matchedLine, matchedSourceRange: matchedRange, matchedSourceCurrent, ...fields } = payload;
    const requiresSourceSelection = matchedLine !== undefined || matchedRange !== undefined;
    if (requiresSourceSelection) {
      const lineValid = matchedLine === undefined || Number.isSafeInteger(matchedLine) && matchedLine >= 1;
      const rangeValid = matchedRange === undefined || matchedRange && Number.isSafeInteger(matchedRange.from) &&
        Number.isSafeInteger(matchedRange.to) && matchedRange.from >= 0 && matchedRange.to > matchedRange.from;
      if (!activate || key.provider !== 'host' || !lineValid || !rangeValid ||
          matchedSourceCurrent?.() !== true) throw new Error('The captured source selection is unavailable.');
      if (existingDirty) throw new Error('This file has unsaved edits. Save or close that buffer before opening the captured match.');
    }
    if (existing && existingDirty) {
      // A second Files open refreshes focus only. Preserve the dirty envelope,
      // selections, and CAS base until the existing buffer is explicitly saved.
      open(id, openOptions);
      return id;
    }
    if (existing && key.provider === 'copal') {
      // The authorized document index has the canonical document ID, typed
      // envelope and latest projected text. Files contributes its locator.
      const ref = handle.locator.opaqueRef || payload.resourceRef;
      existing.resource = { ...existing.resource, locator:{ ...existing.resource.locator, opaqueRef:ref } };
      existing.resourceRef = ref;
      open(id, openOptions);
      return id;
    }
    const representation = handle.representation;
    const derivedIwi = payload.kind === 'derived-iwi-preview';
    const hostVideo = payload.kind === 'video-preview';
    const modelInspect = ['safetensors-inspect','model-header-inspect'].includes(payload.kind);
    if ((derivedIwi || modelInspect) && (handle.key.provider !== 'host' || handle.capabilities.edit || (derivedIwi ? payload.format?.formatId !== 'iwi' : !metadataFormatId(payload.format?.formatId))
        || payload.format?.resourceRef !== handle.locator?.opaqueRef
        || payload.format?.providerRevision?.kind !== handle.revision.kind
        || payload.format?.providerRevision?.value !== handle.revision.value)) {
      throw new Error('The captured IWI preview identity is unavailable.');
    }
    const filesResource = payload.openedFilesResource, format = filesResource?.format;
    if(hostVideo && (key.provider!=='host' || !payload.read_only || handle.capabilities.edit || handle.representation!=='asset' || format?.formatId!=='video' || format.resourceRef!==filesResource?.ref || format.providerRevision?.kind!==handle.revision.kind || format.providerRevision?.value!==handle.revision.value || filesResource.id!==key.resourceId || format.policyGeneration!==filesResource.policy_generation)) throw Error('Recording source identity is unavailable.');
    // The registered view consumes only the descriptor for this exact opened
    // identity and revision; an extension or a rotating ref is not authority.
    let sharedWorkbook = false;
    if (payload.sharedText?.format === 'workbook' && payload.sharedText.isCurrent?.() === true) {
      try { parseWorkbook(payload.text); sharedWorkbook = true; } catch { throw Error('Shared workbook unavailable.'); }
    }
    const workbook = sharedWorkbook || (filesResource?.id === key.resourceId && format?.version === 1
      && format.variant === 'openclank-workbook-v1' && format.operations?.workbookView?.available === true
      && format.operations.workbookView.requires === 'workbook-v1' && format.resourceRef === filesResource.ref
      && format.providerRevision?.kind === handle.revision.kind && format.providerRevision?.value === handle.revision.value
      && filesResource.revision?.kind === handle.revision.kind && filesResource.revision?.value === handle.revision.value
      && format.policyGeneration === filesResource.policy_generation);
    let sharedSlides = false;
    if (payload.sharedText?.format === 'slides' && payload.sharedText.isCurrent?.() === true) {
      try { parseSlideDeck(payload.text); sharedSlides = true; } catch { throw Error('Shared slides unavailable.'); }
    }
    const slides = sharedSlides || filesResource?.id === key.resourceId && format?.version === 1
      && format.variant === 'openclank-slides-v1' && format.operations?.slideView?.available === true
      && format.operations.slideView.requires === 'slides-v1' && format.resourceRef === filesResource.ref
      && format.providerRevision?.kind === handle.revision.kind && format.providerRevision?.value === handle.revision.value
      && filesResource.revision?.kind === handle.revision.kind && filesResource.revision?.value === handle.revision.value
      && format.policyGeneration === filesResource.policy_generation;
    const resourceKind = hostVideo ? 'host-video' : derivedIwi ? 'derived-iwi-preview' : modelInspect ? 'model-header-inspect' : workbook ? 'workbook' : slides ? 'slides' : representation === 'base' ? 'base' : representation === 'wikiArticle' ? 'wiki' : representation === 'markdown' ? 'markdown' : 'text';
    const snapshot = snapshotEnvelope({
      key:handle.key,
      expectedRevision:handle.revision,
      envelope:cloneEnvelope({
        text:String(payload.text ?? payload.content ?? ''),
        ...(handle.metadata ? { metadata:handle.metadata } : {}),
        properties:payload.properties == null ? undefined : payload.properties,
        relations:payload.relations == null ? undefined : payload.relations,
      }),
    });
    if (matchedLine !== undefined && (!['text', 'markdown'].includes(resourceKind) ||
        matchedLine > snapshot.envelope.text.split('\n').length)) throw new Error('The captured source line is unavailable.');
    const doc = existing || {
      id,
      name:String(payload.name || handle.locator?.displayName || key.resourceId),
      // The adapter's representation is authoritative. A filename suffix is
      // presentation metadata and must not turn a source resource into live
      // Markdown widgets; host adapters may opt in with representation:
      // "markdown" when that representation is actually supported.
      kind:resourceKind,
      text:snapshot.envelope.text, properties:payload.properties || {}, relations:payload.relations || [], tags:[],
      resource:handle, resourceKey:key, savePolicy:'explicit', sourceKind:key.provider === 'host' ? 'host' : 'copal',
      sourceMetadata:handle.metadata || null,
      previewFormat:derivedIwi || modelInspect || hostVideo ? payload.format : null,
      resourceRef:handle.locator?.opaqueRef || payload.resourceRef || null,
      readOnly:key.provider === 'copal' || hostVideo || derivedIwi || modelInspect || (handle.capabilities?.write !== true && handle.capabilities?.edit !== true),
      resourceSnapshot:snapshot,
      hostParentResourceRef:payload.parent_resource_ref || null,
    };
    if (existing && key.provider === 'host' && ['text', 'markdown'].includes(resourceKind)) {
      if (existingBuffer) {
        const previous = existingBuffer.handle.revision;
        if (previous.kind !== handle.revision.kind || previous.value !== handle.revision.value) {
          existingBuffer.resolveExternal(snapshot.envelope, handle.revision);
        }
        existingBuffer.handle = handle;
      }
      current?.noteAcceptedEnvelopes?.set(id, cloneEnvelope(snapshot.envelope));
    }
    if (!existing) state.docs.push(doc);
    else Object.assign(existing, {
      ...fields,
      // Host payload.kind is generic text; presentation still follows the
      // authorized handle on refresh, just as on the initial open.
      kind:resourceKind,
      text:snapshot.envelope.text,
      // Exact-open through Files is intentionally read-only until a provider
      // exposes an Editor mutation adapter.  Refresh this on resource
      // replacement too; an already loaded journal page may have been opened
      // through the narrower Files capability surface.
      readOnly:hostVideo || derivedIwi || modelInspect || (handle.capabilities?.write !== true && handle.capabilities?.edit !== true),
      previewFormat:derivedIwi || modelInspect || hostVideo ? payload.format : null,
      resourceRef:handle.locator?.opaqueRef || payload.resourceRef || null,
      sourceMetadata:handle.metadata || existing.sourceMetadata || null,
      resource:handle, resourceKey:key, resourceSnapshot:snapshot,
      savePolicy:'explicit',
      hostParentResourceRef:payload.parent_resource_ref || existing.hostParentResourceRef || null,
    });
    doc.recordingJobHint = hostVideo && /^[a-f0-9]{32}$/.test(String(payload.recordingJobHint || '')) ? payload.recordingJobHint : null;
    const evidence=payload.recordingEvidence;
    doc.recordingCoverage=doc.recordingJobHint && evidence?.resourceRef === handle.locator.opaqueRef &&
      evidence.revision?.kind === handle.revision.kind && evidence.revision?.value === handle.revision.value
      ? normalizeRecordingCoverage(evidence.coverage,doc.recordingJobHint) : null;
    if (payload.sharedText) doc.sharedText=payload.sharedText;
    if (key.provider === 'host' && ['text','markdown'].includes(resourceKind) && handle.capabilities.edit &&
        filesResource?.id === key.resourceId && filesResource.ref && !hostTextParents.has(doc)) {
      hostTextParents.set(doc, filesFacadeClient.reveal(filesResource.ref).then(result =>
        result?.resource?.id === key.resourceId ? result : null).catch(async () => {
        // Files may expose the authorized parent but not its ancestors.
        if (!payload.parent_resource_ref) return null;
        const parent = await filesFacadeClient.stat(payload.parent_resource_ref);
        return parent?.provider === 'host' && parent.kind === 'folder'
          ? {parent, ancestors:[parent], resource:filesResource} : null;
      }).catch(() => null));
    }
    // An opaque Files handoff can replace the presentation and capability
    // envelope of an already-open document without changing its id, active
    // leaf, workspace layout, or the documents array identity. Bump the local
    // render revision so the shell cannot reuse an editable view after the
    // resource has become a read-only Files projection.
    if (current) current.noteRenderVersion = (current.noteRenderVersion || 0) + 1;
    const leaf = open(id, openOptions);
    if (requiresSourceSelection) {
      if (!leaf || matchedSourceCurrent() !== true) throw new Error('The captured source selection is unavailable.');
      if (leaf.mode === 'reading') {
        setWorkspaceLeafMode(ensureWorkspace(), leaf.id, 'source');
        render();
      }
      const capturedRevision = handle.revision;
      const stillCurrent = () => matchedSourceCurrent() &&
        doc.resource?.revision?.kind === capturedRevision.kind &&
        doc.resource?.revision?.value === capturedRevision.value &&
        !context()?.noteDrafts?.has(id) && !context()?.noteBuffers?.get(id)?.state?.()?.dirty;
      if (matchedRange !== undefined) focusSourceRange(id, matchedRange, stillCurrent);
      else focusSourceLine(id, matchedLine, stillCurrent);
    }
    return id;
  }

  function openSharedText(resource, payload, shared) {
    if (!shared || typeof shared.isCurrent !== 'function' || !shared.isCurrent()) throw new Error('Shared text authority changed.');
    const id=openResource(resource, {...payload,sharedText:shared});
    const doc=state.docs.find(item=>item.id===id);
    if (!doc) throw new Error('Shared text unavailable.');
    // Kept on the live document only; the adapter is never a Files ref.
    if (!doc.sharedText) doc.sharedText=shared;
    return {id,shared:doc.sharedText};
  }

  function acceptSharedSnapshot(docId, shared, fresh) {
    const current=context(), doc=state.docs.find(item=>item.id===docId);
    if (!current || !doc || doc.sharedText!==shared || !shared.isCurrent()
        || fresh?.resource_id!==doc.resource?.key?.resourceId
        || typeof fresh.text!=='string' || current.noteDrafts?.has(docId)) return false;
    const buffer=current.noteBuffers?.get(docId);
    if (buffer && (buffer.running || buffer.drainPromise || buffer.state().dirty)) return false;
    const envelope=cloneEnvelope(buffer?.envelope || doc.resourceSnapshot?.envelope || {text:String(doc.text || '')});
    envelope.text=fresh.text;
    // This synchronous owner transition updates the same accepted document,
    // whether or not a first local edit has created its ResourceBuffer yet.
    if (shared.adapter && !shared.adapter.adoptExternal(fresh.text,fresh.revision)) return false;
    if (buffer && !buffer.resolveExternal(envelope,fresh.revision)) return false;
    doc.text=fresh.text;
    doc.resource=normalizeResourceHandle({...doc.resource,revision:fresh.revision});
    doc.resourceSnapshot=snapshotEnvelope({key:doc.resource.key,expectedRevision:fresh.revision,envelope});
    current.noteAcceptedEnvelopes ||= new Map();
    current.noteAcceptedEnvelopes.set(docId,cloneEnvelope(envelope));
    syncDocumentEditors(docId,fresh.text); setLeafSaveState(docId,'saved');
    return true;
  }

  function hostHistoryResourceForDocument(doc) {
    const handle = doc?.resource || null;
    const key = handle?.key || doc?.resourceKey || null;
    const resourceId = String(key?.resourceId || '').trim();
    const resourceRef = String(doc?.resourceRef || handle?.locator?.opaqueRef || '').trim();
    if (key?.provider !== 'host' || !resourceId || !resourceRef) return null;
    return { key, resourceId, resourceRef };
  }

  function graphResourceForDocument(doc) {
    const identity=hostHistoryResourceForDocument(doc);
    if(!identity)return null;
    return {provider:'host',kind:'file',resource_id:identity.resourceId,resource_ref:identity.resourceRef,name:doc.name,
      capabilities:doc.resource?.capabilities?.read===true ? ['open'] : []};
  }

  async function openEditorCodeGraph(resource,{generation,current,dirty=false}) {
    const owner=context(),policyEpoch=owner?.noteGraphPolicyEpoch||0;
    const same=()=>context()===owner&&current(generation)&&(owner?.noteGraphPolicyEpoch||0)===policyEpoch;
    if(!same())return {ok:false};
    let checked;
    try{checked=await filesFacadeClient.stat(resource?.resource_ref||resource?.ref);}
    catch{if(same())owner.window.setStatus('Code Graph resource authorization is unavailable. Reopen its menu.',true);return {ok:false};}
    if(!same())return {ok:false};
    // FilesFacadeClient.stat returns the authorized descriptor directly.
    const captured=graphResource(resource),fresh=graphResource(checked);
    if(!captured||!fresh||fresh.id!==captured.id||fresh.kind!==captured.kind){
      owner.window.setStatus('The authorized Code Graph resource changed. Reopen its menu.',true);return {ok:false};
    }
    let accepted=checked.policy_generation;
    const result=await executeCodeGraphNavigation({resource:checked,generation:accepted,dirty,client:filesFacadeClient,
      isCurrent:g=>g===accepted&&same(),
      confirmParent:({name,dirty})=>styledConfirm(`Open the authorized containing folder “${name}” in Code Graph?${dirty?' The graph uses saved/on-disk source; unsaved changes will not be saved or indexed.':''}`,{title:CODE_GRAPH_LABEL,confirmText:'Open folder',cancelText:'Cancel'}),
      acceptGeneration:({before,after})=>{
        if(before!==accepted||!same())return false;
        accepted=after;return true;
      },
      handoff:async(binding,options)=>{const copal=window.copalModule||await import('../copal.js');if(!options.isCurrent())return false;return copal.openCodeGraphBinding(binding,options);},
    });
    if(same())context()?.window?.setStatus(result.message,!result.ok);
    if(result.ok)document.dispatchEvent(new CustomEvent('openclank:file-policy-changed'));
    return result;
  }

  async function refreshHostDocumentAfterHistoryRestore(doc, target, restored) {
    if (!target.isCurrent()) return { status: 'context_changed' };
    const current = target.context;
    if (current.noteDrafts?.has(doc.id)
      || current.noteBuffers?.get(doc.id)?.state?.()?.dirty === true) {
      return { status: 'draft_preserved' };
    }
    const renewed = restored?.receipt?.refreshed_resource;
    if (restored?.receipt?.refresh_error) throw new Error(restored.receipt.refresh_error);
    if (renewed && (renewed.provider !== 'host' || renewed.id !== target.resourceId)) {
      throw new Error('The restored file identity changed; its open view was left untouched.');
    }
    const resourceRef = String(renewed?.ref || doc.resourceRef || doc.resource?.locator?.opaqueRef || target.resourceRef);
    const response = await filesFacadeClient.openResource(resourceRef);
    if (!target.isCurrent()) return { status: 'context_changed' };
    const payload = response?.payload || {};
    const handle = normalizeResourceHandle(payload.resource || response?.resource);
    if (!sameResourceKey(handle.key, target.key)) return { status: 'context_changed' };
    if (current.noteDrafts?.has(doc.id)
      || current.noteBuffers?.get(doc.id)?.state?.()?.dirty === true) {
      return { status: 'draft_preserved' };
    }
    const snapshot = snapshotEnvelope({
      key:handle.key,
      expectedRevision:handle.revision,
      envelope:cloneEnvelope({
        text:String(payload.text ?? payload.content ?? ''),
        ...(handle.metadata ? { metadata:handle.metadata } : {}),
        properties:payload.properties == null ? undefined : payload.properties,
        relations:payload.relations == null ? undefined : payload.relations,
      }),
    });
    Object.assign(doc, {
      name:String(payload.name || doc.name),
      text:snapshot.envelope.text,
      properties:payload.properties || {},
      relations:payload.relations || [],
      resource:handle,
      resourceKey:handle.key,
      resourceRef:handle.locator?.opaqueRef || resourceRef,
      resourceSnapshot:snapshot,
      sourceMetadata:handle.metadata || null,
      readOnly:handle.capabilities?.write !== true && handle.capabilities?.edit !== true,
    });
    current.noteRenderVersion = (current.noteRenderVersion || 0) + 1;
    persist(true);
    render();
    return { status: 'refreshed' };
  }

  function openEditorResourceHistory(doc) {
    const resource = hostHistoryResourceForDocument(doc);
    if (!resource) {
      context()?.window?.setStatus('Lore History is available for registered Host files.', true);
      return false;
    }
    const capturedContext = context();
    const capturedScope = currentScope();
    const isCurrent = () => {
      const live = context();
      const liveDoc = state.docs.find((candidate) => candidate.id === doc.id);
      return live === capturedContext
        && currentScope() === capturedScope
        && liveDoc === doc
        && sameResourceKey(liveDoc.resource?.key || liveDoc.resourceKey || {}, resource.key);
    };
    const target = {
      ...resource,
      name:String(doc.name || 'Selected file'),
      provider:'host',
      context:capturedContext,
      isCurrent,
    };
    const opened = openResourceHistory({
      resourceId:target.resourceId,
      name:target.name,
      provider:target.provider,
      isContextCurrent:isCurrent,
      onRestored:(restored) => refreshHostDocumentAfterHistoryRestore(doc, target, restored),
    }, document.activeElement);
    if (!opened) context()?.window?.setStatus('History could not open for this Editor resource.', true);
    return opened;
  }

  function pickerScope() {
    const scope = bufferScope();
    return {
      accountScope:scope?.accountId || state.accountId || '',
      workspaceScope:scope?.workspace || state.workspace || '',
      generation:Number(state.filesGeneration || state.contextEpoch || 0),
    };
  }

  function capturePickerOrigin() {
    const current = context();
    const workspace = ensureWorkspace();
    const leaf = activeLeaf(workspace);
    return Object.freeze({ current, window:current?.window, scope:currentScope(current),
      generation:Number(state.filesGeneration || state.contextEpoch || 0),
      groupId:leaf ? groupForLeaf(workspace, leaf.id)?.id || null : workspaceGroups(workspace)[0]?.id || null,
      leafId:leaf?.id || null,
    });
  }

  function pickerOriginCurrent(origin) {
    const current = context();
    if (!origin || current !== origin.current || current?.window !== origin.window || !origin.window?.visible
      || !origin.window.root?.isConnected || origin.scope !== currentScope(current)
      || origin.generation !== Number(state.filesGeneration || state.contextEpoch || 0)) return false;
    const workspace = current.noteWorkspace;
    return (!origin.groupId || !!findWorkspaceGroup(workspace, origin.groupId))
      && (!origin.leafId || !!findWorkspaceLeaf(workspace, origin.leafId));
  }

  function showResourcePicker(purpose, onSelect, { isContextCurrent = () => true, inspectionOpen = false } = {}) {
    const current = context();
    const origin = capturePickerOrigin();
    const pickerContext = pickerScope();
    current.noteResourcePicker?.destroy();
    let picker;
    picker = createResourcePicker({
      client:filesFacadeClient, purpose, inspectionOpen, ...pickerContext, originWindow:origin.window,
      initialDirectory:current.noteWorkspace?.left?.resourceRoot || null,
      getGeneration:() => Number(state.filesGeneration || state.contextEpoch || 0),
      getAccountScope:() => String(state.accountId || ''),
      getWorkspaceScope:() => String(state.workspace || ''),
      isOriginCurrent:() => pickerOriginCurrent(origin) && isContextCurrent(),
      isCompatible:resource => editorDestinationReason(resource) || (purpose === 'folder' && resource.provider !== 'host'
        ? 'Choose a Host folder, or use Close Folder to return to available places.'
        : purpose === 'file' && !['host', 'copal'].includes(resource.provider) &&
          !(presentationId === 'notes' && resource.provider === 'files' && resource.open_target?.app === 'imps')
          ? 'Open this resource in its source applet.' : ''),
      onSelect:async (selected, selectionContext) => {
        if (!pickerOriginCurrent(origin) || !isContextCurrent()) throw new Error('The original Editor pane changed. Reopen the picker.');
        const result = await onSelect(selected, origin, selectionContext);
        if (current.noteResourcePicker === picker && result !== false) current.noteResourcePicker = null;
        return result;
      },
      onCancel:() => { if (current.noteResourcePicker === picker) current.noteResourcePicker = null; },
      onClose:cancelled => {
        if (origin.current !== context() || origin.scope !== currentScope(current) || !origin.window.visible) return;
        const leaf = cancelled && origin.leafId ? findWorkspaceLeaf(current.noteWorkspace, origin.leafId) : activeLeaf(current.noteWorkspace);
        const editor = current.noteLeafViews?.get(leaf?.id)?.editor;
        if (editor?.view?.dom?.isConnected) editor.focus();
        else origin.window.focus();
      },
      rootLabel:'Editor',
    });
    current.noteResourcePicker = picker;
    void picker.open();
    return picker;
  }

  async function openFileFromPicker(options = {}) {
    return showResourcePicker('file', (selected, origin, selectionContext) => resourceOpener({
      resourceRef:selected.ref, name:selected.name, inspectionHint:selected.inspectionHint, parentResourceRef:selected.parentRef,
      ...(selected.open_target?.app === 'imps' ? {expectedApp:'imps', expectedRevision:selected.revision} : {}),
      origin, ...selectionContext, selectionOnly:true,
    }), {...options, inspectionOpen:true});
  }

  async function openFolderFromPicker(options = {}) {
    return showResourcePicker('folder', async (selected, origin, selectionContext) => {
      const current = origin.current;
      const workspace = current.noteWorkspace;
      const priorReady = current.noteResourceRootReady;
      const priorError = current.noteResourceRootError;
      current.noteExplorerBindAttempt = null;
      current.noteResourceRootValidationKey = null;
      current.noteResourceRootValidationController?.abort?.();
      current.noteResourceRootReady = false;
      current.noteResourceRootError = null;
      const expectedEpoch = Number(current.noteResourceRequestEpoch || 0) + 1;
      const loaded = await loadEditorResourceFolder(workspace, selected, { query:'', commitHistory:true, establishWorkspace:true, signal:selectionContext.signal });
      if (!loaded) {
        const failure = current.noteResourceRootError || 'Folder could not be opened.';
        if (current === context() && current.noteWorkspace === workspace && Number(current.noteResourceRequestEpoch || 0) === expectedEpoch) {
          current.noteResourceRootReady = priorReady;
          current.noteResourceRootError = priorError;
          render();
        }
        throw new Error(failure);
      }
      if (manualWorkspace(workspace,current)) dismissManualWorkspace(workspace);
      return true;
    }, options);
  }

  function closeFolderWorkspace(workspace, {redraw = true} = {}) {
    const current = context();
    current?.noteResourceRequestController?.abort?.();
    current?.noteResourceRootValidationController?.abort?.();
    if (current) current.noteResourceRequestEpoch = Number(current.noteResourceRequestEpoch || 0) + 1;
    current?.noteResourceNavigation?.reset?.();
    clearExplorerBinding(workspace.left);
    journalDocuments?.invalidate();
    workspace.left.tab = 'files';
    if (current) {
      const leaf=activeLeaf(workspace);
      current.noteExplorerBindAttempt=leaf ? {leafId:leaf.id,docId:leaf.docId} : null;
      current.noteResourceRootReady = false;
      current.noteResourceRootValidationKey = null;
      current.noteResourceRootError = null;
      current.noteFilesExplorer?.dispose();
      current.noteFilesExplorer = null;
    }
    if (redraw) { persist(true); render(); }
  }

  function manualArticleId(doc) {
    const id = doc?.officialRef || (doc?.builtin === true && doc.properties?.docId);
    return doc?.readOnly === true && isOfficialDocument(doc)
      && typeof id === 'string' && id.startsWith('openclank-docs-') ? id : '';
  }

  const isManualArticle = doc => Boolean(manualArticleId(doc));

  function manualWorkspace(workspace, current = context()) {
    if (!editorConsumer || !workspace) return false;
    const leaf = findWorkspaceLeaf(workspace);
    return Boolean(leaf && current?.noteManualDismissedLeaf !== leaf.id
      && state.docs.some(doc => doc.id === leaf.docId && isManualArticle(doc)));
  }

  function dismissManualWorkspace(workspace, {redraw = true} = {}) {
    const current = context();
    const leaf = activeLeaf(workspace);
    if (!current || !leaf) return;
    if (!manualWorkspace(workspace,current)) return;
    current.noteManualDismissedLeaf = leaf.id;
    current.noteManualExplorerOpen = true;
    if (current.noteDrawer === 'left') current.noteDrawer = null;
    if (redraw) render();
  }

  function clearLegacyManualBinding(workspace, doc) {
    const left = workspace.left;
    if (!left.copalWorkspacePinned || !left.copalFolderRoot?.length || !isManualArticle(doc)) return;
    const folder = left.copalFolderRoot.join('/');
    if (doc.name.split('/').slice(0,-1).join('/') !== folder) return;
    if (state.docs.some(item=>item.name?.startsWith(folder + '/') && !isManualArticle(item))) return;
    left.copalWorkspacePinned = false;
    left.copalFolderRoot = [];
  }

  function closeExplorerWorkspace(workspace) {
    if (!manualWorkspace(workspace)) return closeFolderWorkspace(workspace);
    const byId = new Map(state.docs.map(doc=>[doc.id,doc]));
    const leaves = workspaceLeaves(workspace);
    const personal = leaves.filter(leaf=>!isManualArticle(byId.get(leaf.docId)));
    const recent = workspace.recent.map(id=>personal.find(leaf=>leaf.docId===id)).find(Boolean) || personal[0];
    dismissManualWorkspace(workspace,{redraw:false});
    const group = recent && groupForLeaf(workspace,recent.id);
    if (group) return setActive(group.id,recent.id);
    render();
    if (!explorerBinding(workspace)) return requestCloseLeaves(leaves);
  }

  function explorerCloseLabel(binding) {
    if (binding === 'manual') return 'Close Instruction Manual';
    return binding === 'binder' ? 'Close Journal' : 'Close Folder';
  }

  function syncJournalCatalog(catalog) {
    const workspace = context()?.noteWorkspace;
    const binder = workspace?.left.binderContext;
    if (!binder || binder.accountId !== catalog.accountId || binder.accountId !== state.accountId
        || binder.workspace !== state.workspace || catalog.revision < binder.catalogRevision) return;
    const descriptor = catalog.descriptors[binder.descriptor.id];
    if (!descriptor?.enabled || !catalog.configuredIds.includes(descriptor.id)) closeFolderWorkspace(workspace);
    else {
      workspace.left.binderContext = {...binder, descriptor, catalogRevision:catalog.revision};
      invalidateJournalDocuments();
      persist(true);
    }
  }

  function showJournal(binder, homeDocumentId, homeHead, {deferHome = false} = {}) {
    const workspace = ensureWorkspace();
    if (!workspace || binder.accountId !== state.accountId || binder.workspace !== state.workspace) return false;
    dismissManualWorkspace(workspace,{redraw:false});
    closeFolderWorkspace(workspace,{redraw:false});
    context().journalFolders = null;
    workspace.left.binderContext = {...binder, homeDocumentId};
    workspace.left.folderWorkspaceExplicit = true;
    workspace.left.open = true;
    workspace.left.tab = 'files';
    if (shellViewport().narrow) context().noteDrawer = null;
    else if (context().noteImageExplorer) context().noteImageExplorer.left = true;
    if (homeDocumentId && !deferHome) openJournalHome(homeDocumentId, homeHead);
    persist(true);
    render();
    return true;
  }

  function openJournalHome(homeDocumentId, homeHead) {
    const workspace = context()?.noteWorkspace;
    if (!workspace || workspace.left.binderContext?.homeDocumentId !== homeDocumentId) return false;
    if (!workspaceDocuments().some(doc => doc.id === homeDocumentId)) throw new Error('The Journal welcome page could not be loaded.');
    const existing = workspaceLeaves(workspace).find(leaf => leaf.docId === homeDocumentId);
    open(homeDocumentId, existing ? {leafId:existing.id} : {reuse:true, mode:'reading'});
    refreshJournalHead(homeDocumentId, homeHead);
    return true;
  }

  async function configureTemplateFolder(options = {}) {
    return showResourcePicker('template-folder', (selected, origin) => {
      const normalized = normalizeTemplateFolderSelection({
        resourceRef:selected.ref, resourceKey:selected.resourceKey, provider:selected.provider,
        revision:selected.revision, kind:'folder', logicalPath:selected.logicalPath,
        capabilities:Object.keys(selected.capabilities || {}),
        accountScope:selected.accountScope, workspaceScope:selected.workspaceScope,
        generation:selected.generation, policyGeneration:state.filesPolicyGeneration,
      }, { purpose:'create' });
      const workspace = origin.current.noteWorkspace;
      workspace.settings.templateFolder = normalized.logicalPath;
      workspace.settings.templateFolderRef = normalized;
      persist(true); render();
      origin.window.setStatus(`Template folder: ${selected.name}`);
      return true;
    }, options);
  }

  function explorerBinding(workspace) {
    if (manualWorkspace(workspace)) return 'manual';
    const left=workspace.left;
    if (left.folderWorkspaceRoot) return 'folder';
    if (left.binderContext) return 'binder';
    return left.copalWorkspacePinned ? 'copal' : null;
  }

  function bindExplorerForDocument(current, workspace, leaf, doc) {
    if (!editorConsumer || !leaf || !doc || doc.virtual || isManualArticle(doc) || explorerBinding(workspace)) return;
    const prior=current.noteExplorerBindAttempt;
    if (prior?.leafId===leaf.id && prior.docId===leaf.docId) return;
    if (prior?.pending && prior.workspace===workspace && findWorkspaceLeaf(workspace,prior.leafId)?.docId===prior.docId) return;
    const hostImage=current.noteImages?.get(doc.id)?.session?.getPersistenceController()?.hostOriginal || current.noteImages?.get(doc.id)?.hostOriginal;
    const provider=doc.resource?.key?.provider || doc.resourceKey?.provider
      || doc.imageRecovery?.sourceKey?.provider || (hostImage && 'host');
    const ref=doc.resourceRef || doc.resource?.locator?.opaqueRef || doc.imageRecovery?.opaqueRef || hostImage?.resourceRef;
    if (doc.kind==='image-session' && !ref) return;
    current.noteExplorerBindAttempt={leafId:leaf.id,docId:leaf.docId};
    if (!isHostDocument(doc) && (!ref || !provider || provider==='copal')) {
      workspace.left.copalWorkspacePinned=true;
      workspace.left.copalFolderRoot=String(doc.name || '').split('/').slice(0,-1).filter(Boolean);
      workspace.left.tab='files';
      revealInExplorer(doc,workspace);
      persist(true);
      return;
    }
    if (!ref) return;
    const scope=currentScope(current);
    const attempt=current.noteExplorerBindAttempt={leafId:leaf.id,docId:leaf.docId,workspace,pending:true};
    const valid=()=>current===context() && currentScope(current)===scope && current.noteWorkspace===workspace
      && current.noteExplorerBindAttempt===attempt && findWorkspaceLeaf(workspace,leaf.id)?.docId===doc.id && !explorerBinding(workspace);
    void Promise.all([
      hostTextParents.get(doc) || filesFacadeClient.reveal(ref),
      isHostDocument(doc) || provider==='host' ? filesFacadeClient.workspaces().catch(()=>null) : null,
    ]).then(async ([revealed,catalog])=>{
      if (!valid() || !revealed) return;
      const bindings=new Map((catalog?.entries || [])
        .filter(item=>item.availability==='available' && item.workspace?.id && item.resource?.id)
        .map(item=>[item.resource.id,item.workspace.id]));
      const registered=(revealed.ancestors || []).findLast(folder=>bindings.has(folder.id));
      if (registered) {
        const root=normalizeAuthorizedResource(registered,{purpose:'folder',...pickerScope()});
        if (await loadEditorResourceFolder(workspace,root,{pinOnOpen:valid,pinWorkspaceId:bindings.get(registered.id)})) return;
      }
      if (!valid() || !revealed.parent || isHostLocationsRoot(revealed.parent)) return;
      const parent=normalizeAuthorizedResource(revealed.parent,{purpose:'folder',...pickerScope()});
      if (parent.capabilities.children===true) {
        const hostFolderTrail = parent.provider === 'host' ? (revealed.ancestors || [])
          .filter(row => row.kind === 'folder').map(({id,name}) => ({id,name})) : null;
        await loadEditorResourceFolder(workspace,{...parent,hostFolderTrail},{pinOnOpen:valid});
      }
    }).catch(()=>{}).finally(()=>{attempt.pending=false;});
  }

  function revealInExplorer(doc, workspace = ensureWorkspace()) {
    if (isHostDocument(doc)) {
      const ref=doc.resourceRef || doc.resource?.locator?.opaqueRef;
      if (workspace.left.folderWorkspaceRoot) void context()?.noteFilesExplorer?.reveal(ref);
      return;
    }
    const parts = String(doc?.name || '').split('/').slice(0, -1);
    for (let index = 1; index <= parts.length; index += 1) {
      const path = parts.slice(0, index).join('/');
      if (!workspace.left.expanded.includes(path)) workspace.left.expanded.push(path);
    }
  }

  function disposeLeaf(leafId) {
    const current = context();
    const cache = current?.noteLeafViews?.get(leafId);
    if (!cache) return;
    if (cache.imageId) {
      const image=current.noteImages?.get(cache.imageId), view=image?.views?.get(cache.imageViewId);
      image?.readyViews?.get(cache.imageViewId)?.reject(new DOMException('The target image view was closed.','AbortError')); image?.readyViews?.delete(cache.imageViewId);
      view?.runtime?.retireView?.(); view?.lifetime?.dispose(); if (view) image.views.delete(cache.imageViewId);
      const siblings=workspaceLeaves(current.noteWorkspace).some(leaf=>leaf.docId===cache.imageId);
      if (!siblings) { if (image) retireImage(current,cache.imageId,image); current.noteImages?.delete(cache.imageId); const index=state.docs.findIndex(doc=>doc.id===cache.imageId); if(index>=0) state.docs.splice(index,1); }
    }
    disposeMediaLeaf(cache);
    cache.graphicalMedia?.dispose();cache.graphicalMedia=null;
    cache.inlineReading?.dispose(); cache.inlineReading = null;
    cache.inlinePreview?.dispose(); cache.inlinePreview = null;
    if (cache.readingFrame != null) cancelAnimationFrame(cache.readingFrame);
    cache.readingFrame = null; cache.readingPending = null;
    disposeSheet(cache);

    disposeRawEditor(cache);
    current.noteLeafViews.delete(leafId);
    pruneSessionHistory();
  }

  function disposeSheet(cache) {
    if (!cache) return;
    cache.sheetCleanup?.(); cache.sheetCleanup = null; cache.sheetController = null;
    cache.sheetBufferUnsubscribe?.(); cache.sheetBufferUnsubscribe = null; cache.sheetBuffer = null;
    cache.sheetBufferCreationUnsubscribe?.(); cache.sheetBufferCreationUnsubscribe = null;
    cache.sheetBufferCreationDocId = null;
    if (cache.sheetBufferRefreshTimer) { clearTimeout(cache.sheetBufferRefreshTimer); cache.sheetBufferRefreshTimer = null; }
    cache.sheetResourceKey = null;
  }

  function disposeRawEditor(cache) {
    if (!cache) return;
    cache.htmlVisualPanel?.dispose(); cache.htmlVisualPanel = null; cache.htmlVisualRoot = null;
    cache.visualSourcePanel?.dispose(); cache.visualSourcePanel = null; cache.visualSourceRoot = null;
    cache.contextMenuDispose?.(); cache.contextMenuDispose = null;
    cache.inlineReading?.dispose(); cache.inlineReading = null;
    cache.inlinePreview?.dispose(); cache.inlinePreview = null;
    if (cache.previewFrame != null) cancelAnimationFrame(cache.previewFrame);
    cache.previewFrame = null; cache.previewPending = null;
    if (cache.editor) {
      cache.editor.destroy?.();
      state.noteEditors.delete(cache.editor);
    }
    cache.attachmentInputWired = false;
    cache.editor = null; cache.editorWrap = null; cache.host = null; cache.preview = null; cache.reading = null;
  }

  function publishRawBaseDefinition(doc, value) {
    if (doc?.kind !== 'base') return;
    const current = context();
    const resourceKey = doc.resource?.key || doc.resourceKey || { provider:'copal', accountId:String(state.accountId || ''), workspaceId:String(state.workspace || ''), resourceId:String(doc.id) };
    current.baseDefinitionStores ||= new Map();
    const key = JSON.stringify(resourceKey);
    let store = current.baseDefinitionStores.get(key);
    if (!store) {
      const listeners = new Set();
      store = { value:state.baseDefinition || {}, revision:null, authoritativeLocal:null, listeners, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, set(next, revision = null) { this.value = next; if (revision != null) this.revision = revision; this.authoritativeLocal = null; for (const listener of [...listeners]) listener(next, revision); }, publishLocal(next, revision, scope) { this.value = next; this.revision = revision; this.authoritativeLocal = { definition:next, revision, scope, source:'raw-editor' }; for (const listener of [...listeners]) listener(next, revision); } };
      current.baseDefinitionStores.set(key, store);
    }
    const draft = current.noteDrafts?.get(doc.id); const buffer = current.noteBuffers?.get(doc.id);
    const snapshot = getDraftSnapshot(doc.id);
    const revision = snapshot?.localRevision ?? buffer?.localRevision ?? draft?.localRevision;
    if (!Number.isSafeInteger(Number(revision)) || typeof store.publishLocal !== 'function') return;
    // The Base source is YAML or JSON and its canonical parser is server
    // owned. Publish only an explicit local revision barrier here; the next
    // typed preview supplies the parsed definition or a useful parse error.
    store.publishLocal(store.value || state.baseDefinition || {}, Number(revision), bufferScope(current));
  }

  function openBaseSource(row) {
    const rowResourceKey = row?.resourceKey || row?.resource?.key || null;
    const candidates = documents();
    // A projected row's opaque key is authoritative. If it cannot be matched
    // to a currently authorized document, fail closed instead of opening a
    // different document that happens to share a stale id.
    let source = null;
    if (rowResourceKey) {
      source = candidates.find((doc) => sameResourceKey(doc.resource?.key || doc.resourceKey, rowResourceKey)) || null;
      if (!source) {
        context()?.window?.setStatus('The Base row source is no longer authorized. Refresh the sheet and try again.', true);
        return false;
      }
      if (row.documentId != null && String(source.id) !== String(row.documentId)) {
        context()?.window?.setStatus('The Base row source identity changed. Refresh the sheet and try again.', true);
        return false;
      }
    } else if (row?.documentId != null) {
      source = candidates.find((doc) => String(doc.id) === String(row.documentId)) || null;
      if (!source) {
        context()?.window?.setStatus('The Base row source is unavailable. Refresh the sheet and try again.', true);
        return false;
      }
    }
    if (!source || typeof openOtherView !== 'function') {
      context()?.window?.setStatus('The Base row source could not be opened.', true);
      return false;
    }
    openOtherView(source.id, 'notes');
    return true;
  }

  async function invalidateBaseLeaves(documentId = null) {
    const current = context();
    if (!current) return 0;
    const token = documentId == null ? null : String(documentId);
    const refreshes = [];
    for (const cache of current.noteLeafViews?.values() || []) {
      const controller = cache.sheetController;
      if (!controller) continue;
      const controllerState = controller.getState?.() || {};
      const rows = controllerState.rows || [];
      const baseMatch = token == null || String(cache.docId) === token;
      const rowMatch = token != null && rows.some((row) => String(row.documentId ?? '') === token || String(row.resourceKey?.resourceId ?? '') === token);
      if (!baseMatch && !rowMatch) continue;
      controller.invalidateQueries?.();
      refreshes.push(controller.refresh('watch'));
    }
    await Promise.allSettled(refreshes);
    return refreshes.length;
  }

  // Shared source mutation entry point for Base commands and other projected
  // views. It joins the resource buffer before flushing, so a command applied
  // while another write is in flight composes with the newest local envelope.
  function queueDocumentSave(doc, value, { flush = false, snapshot = null, baseRevision = null } = {}) {
    queueSave(doc, value, {
      baseRevision:baseRevision ?? snapshot?.expectedRevision?.value,
      rebase:snapshot,
    });
    return flush ? saveDraft(doc.id, { returnReceipt:true }) : { outcome:'queued', localRevision:context()?.noteBuffers?.get(doc.id)?.localRevision, snapshot:getDraftSnapshot(doc.id) };
  }

  function queueSave(doc, value, options = {}) {
    const current = context();
    if (!current) return;
    bindSharedDocumentState(current);
    // Wiki can be the first Copal view opened. Its editor shares the Notes
    // draft queue, so initialize the queue maps even when Notes has not yet
    // mounted its workspace shell.
    current.noteLeafViews ||= new Map();
    current.noteDrafts ||= new Map();
    current.noteSaveRuns ||= new Map();
    current.noteRevisionCounters ||= new Map();
    current.noteBuffers ||= new Map();
    current.noteBufferCreationListeners ||= new Map();
    current.noteAcceptedEnvelopes ||= new Map();
    const existing = current.noteDrafts.get(doc.id);
    const previousDraft = existing || null;
    const indexed = state.docs.find((item) => item.id === doc.id) || doc;
    const localRevision = Math.max(existing?.localRevision || 0, current.noteRevisionCounters.get(doc.id) || 0) + 1;
    current.noteRevisionCounters.set(doc.id, localRevision);
    const envelope = cloneEnvelope({
      text:value,
      ...(doc.sourceMetadata ? { metadata:doc.sourceMetadata } : {}),
      properties:doc.properties == null ? undefined : doc.properties,
      relations:doc.relations == null ? undefined : doc.relations,
      ...(doc.extensions == null ? {} : { extensions:doc.extensions }),
    });
    const scopeObject = bufferScope(current);
    const scope = currentScope(current);
    current.noteDrafts.set(doc.id, {
      doc:indexed, value, envelope, savedEvidence:existing?.savedEvidence || [], base:options.baseRevision || existing?.base || indexed.head, sheet:options.sheet === true,
      localRevision, actionId:createSaveActionId(`document-${doc.id}`), resourceKey:doc.resource?.key || doc.resourceKey || null, scope, scopeObject,
    });
    try {
      const buffer = sourceEditBuffer(doc, envelope);
      if (buffer) {
        if (options.rebase) {
          const rebasedRevision = options.rebase.expectedRevision;
          if (!Number.isSafeInteger(Number(options.rebase.localRevision)) || !buffer.retryAtRevision(Number(options.rebase.localRevision), rebasedRevision)) {
            throw new Error('The reviewed version is no longer current; compare it again before saving over it.');
          }
        }
        if (isJournalPage(doc)) buffer.journalRecovery = true;
        const conflict = buffer.journalRecovery && buffer.conflict;
        buffer.apply(envelope, { origin:options.origin || 'local', history:options.history !== false, sheet:options.sheet === true });
        if (conflict && buffer.state().dirty) {
          buffer.conflict = conflict;
          buffer.status = 'conflict';
        }
        current.noteBuffers.delete(doc.id); current.noteBuffers.set(doc.id, buffer);
        Object.assign(indexed, cloneEnvelope(envelope));
        buffers.scheduleDraft(buffer);
        if (!buffer.state().dirty) { current.noteDrafts.delete(doc.id); buffers.discardDraft(buffer); }
      }
    } catch (error) {
      // A reviewed/rebased snapshot is an explicit CAS decision. Preserve the
      // prior draft when that decision is stale; silently retaining the newly
      // queued legacy draft would let an unseen remote head be overwritten.
      if (options.rebase) {
        if (previousDraft) current.noteDrafts.set(doc.id, previousDraft);
        else current.noteDrafts.delete(doc.id);
        throw error;
      }
      /* legacy documents continue through the existing notes queue */
    }
    const buffer = current.noteBuffers.get(doc.id);
    scheduleJournalSave(doc, buffer);
    setLeafSaveState(doc.id, buffer?.state().status === 'conflict' ? 'conflict' : current.noteDrafts.has(doc.id) ? 'unsaved' : 'saved');
  }

  // Public source transaction seam for projections such as Mind.  It captures
  // the current draft envelope and its CAS base, then enters the same buffer
  // history/autosave path used by CodeMirror and Wiki textareas.
  function applyDocumentTransaction(doc, transform, { origin = 'projection', expectedLocalRevision = null, expectedSource = null } = {}) {
    if (!doc || typeof transform !== 'function') return { outcome:'failed', message:'A document and source transaction are required' };
    if (doc.readOnly === true || doc.builtin === true || doc.note_error || doc.rawPreserved === true) return { outcome:'failed', message:'This source is read-only until it is recovered or converted' };
    const snapshot = getDraftSnapshot(doc.id);
    const source = String(snapshot?.envelope?.text ?? doc.text ?? '');
    const currentRevision = context()?.noteBuffers?.get(doc.id)?.localRevision ?? snapshot?.localRevision ?? 0;
    if (expectedLocalRevision != null && Number(expectedLocalRevision) !== currentRevision || expectedSource != null && expectedSource !== source) return { outcome:'failed', message:'The document changed; retry this edit.' };
    const next = transform(source);
    if (typeof next !== 'string') return { outcome:'failed', message:'Source transaction must return text' };
    if (next === source) return { outcome:'unchanged', source, snapshot };
    queueSave(doc, next, { origin });
    doc.text = next;
    syncDocumentEditors(doc.id, next);
    setLeafSaveState(doc.id, 'unsaved');
    const transactionId = `notes-tx-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return { outcome:'queued', source, content:next, snapshot, origin, transactionId };
  }

  function syncDocumentEditors(docId, value, source = null, changes = null, mirror = true, preserveView = false) {
    if (mirror) onSourceChanged?.(docId, value, changes);
    for (const cache of context()?.noteLeafViews?.values() || []) {
      if (cache.docId !== docId || cache.editor === source) continue;
      cache.htmlVisualPanel?.invalidate();
      if (changes && cache.editor?.applyChanges) cache.editor.applyChanges(changes);
      else if (preserveView) replaceEditorTextPreservingView(cache.editor,value);
      else cache.editor?.setValue(value);
      const liveDoc = workspaceDocuments().find((doc) => doc.id === docId) || null;
      if (cache.reading?.isConnected) scheduleReading(cache, liveDoc, value);
      if (cache.preview && !cache.preview.hidden) {
        if (liveDoc) updatePreview(cache, liveDoc, value);
      }
    }
  }

  function scheduleReading(cache, doc, value) {
    cache.readingPending = { doc, value };
    if (cache.readingFrame != null) return;
    cache.readingFrame = requestAnimationFrame(() => {
      cache.readingFrame = null;
      const pending = cache.readingPending; cache.readingPending = null;
      if (!pending || !cache.reading?.isConnected) return;
      cache.reading.replaceChildren(renderMarkdown(pending.value, new Set([cache.docId]), pending.doc));
      applyCompletedVisibility(cache.reading);
      if (pending.doc) wireInteractiveTables(cache.reading, pending.value, pending.doc, cache);
    });
  }

  function receiveDocumentSource(docId, value, changes = null) {
    syncDocumentEditors(docId, value, null, changes, false);
    const current = context();
    if (current) current.noteShellCache = null;
    const buffer = current?.noteBuffers?.get(docId);
    setLeafSaveState(docId, buffer?.state()?.dirty || current?.noteDrafts?.has(docId) ? 'unsaved' : 'saved');
  }

  function applyDocumentSource(doc, content, selection = null) {
    const current = context();
    const leaf = workspaceLeaves(ensureWorkspace()).find((item) => item.docId === doc.id && current.noteLeafViews.get(item.id)?.editor);
    const editor = leaf ? current.noteLeafViews.get(leaf.id)?.editor : null;
    current.noteRenderVersion = (current.noteRenderVersion || 0) + 1;
    doc.text = content;
    if (editor) editor.applyValue(content, selection || editor.getSelection());
    else queueSave(doc, content);
    syncDocumentEditors(doc.id, content, editor);
  }

  function setLeafSaveState(docId, value, mirror = true) {
    if (mirror) onSaveStateChanged?.(docId, value);
    for (const cache of context()?.noteLeafViews?.values() || []) {
      if (cache.docId !== docId) continue;
      cache.saveState = value;
      const indicator = context()?.window?.root.querySelector(`.copal-note-tab[data-leaf-id="${CSS.escape(cache.leaf?.id || '')}"] .copal-note-tab-state`);
      if (indicator) {
        const label = value === 'saved' ? 'Saved' : value === 'saving' ? 'Saving…' : value === 'conflict' ? 'Conflict' : value === 'error' ? 'Save failed' : 'Unsaved changes';
        indicator.textContent = value === 'saved' ? '' : value === 'saving' ? '◌' : '●';
        indicator.title = label; indicator.setAttribute('aria-label', label);
      }
      updateLeafStatus(cache);
    }
  }

  async function offerRecovery(doc, resource, options, scope, offers) {
    const current = context();
    const canRecover = () => context() === current && sameSaveScope(scope, bufferScope(current)) &&
      !current.noteDrafts?.has(doc.id) && !current.noteBuffers?.get(doc.id)?.state().dirty;
    for (const [index, offer] of offers.entries()) {
      if (!canRecover()) return;
      const preview = String(offer.snapshot.envelope?.text || '').slice(0, 160);
      const detail = offers.length > 1 ? ` (${index + 1}/${offers.length})\n${preview}` : '';
      const choice = await styledConfirm(`An unsaved draft of ${doc.name} is available. Restoring it does not save the document. Undo history from the previous browser session is unavailable.${detail}`, { title:'Recover unsaved draft', confirmText:'Restore draft', alternateText:'Discard draft', cancelText:'Later' });
      if (!canRecover()) return;
      if (choice === false) continue;
      const buffer = buffers.recoverDraft(resource, { ...options, consumer:'wiki', wikiOffer:offer });
      if (!buffer) continue;
      if (choice === 'alternate') {
        if (!buffers.discardDraft(buffer)) { current.window?.setStatus('Recovery storage could not be cleared. Draft discard is pending; retry recovery.', true); current.noteRecoveryChoices.delete(doc.id); return; }
        buffer.resolveExternal(options.envelope, resource.revision, { force:true }); buffer.discard();
      } else {
        current.noteBuffers.set(doc.id, buffer);
        publishBufferDraft(doc.id, buffer);
        if (buffer.state().status === 'conflict') current.window?.setStatus('Recovered draft. The saved document changed; compare before saving.', true);
      }
      current.noteRenderVersion = Number(current.noteRenderVersion || 0) + 1;
      render();
      if (choice !== 'alternate') return;
    }
  }

  async function renewHostTextHandle(snapshot, options, owner) {
    const left = owner?.noteWorkspace?.left;
    const origin = await hostTextParents.get(options.document);
    const trail = origin?.ancestors?.filter(row => row.kind === 'folder').map(({id, name}) => ({id, name}));
    const folder = origin?.parent?.provider === 'host'
      ? {provider:'host', resourceId:origin.parent.id, hostFolderTrail:trail}
      : left?.resourceRoot || left?.folderWorkspaceRoot;
    if (folder?.provider !== 'host') return null;
    const locator = savedHostRelativePath(folder);
    const parent = left?.folderWorkspaceId && locator.present
      ? (await filesFacadeClient.workspaceResource(left.folderWorkspaceId, locator.path)).resource
      : await resolveEditorHostFolder(filesFacadeClient, folder, folder.hostFolderTrail || left?.folderWorkspaceRoot?.hostFolderTrail);
    if (!parent?.ref || parent.id !== folder.resourceId) return null;
    let cursor = null;
    do {
      const page = await filesFacadeClient.children(parent.ref, {query:options.document.name, limit:100, cursor});
      const row = page.entries.find(entry => entry.provider === 'host' && entry.kind === 'file' && entry.id === snapshot.key.resourceId);
      if (row) {
        const opened = await filesFacadeClient.openResource(row.ref, {expectedRevision:snapshot.expectedRevision});
        const handle = normalizeResourceHandle(opened.payload.resource);
        return handle.capabilities.edit && sameResourceKey(handle.key, snapshot.key) &&
          handle.revision.kind === snapshot.expectedRevision.kind && handle.revision.value === snapshot.expectedRevision.value ? handle : null;
      }
      cursor = page.next_cursor;
    } while (cursor);
    return null;
  }

  async function saveHostBuffer(snapshot, options) {
    const owner = context();
    let receipt = await saveResource(snapshot, options);
    if (receipt?.code === 'resource_ref_stale' && receipt.uncertain === false) {
      const unavailable = {outcome:'failed', uncertain:false, message:'File access expired. Use File → Save as… to keep your edits in a new file.'};
      let fresh;
      try { fresh = await renewHostTextHandle(snapshot, options, owner); }
      catch { return unavailable; }
      if (!fresh || owner !== context() || !sameSaveScope(options.scope, bufferScope(owner)) ||
          options.document.resource !== options.resource) return unavailable;
      options.document.resource = fresh;
      options.document.resourceRef = fresh.locator.opaqueRef;
      const buffer = owner.noteBuffers?.get(options.document.id);
      if (buffer) buffer.handle = fresh;
      receipt = await saveResource(snapshot, {...options, resource:fresh});
    }
    if (!receipt?.snapshot?.envelope) return receipt;
    const envelope = cloneEnvelope(receipt.snapshot.envelope);
    // Host receipts describe the provider representation alongside text and
    // byte metadata. Representation belongs to the ResourceHandle; it is not
    // an editable envelope field and must not manufacture a dirty save point.
    if (!Object.hasOwn(snapshot.envelope || {}, 'representation')) delete envelope.representation;
    return { ...receipt, snapshot:{ ...receipt.snapshot, envelope } };
  }

  function transitionRevision(current, id) {
    const buffer = current?.noteBuffers?.get(id);
    return `${workbenchLocalRevision(current, id)}:${buffer?.pendingEditRevision || 0}`;
  }

  function isOpenHostText(doc) {
    return doc?.resource?.key?.provider === 'host' && ['text','markdown'].includes(doc.kind) &&
      doc.resource.locator?.opaqueRef && doc.resource.revision?.kind === 'hostFingerprint';
  }

  function editorCompositionActive(owner, docId) {
    return [...(owner.noteLeafViews?.values() || [])].some(cache=>cache.docId === docId &&
      (cache.editor?.view?.composing || cache.editor?.view?.compositionStarted));
  }

  function updateHostFileNotice(owner, id, notice) {
    const notices=owner.noteHostNotices ||= new Map();
    if (notice) notices.set(id,notice);
    else notices.delete(id);
    for (const cache of owner.noteLeafViews?.values() || []) if (cache.docId === id) updateLeafStatus(cache);
  }

  function showHostFileComparison(owner, doc, notice) {
    const scope=currentScope(owner), source=sourceValue(doc);
    const current=()=>context() === owner && currentScope(owner) === scope && owner.noteHostNotices?.get(doc.id) === notice &&
      workspaceLeaves(owner.noteWorkspace).some(leaf=>leaf.docId === doc.id) && sourceValue(doc) === source;
    if (!current()) return;
    const preview=text=>String(text).length > 24000 ? String(text).slice(0,24000)+'\n…' : String(text);
    const dialog=h('dialog',{class:'copal-dialog'},h('h2',{text:'Compare with disk'}),
      h('p',{text:`Disk revision ${notice.revision.value}`}),
      h('h3',{text:'Current Editor text'}),h('pre',{text:preview(source)}),
      h('h3',{text:'Disk text at the observed revision'}),h('pre',{text:preview(notice.text)}),
      h('footer',{class:'copal-dialog-actions'},
        commandButton('Reload latest from disk',()=>{if (current()) void reloadDocument(doc.id); dialog.close();}),
        commandButton('Keep edits',()=>dialog.close())));
    wireDialog(dialog); document.body.append(dialog); dialog.showModal();
  }

  function syncHostFileWatch(owner, workspace, docs, visibleLeaves) {
    if (!editorConsumer) return;
    const scope=currentScope(owner), generation=state.filesGeneration;
    if (!scope) return;
    const workspaceFiles=new Set(workspaceLeaves(workspace).map(leaf=>leaf.docId));
    const visibleFiles=new Set(visibleLeaves.map(leaf=>leaf.docId));
    const targets=docs.filter(doc=>visibleFiles.has(doc.id) && isOpenHostText(doc))
      .map(doc=>({id:doc.id,resourceId:doc.resource.key.resourceId,ref:doc.resource.locator.opaqueRef}));
    for (const id of owner.noteHostNotices?.keys() || []) if (!workspaceFiles.has(id)) owner.noteHostNotices.delete(id);
    if (!targets.length) {
      owner.noteHostFileWatch?.dispose();
      owner.noteHostFileWatch = null;
      return;
    }
    let watch=owner.noteHostFileWatch;
    if (!watch || watch.scope !== scope || watch.generation !== generation) {
      watch?.dispose();
      const listener=new AbortController();
      const isCurrent=()=>context() === owner && currentScope(owner) === scope && state.filesGeneration === generation &&
        Boolean(owner.noteWorkspace) && !listener.signal.aborted;
      const locate=entry=>state.docs.find(doc=>doc.id === entry.id && isOpenHostText(doc) && doc.resource.key.resourceId === entry.resourceId);
      const sameRevision=(left,right)=>Boolean(left && right && left.kind === right.kind && left.value === right.value);
      const localWork=(doc,buffer)=>Boolean(owner.noteDrafts?.has(doc.id) || buffer?.state().dirty || buffer?.recoveryError ||
        editorCompositionActive(owner,doc.id));
      const unavailable=(entry,stage)=>{
        if (!locate(entry)) return;
        const existing=owner.noteHostNotices?.get(entry.id);
        if (stage === 'watch' && existing) return;
        if (stage === 'read' && existing?.state === 'conflict') {
          updateHostFileNotice(owner,entry.id,{...existing,currentUnavailable:true});
          return;
        }
        updateHostFileNotice(owner,entry.id,{state:stage === 'watch' ? 'watch-unavailable' : 'resource-unavailable'});
      };
      const reconcile=async(entry,entryCurrent)=>{
        const doc=locate(entry);
        if (!doc) return;
        const key=doc.resource.key, signal=entry.controller.signal;
        const current=()=>entryCurrent() && locate(entry) === doc && sameResourceKey(doc.resource.key,key) &&
          workspaceLeaves(owner.noteWorkspace).some(leaf=>leaf.docId === doc.id);
        const pendingSave=()=>owner.noteSaveRuns?.get(doc.id) || owner.noteBuffers?.get(doc.id)?.drainPromise;
        const pending=pendingSave();
        if (pending) { await Promise.resolve(pending).catch(()=>{}); if (!current()) return; }
        const originalBuffer=owner.noteBuffers?.get(doc.id);
        const originalRevision=workbenchLocalRevision(owner,doc.id);
        const baseRevision=originalBuffer?.handle.revision || doc.resource.revision;
        const hadLocalWork=localWork(doc,originalBuffer), initialText=sourceValue(doc);
        const stat=await filesFacadeClient.stat(entry.ref,{signal});
        if (!current()) return;
        const row=stat?.resource || stat;
        if (row?.provider !== 'host' || row.id !== key.resourceId || !row.ref ||
            row.revision?.kind !== 'hostFingerprint') throw new Error('Original file identity is unavailable.');
        const remoteRevision=row.revision;
        const acceptedRevision=()=>owner.noteBuffers?.get(doc.id)?.handle.revision || doc.resource.revision;
        if (sameRevision(remoteRevision,acceptedRevision())) {
          if (['conflict','resource-unavailable'].includes(owner.noteHostNotices?.get(doc.id)?.state)) updateHostFileNotice(owner,doc.id,null);
          return;
        }
        if (!sameRevision(baseRevision,acceptedRevision())) { watch.manual(doc.id); return; }
        const opened=await filesFacadeClient.openResource(row.ref,{expectedRevision:remoteRevision,signal});
        if (!current()) return;
        const next=normalizeResourceHandle(opened?.payload?.resource);
        const text=opened?.payload?.text ?? opened?.payload?.content;
        if (!sameResourceKey(next.key,key) || !sameRevision(next.revision,remoteRevision) ||
            next.representation !== doc.resource.representation || typeof text !== 'string') throw new Error('Exact saved text is unavailable.');
        const waiting=pendingSave();
        if (waiting) { await Promise.resolve(waiting).catch(()=>{}); if (current()) watch.manual(doc.id); return; }
        if (!sameRevision(baseRevision,acceptedRevision())) { watch.manual(doc.id); return; }
        const buffer=owner.noteBuffers?.get(doc.id);
        const envelope=cloneEnvelope({...buffer?.acceptedEnvelope,...(next.metadata ? {metadata:next.metadata} : {}),text});
        if (hadLocalWork || originalBuffer !== buffer || originalRevision !== workbenchLocalRevision(owner,doc.id) ||
            initialText !== sourceValue(doc) || localWork(doc,buffer)) {
          const previous=owner.noteHostNotices?.get(doc.id);
          if (previous?.state === 'conflict' && !previous.currentUnavailable &&
              sameRevision(previous.revision,next.revision) && previous.text === text && (!buffer || buffer.state().status === 'conflict')) return;
          if (buffer?.state().dirty && !buffer.running && !buffer.drainPromise) buffer.resolveExternal(envelope,next.revision);
          setLeafSaveState(doc.id,'conflict');
          updateHostFileNotice(owner,doc.id,{state:'conflict',revision:next.revision,text});
          return;
        }
        const range=changedTextRange(sourceValue(doc),text);
        if (buffer && !buffer.resolveExternal(envelope,next.revision)) return;
        if (buffer) buffer.handle=next;
        doc.resource=next;
        doc.resourceRef=next.locator.opaqueRef;
        doc.sourceMetadata=next.metadata || null;
        doc.resourceSnapshot=snapshotEnvelope({key,expectedRevision:next.revision,envelope});
        doc.text=text;
        owner.noteAcceptedEnvelopes.set(doc.id,cloneEnvelope(envelope));
        syncDocumentEditors(doc.id,text,null,null,true,true);
        setLeafSaveState(doc.id,'saved');
        updateHostFileNotice(owner,doc.id,{state:'refreshed',range});
      };
      const registry=createHostFileWatch({client:filesFacadeClient,isCurrent,reconcile,unavailable});
      watch=owner.noteHostFileWatch={...registry,scope,generation,dispose() {listener.abort(); registry.dispose();}};
      window.addEventListener('online',()=>registry.reconcileAll({reconnect:true}),{signal:listener.signal});
      window.addEventListener('focus',()=>registry.reconcileAll({reconnect:true}),{signal:listener.signal});
      window.addEventListener('openclank-files-watch-dirty',()=>registry.reconcileAll(),{signal:listener.signal});
      window.addEventListener('openclank-files-resource-mutated',event=>{
        if (event.detail?.resource?.provider === 'host') registry.reconcileAll();
      },{signal:listener.signal});
    }
    watch.sync(targets);
  }

  function canRefreshJournal(docId) {
    const current = context(), buffer = current?.noteBuffers?.get(docId);
    return Boolean(current) && !current.noteDrafts?.has(docId) && !buffer?.state().dirty && !buffer?.running
      && !buffer?.drainPromise && !buffer?.recoveryError && !buffer?.uncertainSave && !editorCompositionActive(current, docId);
  }

  function refreshJournalHead(id, head) {
    const doc = workspaceDocuments().find(item => item.id === id);
    if (head && doc && doc.head !== head && canRefreshJournal(id)) {
      return reloadDocument(id, { onlyClean:true });
    }
  }

  async function reloadDocument(docId, { onlyClean = false } = {}) {
    const current = context(), scope = currentScope(current);
    const doc = workspaceDocuments().find(item => item.id === docId);
    if (!doc || editorCompositionActive(current,docId)) {
      if (doc) current.window?.setStatus('Finish entering text before reloading the file.',true);
      return false;
    }
    const active=()=>context() === current && scope === currentScope(current) && !editorCompositionActive(current,docId) &&
      workspaceDocuments().some(candidate=>candidate === doc);
    if (onlyClean ? !canRefreshJournal(docId) : !await resolveDirtyDocuments([docId], { force:true, title:'Reload saved document' })) return false;
    if (!active()) return false;
    const revision = transitionRevision(current, docId);
    try {
      let envelope, providerRevision, fresh = null, handle = null;
      if (isHostDocument(doc)) {
        const ref = doc.resource?.locator?.opaqueRef || doc.resourceRef;
        const opened = await filesFacadeClient.openResource(ref), payload = opened.payload || {};
        handle = normalizeResourceHandle(payload.resource);
        if (!sameResourceKey(handle.key, doc.resource.key)) throw new Error('The reload resource changed.');
        envelope = cloneEnvelope({ text:String(payload.text ?? payload.content ?? ''), ...(handle.metadata ? { metadata:handle.metadata } : {}) }); providerRevision = handle.revision;
      } else {
        fresh = await api(`/documents/${encodeURIComponent(docId)}`);
        if (!fresh?.head || fresh.id !== docId) throw new Error('Saved document could not be verified.');
        envelope = cloneEnvelope({ text:String(fresh.text ?? ''), properties:fresh.properties, relations:fresh.relations, ...(fresh.extensions == null ? {} : { extensions:fresh.extensions }) }); providerRevision = { kind:'copalHead', value:fresh.head };
      }
      if (!active() || revision !== transitionRevision(current, docId) || current.noteDrafts.has(docId)) return false;
      const buffer=current.noteBuffers.get(docId);
      if (buffer?.state().dirty || buffer?.running || buffer?.drainPromise) return false;
      if (buffer && !buffer.resolveExternal(envelope,providerRevision,{force:false})) return false;
      if (fresh) Object.assign(doc,fresh);
      if (handle) {
        doc.resource=handle;
        doc.resourceRef=handle.locator.opaqueRef;
        doc.sourceMetadata=handle.metadata || null;
        doc.resourceSnapshot=snapshotEnvelope({key:handle.key,expectedRevision:providerRevision,envelope});
        if (buffer) buffer.handle=handle;
      }
      Object.assign(doc,cloneEnvelope(envelope));
      current.noteAcceptedEnvelopes.set(docId, cloneEnvelope(envelope)); syncDocumentEditors(docId, envelope.text,null,null,true,true); setLeafSaveState(docId, 'saved');
      if (isHostDocument(doc)) updateHostFileNotice(current,docId,null);
      current.window?.setStatus('Reloaded saved document.'); return true;
    } catch (error) { current.window?.setStatus(error.message || 'Reload failed; the document remains open.', true); return false; }
  }

  function destroy() {
    detachSaveStatus(context());
    persistRecovery();
    const current = context();
    retireImages(current);
    if (current) {
      current.noteShellCache = null;
      void current.noteFilesTabs?.suspend();
      disposeEditorFiles(current);
      current.noteWorkbenchMenu?.dispose(); current.noteWorkbenchMenu = null;
      current.noteWorkbenchMountToken = null;
      current.noteWorkbenchDispose?.(); current.noteWorkbenchDispose = null; current.noteWorkbenchHost = null;
      current.noteGraphPolicyAbort?.abort();current.noteGraphPolicyAbort=null;
    }
    for (const leafId of [...(current?.noteLeafViews?.keys() || [])]) disposeLeaf(leafId);
    if (current?.noteKeyHandler) current.window.root.removeEventListener('keydown', current.noteKeyHandler);
    if (current) {
      current.noteJournalPagingObserver?.disconnect(); current.noteJournalPagingObserver = null;
    current.noteShellScope?.dispose(); current.noteShellScope = null;
      current.noteDrawer = null;
      current.noteDrawerRelease?.(); current.noteDrawerRelease = null;
      current.noteResourceRequestController?.abort?.(); current.noteResourceRequestController = null;
      current.noteResourceRootValidationController?.abort?.(); current.noteResourceRootValidationController = null;
      clearTimeout(current.noteResourceSearchTimer); current.noteResourceSearchTimer = null;
      current.noteResourceNavigation?.dispose?.(); current.noteResourceNavigation = null; current.noteResourceNavigationScope = null;
    }
    clearTimeout(persistTimer);
    persist(true);
    if (!getSharedDocumentState && globalThis.__openClankOpenResourceHandle === resourceOpener) globalThis.__openClankOpenResourceHandle = previousResourceOpener;
  }

  function getDraftSnapshot(docId) {
    const current = context();
    bindSharedDocumentState(current);
    const buffer = current?.noteBuffers?.get(docId);
    if (buffer?.state?.().dirty) return cloneEnvelope(buffer.snapshot());
    const draft = current?.noteDrafts?.get(docId);
    return draft ? cloneEnvelope(draft) : null;
  }

  // A clean buffer still owns the latest acknowledged provider head.  Callers
  // that issue a serialized command need that CAS token even after the draft
  // has been acknowledged; the ordinary draft accessor intentionally hides
  // clean buffers so read/preview paths continue to use indexed documents.
  function getAuthoritativeSnapshot(docId) {
    const current = context();
    bindSharedDocumentState(current);
    const buffer = current?.noteBuffers?.get(docId);
    return buffer ? cloneEnvelope(buffer.snapshot()) : null;
  }

  function rotateResourceRef(docId, resourceRef, nextResource = null) {
    const value = String(resourceRef || '').trim();
    const doc = state.docs.find((item) => item.id === docId);
    if (!value || !doc) return false;
    const normalized = nextResource ? normalizeResourceHandle(nextResource) : null;
    // A rotated opaque ref may update a locator, but it must never retarget a
    // leaf to a different resource key while a save is pending.
    if (normalized && doc.resource?.key && !sameResourceKey(doc.resource.key, normalized.key)) return false;
    doc.resourceRef = value;
    if (normalized) {
      doc.resource = { ...doc.resource, ...normalized, locator:{ ...normalized.locator, opaqueRef:value } };
      doc.resourceKey = normalized.key;
      const current = context();
      const buffer = current?.noteBuffers?.get(docId);
      const draft = current?.noteDrafts?.get(docId);
      const dirty = !!buffer?.state?.().dirty || !!draft;
      if (buffer) {
        // A Files rename/move rotates the opaque locator, but the follow-up
        // openResource response may carry a newer head than this dirty draft
        // has seen. Keep the dirty CAS base until an authoritative envelope
        // comparison or save acknowledgement advances it; rebasing here could
        // authorize overwriting an unseen remote edit.
        buffer.handle = {
          ...buffer.handle, ...normalized,
          ...(dirty ? { revision:buffer.handle.revision } : {}),
          locator:{ ...normalized.locator, opaqueRef:value },
        };
      }
      if (draft && !dirty && normalized.revision?.kind === 'copalHead') draft.base = normalized.revision.value;
    } else if (doc.resource) {
      doc.resource = { ...doc.resource, locator:{ ...doc.resource.locator, opaqueRef:value } };
    }
    const timer = state.saveTimers?.get(docId);
    if (timer) { clearTimeout(timer); state.saveTimers.delete(docId); }
    doc.savePolicy = 'explicit';
    return true;
  }

  async function retrySaveAtRevision(docId, localRevision, revision) {
    const current = context();
    const buffer = current?.noteBuffers?.get(docId);
    if (!buffer) return null;
    if (!buffer.retryAtRevision(localRevision, revision)) return false;
    const draft = current.noteDrafts.get(docId);
    if (draft) draft.base = revision.value;
    clearTimeout(state.saveTimers.get(docId)); state.saveTimers.delete(docId);
    buffers.persistDraft(buffer);
    return saveDraft(docId);
  }

  // An uncertain transport result must replay the buffer's immutable pending
  // submission. Do not queue a second local envelope here: the ResourceBuffer
  // keeps the original action id and CAS head for this exact retry.
  async function retryDocumentSave(docId) {
    const buffer = context()?.noteBuffers?.get(docId);
    const shared=state.docs.find(doc=>doc.id===docId)?.sharedText;
    if (shared) {
      if (!buffer?.uncertainSave || !shared.adapter || !shared.isCurrent()) return {outcome:'failed',message:'Original shared status unavailable.'};
      const original=buffer.uncertainSave;
      const result=await shared.adapter.reconcile();
      if (!shared.isCurrent() || !result || !buffer.reconcileVerifiedSave(original,result)) return {outcome:'failed',message:'Original shared status remains unknown.'};
      shared.adapter.finalizeReconciliation(result);
      return result;
    }
    const bufferState = buffer?.state?.();
    const retryState = documentRetryState(docId);
    if (!buffer || !bufferState?.dirty || bufferState.status !== 'error' || !retryState.replayable) {
      return { outcome:'failed', code:'no-pending-replay', message:retryState.message || 'There is no uncertain pending save to replay.' };
    }
    return saveDraft(docId, { returnReceipt:true, snapshot:buffer.uncertainSave || buffer.pending });
  }

  function documentRetryState(docId) {
    const buffer = context()?.noteBuffers?.get(docId);
    const state = buffer?.state?.();
    if (!buffer || !state?.dirty || state.status !== 'error' || !buffer.pending) return { replayable:false, message:'There is no uncertain pending save to replay.' };
    if (buffer.error?.retryable === false || buffer.error?.result?.retryable === false) return { replayable:false, message:buffer.error?.message || 'This save failure requires review before retrying.' };
    return { replayable:true };
  }

  // Sheet conflict resolution is deliberately separate from response-loss
  // replay. The caller has shown the remote envelope and received an explicit
  // user decision to apply its cell intent to that reviewed version.
  async function rebaseDocumentAtRevision(docId, revision, envelope, { sheet = false } = {}) {
    const current = context();
    const buffer = current?.noteBuffers?.get(docId);
    const value = String(revision?.value ?? revision ?? '');
    if (!buffer || !value || buffer.state().status !== 'conflict') {
      return { outcome:'failed', message:'The source conflict is no longer available; compare the latest version again.' };
    }
    const remote = buffer.state().conflict?.remote;
    const remoteHead = String(remote?.head || remote?.revision?.value || '');
    if (remoteHead && remoteHead !== value) {
      return { outcome:'conflict', remote, message:'The source changed again; compare the newest version.' };
    }
    const next = cloneEnvelope(envelope);
    if (!next || typeof next !== 'object') return { outcome:'failed', message:'The reviewed source envelope is unavailable.' };
    const draft = current.noteDrafts?.get(docId);
    clearTimeout(state.saveTimers.get(docId)); state.saveTimers.delete(docId);
    // force=true replaces the conflicted local base with the reviewed remote
    // envelope. The following apply creates one fresh local action at that
    // head; it never overwrites a competing revision implicitly.
    buffer.resolveExternal(next, { kind:'copalHead', value }, { force:true });
    const snapshot = buffer.apply(next, { origin:'sheet-conflict-rebase', history:true, sheet:sheet === true });
    if (draft) {
      draft.base = value; draft.localRevision = snapshot.localRevision; draft.actionId = snapshot.actionId;
      draft.envelope = cloneEnvelope(next); draft.value = String(next.text ?? ''); draft.sheet = sheet === true;
    }
    buffers.persistDraft(buffer);
    return saveDraft(docId, { returnReceipt:true });
  }

  function acceptSavedDocument(docId, content = null, options = {}) {
    const current = context();
    bindSharedDocumentState(current);
    const doc = state.docs.find((item) => item.id === docId);
    const expected = options?.expectedLocalRevision;
    const buffer = current?.noteBuffers?.get(docId);
    const draft = current?.noteDrafts?.get(docId);
    const localRevision = buffer?.localRevision ?? draft?.localRevision ?? 0;
    const authoritative = options?.document && typeof options.document === 'object' ? options.document : doc;
    if (expected !== undefined && Number(expected) !== Number(localRevision)) {
      // A confirmed write of the reviewed version advances the base while
      // preserving any edits made after the comparison was approved.
      if (options.acknowledge === true && buffer && authoritative?.head && buffer.acknowledge(Number(expected), { kind:'copalHead', value:authoritative.head })) {
        if (draft) draft.base = authoritative.head;
        current.noteAcceptedEnvelopes?.set(docId, cloneEnvelope({ text:authoritative.text, properties:authoritative.properties, relations:authoritative.relations }));
        buffers.persistDraft(buffer);
      }
      return false;
    }
    const value = content ?? String((authoritative?.text ?? doc?.text) || '');
    if (buffer && authoritative) {
      buffer.resolveExternal({
        text:value,
        properties:cloneEnvelope(authoritative.properties),
        relations:cloneEnvelope(authoritative.relations),
        ...(authoritative.extensions == null ? {} : { extensions:cloneEnvelope(authoritative.extensions) }),
      }, { kind:'copalHead', value:String(authoritative.head || buffer.handle.revision.value) }, { force:true });
      buffers.discardDraft(buffer);
      current.noteAcceptedEnvelopes?.set(docId, cloneEnvelope(buffer.envelope));
    }
    current?.noteDrafts?.delete(docId);
    if (doc && authoritative) {
      Object.assign(doc, authoritative, { text:value });
      for (const cache of current?.noteLeafViews?.values() || []) if (cache.docId === docId) cache.doc = doc;
    }
    syncDocumentEditors(docId, value);
    setLeafSaveState(docId, 'saved');
    return true;
  }

  /** Overlay a pending complete envelope on a fresh indexed document. */
  function projectDocument(fresh, scope = null) {
    const source = fresh && typeof fresh === 'object' ? fresh : {};
    const current = context();
    if (!current) return source;
    bindSharedDocumentState(current);
    if (scope && !sameSaveScope(scope, bufferScope(current))) return source;
    current.noteAcceptedEnvelopes ||= new Map();
    const authoritative = cloneEnvelope({
      text:source.text, properties:source.properties, relations:source.relations,
      ...(source.extensions == null ? {} : { extensions:source.extensions }),
    });
    current.noteAcceptedEnvelopes.set(source.id, authoritative);
    const draft = current?.noteDrafts?.get(source.id);
    const buffer = current?.noteBuffers?.get(source.id);
    if (buffer && !buffer.state().dirty && !buffer.running && !buffer.drainPromise) {
      const head = String(source.head || '');
      const knownHead = String(buffer.handle?.revision?.value || '');
      if (head && knownHead !== head || JSON.stringify(buffer.envelope) !== JSON.stringify(authoritative)) {
        buffer.resolveExternal(authoritative, { kind:'copalHead', value:head || knownHead }, { force:false });
      }
    }
    const envelope = buffer && (buffer.state().dirty || buffer.running || buffer.drainPromise) ? buffer.envelope : draft?.envelope;
    if (!envelope) return source;
    return {
      ...source,
      text:envelope.text ?? source.text,
      ...(envelope.properties === undefined ? {} : { properties:cloneEnvelope(envelope.properties) }),
      ...(envelope.relations === undefined ? {} : { relations:cloneEnvelope(envelope.relations) }),
      ...(envelope.extensions === undefined ? {} : { extensions:cloneEnvelope(envelope.extensions) }),
    };
  }

  function commandButton(label, run, attrs = {}) {
    return h('button', { type:'button', class:'copal-btn', text:label, ...attrs, onclick:run });
  }

  function showChooser({ title = 'Quick switcher', docs = null, choose = null, allowCreate = true } = {}) {
    allowCreate = allowCreate && !manualWorkspace(ensureWorkspace());
    const dialog = h('dialog', { class:'copal-dialog copal-quick-switcher' }, h('h2', { text:title }));
    const search = h('input', { type:'search', placeholder:'Type a note name…', 'aria-label':title, autocomplete:'off' });
    const list = h('div', { class:'copal-switcher-results', role:'listbox' });
    let buttons = [];
    let active = 0;
    const select = (index) => {
      active = Math.max(0, Math.min(buttons.length - 1, index));
      buttons.forEach((button, position) => button.classList.toggle('active', position === active));
      buttons[active]?.scrollIntoView({ block:'nearest' });
    };
    const draw = () => {
      const query = search.value.trim();
      const recent = ensureWorkspace().recent;
      const ranked = (docs || documents())
        .map((doc) => ({ doc, score:fuzzyScore(doc.name, query), recent:recent.indexOf(doc.id) }))
        .filter((item) => item.score >= 0)
        .sort((a, b) => b.score - a.score || (a.recent < 0 ? 999 : a.recent) - (b.recent < 0 ? 999 : b.recent) || a.doc.name.localeCompare(b.doc.name))
        .slice(0, 80);
      list.replaceChildren();
      buttons = ranked.map(({ doc }) => {
        const button = h('button', { class:'copal-doc-row', role:'option', type:'button', onclick:(event) => {
          if (choose) choose(doc, event);
          else open(doc.id, { intent:navigationIntentFromEvent(event) });
          dialog.close();
        } },
          h('span', { text:doc.name }), h('small', { text:noteViewType(doc) }));
        list.append(button);
        return button;
      });
      if (!buttons.length && query && allowCreate && !needsFullIndex()) {
        const name = query;
        const create = h('button', { class:'copal-doc-row', type:'button', text:`Create “${name}”`, onclick:() => {
          dialog.close(); createNew(name);
        } });
        list.append(create); buttons = [create];
      }
      select(0);
    };
    search.addEventListener('input', draw);
    search.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') { event.preventDefault(); select(active + 1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); select(active - 1); }
      else if (event.key === 'Enter') {
        event.preventDefault();
        buttons[active]?.dispatchEvent(new MouseEvent('click', { bubbles:true, ctrlKey:event.ctrlKey, metaKey:event.metaKey, shiftKey:event.shiftKey, altKey:event.altKey }));
      }
    });
    dialog.append(search, list, h('footer', { class:'copal-dialog-hint', text:'Enter open · Ctrl new tab · Shift split right · Alt split below · Esc close' }));
    wireDialog(dialog); document.body.append(dialog);
    draw(); dialog.showModal(); search.focus();
  }

  function captureNoteTarget() {
    const owner = context(), scope = currentScope(owner), workspace = owner?.noteWorkspace;
    const binder = workspace?.left.binderContext;
    return () => context() === owner && currentScope(owner) === scope && owner?.noteWorkspace === workspace
      && workspace?.left.binderContext === binder;
  }

  async function createDatabaseNote(name, content = '', properties = {}, onCreated) {
    const stillCurrent = captureNoteTarget();
    const relations = databaseRelations(content, state.docs, { name });
    const result = await api('/documents', { method:'POST', body:JSON.stringify({ name, kind:'note', content, properties, relations }) });
    if (confirmedNote(result)) onCreated?.();
    if (!stillCurrent()) return result.doc;
    onJournalCreated();
    invalidateJournalDocuments();
    await loadDocuments(false);
    if (stillCurrent()) open(result.doc.id, { intent:'newTab' });
    return result.doc;
  }

  function templateDocuments() {
    const folder = templatePath(getSettings().templateFolder);
    const configuredFolder = getSettings().templateFolderRef;
    return documents().filter((doc) => {
      if (doc.kind !== 'note' && !(doc.sourceKind === 'host' && /\.(?:md|markdown)$/i.test(doc.name || ''))) return false;
      const name = templatePath(doc.name);
      if (doc.properties?.type === 'template') return !folder || name === folder || name.startsWith(`${folder}/`);
      // Host Markdown has no separate template table. A configured folder is
      // the explicit opt-in that makes its ordinary files discoverable.
      return doc.sourceKind === 'host' && !!folder && !!configuredFolder && (name === folder || name.startsWith(`${folder}/`));
    });
  }

  function chooseTemplateCollisions(collisions) {
    return new Promise((resolve) => {
      const dialog = h('dialog', { class:'copal-dialog copal-template-collisions' },
        h('h2', { text:'Template properties need a choice' }),
        h('p', { text:'These destination values already exist. Choose which values to keep.' }),
        h('ul', {}, collisions.map((item) => h('li', {}, h('strong', { text:item.key }), h('span', { text:` · destination: ${JSON.stringify(item.destination)} · template: ${JSON.stringify(item.template)}` })))),
      );
      const finish = (choice) => { dialog.close(); dialog.remove(); resolve(choice); };
      dialog.append(h('footer', { class:'copal-dialog-actions' },
        commandButton('Keep destination', () => finish('destination')),
        commandButton('Use template values', () => finish('template')),
        commandButton('Cancel', () => finish('cancel')),
      ));
      wireDialog(dialog); document.body.append(dialog); dialog.addEventListener('cancel', () => { dialog.remove(); resolve('cancel'); }, { once:true }); dialog.showModal();
    });
  }

  function captureTemplateTarget(cache = context()?.noteLeafViews?.get(activeLeaf(ensureWorkspace())?.id)) {
    const leaf = cache?.leaf;
    const doc = cache?.doc;
    if (!doc || doc.virtual || doc.readOnly || !cache?.editor) return null;
    return {
      docId:doc.id,
      leafId:leaf.id,
      editor:cache.editor,
      revision:doc.head || doc.resource?.revision?.value || '',
      selection:cache.editor.getSelection?.() || null,
      text:cache.editor.getValue?.() ?? sourceValue(doc),
      scope:currentScope(),
      sourceKind:doc.sourceKind,
      hostParentResourceRef:doc.hostParentResourceRef,
    };
  }

  function insertTemplate() { return insertTemplateAt(captureTemplateTarget()); }

  function insertTemplateAt(target) {
    const templates = templateDocuments();
    if (!target) {
      context()?.window?.setStatus('Open an editable document before inserting a template.', true);
      return;
    }
    if (!templates.length) {
      context()?.window?.setStatus('No templates yet. Set a note’s type property to template.', true);
      return;
    }
    showChooser({ title:'Insert template', docs:templates, allowCreate:false, choose:async (template) => {
      const current = context();
      const destination = current?.noteLeafViews?.get(target.leafId);
      const doc = destination?.doc;
      const stillCurrent = () => {
        const selection = destination?.editor?.getSelection?.() || null;
        return current === context() && current?.window.visible && target.scope === currentScope()
          && current.noteLeafViews.get(target.leafId) === destination
          && groupForLeaf(current.noteWorkspace, target.leafId)?.activeLeafId === target.leafId
          && destination?.editor === target.editor && target.editor.view?.dom?.isConnected
          && destination.doc === doc && doc?.id === target.docId && !doc.readOnly
          && target.revision === (doc.head || doc.resource?.revision?.value || '')
          && target.text === destination.editor.getValue?.()
          && (!target.selection || selection?.mainIndex === target.selection.mainIndex
            && JSON.stringify(selection?.ranges) === JSON.stringify(target.selection.ranges));
      };
      const stale = () => current?.window?.setStatus('The captured template destination is stale. Reopen the command and try again.', true);
      if (!stillCurrent()) { stale(); return; }
      const expanded = expandTemplateModel(template.text, { title:displayName(doc), now:new Date(), timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone });
      let merged = mergeTemplateProperties(doc.properties, template.properties);
      if (merged.collisions.length) {
        const collisionChoice = await chooseTemplateCollisions(merged.collisions);
        if (collisionChoice === 'cancel') return;
        if (!stillCurrent()) { stale(); return; }
        if (collisionChoice === 'template') {
          const properties = { ...merged.properties };
          for (const item of merged.collisions) properties[item.key] = item.template;
          merged = { properties, collisions:[] };
        }
      }
      const ranges = destination.editor.getSelections?.() || [{ from:target.selection?.anchor ?? 0, to:target.selection?.head ?? 0 }];
      try { createInsertionDescriptors(expanded.text, ranges); } catch (error) {
        current.window.setStatus(error?.message || 'Template selections are stale.', true); return;
      }
      const accountId = achievementOwner(), workspaceId = state.workspace;
      doc.properties = merged.properties;
      destination.editor.insertText(rebaseTemplateLinks(expanded.text, template.name, doc.name));
      if (expanded.text.trim()) {
        const draft = current.noteDrafts.get(target.docId);
        if (draft) (draft.savedEvidence ||= []).push({ type:'template.section.inserted', fields:{ documentId:target.docId, spanNonempty:true, sectionKey:template.id }, options:{ accountId, workspaceId, kind:'R' } });
      }
      current.window.setStatus(expanded.diagnostics.length ? expanded.diagnostics.join(' ') : `Inserted ${displayName(template)}.`);
    } });
  }

  function createTemplateFromCurrent() {
    const capturedWorkspace = ensureWorkspace();
    const target = captureTemplateTarget();
    if (!target) {
      context()?.window?.setStatus('Open an editable document before creating a template.', true);
      return;
    }
    const selection = target.editor.getSelectedText?.() || '';
    const source = selection || target.editor.getValue?.() || '';
    const stillCurrent = captureNoteTarget();
    showForm('Create template from Editor', [['name', 'Template name', `${displayName(activeDoc())} template`]], async ({ name }, onCreated) => {
      const properties = { type:'template', sourceDocumentId:target.docId };
      const requested = templatePath(String(name || 'Untitled template'));
      if (target.sourceKind === 'host') {
        const configured = getSettings().templateFolderRef;
        let parentRef = String(configured?.resourceRef || '').trim();
        if (configured) {
          const checked = normalizeTemplateFolderSelection(configured, { purpose:'create' });
          parentRef = checked.resourceRef;
        }
        if (!parentRef) {
          context()?.window?.setStatus('Choose an authorized writable template folder first.', true);
          return;
        }
        const current = context();
        const currentScopeAtCreate = currentScope();
        const targetStillCurrent = () => currentScopeAtCreate === currentScope()
          && target.scope === currentScope() && context() === current && current?.noteWorkspace === capturedWorkspace
          && context()?.noteLeafViews?.get(target.leafId)?.editor === target.editor
          && target.editor?.view?.dom?.isConnected;
        const verified = await filesFacadeClient.stat(parentRef);
        if (!targetStillCurrent()) {
          context()?.window?.setStatus('The captured template destination is stale. Reopen the command and try again.', true);
          return;
        }
        const authorized = normalizeAuthorizedResource(verified?.resource || verified, { purpose:'template-folder', ...pickerScope() });
        if (authorized.kind !== 'folder' || authorized.capabilities.children !== true
          || !(authorized.capabilities.write === true || authorized.capabilities.create === true || authorized.capabilities.edit === true)) {
          context()?.window?.setStatus('The configured template folder is no longer writable.', true);
          return;
        }
        parentRef = authorized.ref;
        const filename = requested.split('/').at(-1) || 'Untitled template.md';
        const markdownName = /\.(?:md|markdown)$/i.test(filename) ? filename : `${filename}.md`;
        const created = await filesFacadeClient.createResource(parentRef, {
          name:markdownName,
          text:source,
          actionId:`template-create-${target.docId}-${Date.now()}`,
        });
        if (!targetStillCurrent()) {
          context()?.window?.setStatus('The template was created, but the captured destination became stale; verify the folder before further changes.', true);
          return;
        }
        if (created?.outcome === 'created' && !created?.resource?.ref) {
          context()?.window?.setStatus('The template was created, but its current contents could not be opened. Refresh before further changes.', true);
          return;
        }
        let opened;
        try { opened = await filesFacadeClient.openResource(created?.resource?.ref); }
        catch (error) {
          if (created?.outcome !== 'created') throw error;
          context()?.window?.setStatus('The template was created, but could not be opened.', true);
          return;
        }
        if (!targetStillCurrent()) {
          context()?.window?.setStatus('The captured template destination became stale; the created resource was not opened.', true);
          return;
        }
        if (opened?.payload?.resource) openResource(opened.payload.resource, opened.payload);
        context()?.window?.setStatus(created?.outcome === 'created' && created?.history?.state !== 'complete'
          ? `Created ${markdownName}; History completion is unavailable.` : `Created ${markdownName} in the Host template folder.`);
        return;
      }
      if (!stillCurrent() || target.scope !== currentScope() || context()?.noteLeafViews?.get(target.leafId)?.editor !== target.editor)
        throw new Error('The captured Editor target changed. Reopen Create template.');
      const folder = templatePath(getSettings().templateFolder);
      await createDatabaseNote(folder && !requested.startsWith(`${folder}/`) ? `${folder}/${requested}` : requested, source, properties, onCreated);
    }, { createsNote: target.sourceKind !== 'host' });
  }

  function createBlankImageFromEditor() {
    if (manualWorkspace(ensureWorkspace())) return false;
    try { return openBlankImage(); }
    catch (error) { context()?.window?.setStatus(error.message || 'A new image could not be opened.',true); return false; }
  }

  function editorCreationFolder(workspace, current = context()) {
    if (workspace?.left?.folderWorkspaceRoot) return current?.noteResourceRootReady ? workspace.left.folderWorkspaceRoot : null;
    if (workspace?.left?.binderContext || workspace?.left?.copalWorkspacePinned) return null;
    const explorer = current?.noteFilesExplorer;
    if (explorer?.ready && explorer.scope === currentScope(current)) return explorer.directoryReady ? explorer.displayedRoot : null;
    return current?.noteResourceRootReady === true ? workspace?.left?.resourceRoot || null : null;
  }

  function editorCreationReason(workspace, current = context()) {
    if (manualWorkspace(workspace,current)) return 'The Instruction Manual is read-only.';
    const explorer = current?.noteFilesExplorer;
    if (workspace?.left?.tab === 'files' && (explorer?.directoryPending || explorer?.ready && !explorer.directoryReady)) return 'The displayed folder is being authorized. Retry or choose a folder before creating files.';
    const folder = editorCreationFolder(workspace, current);
    if (workspace?.left?.folderWorkspaceRoot && folder?.provider !== 'host') return 'Browse to a Host folder to create files, or use Close Folder to return to available places.';
    if (folder?.provider === 'host' && (isHostLocationsRoot(folder) || folder.capabilities?.write !== true)) return 'This folder does not support creating files.';
    return '';
  }

  function editorNewPageLabel(workspace, folder = editorCreationFolder(workspace)) {
    if (folder?.provider === 'host') return 'New file';
    return workspace?.left?.binderContext ? 'New journal page' : 'New note';
  }

  function refreshEditorCreationFolder(workspace, folder) {
    const explorer = context()?.noteFilesExplorer;
    return explorer?.ready && !workspace.left.folderWorkspaceRoot ? explorer.refresh()
      : loadEditorResourceFolder(workspace, folder, { query:workspace.left.resourceQuery || '', commitHistory:false });
  }

  function standaloneTextShare(target, current) {
    const owner=target.current, {doc,folder}=target;
    const parentRef=folder?.provider === 'host' && folder.capabilities?.write === true ? folder.ref : doc?.hostParentResourceRef;
    if (!parentRef || !isOpenHostText(doc) || !current()) throw new Error('Open a text file and an authorized writable Host folder.');
    const primary=target.ranges[target.mainIndex];
    const selection=primary && primary.anchor !== primary.head && target.editor
      ? target.editor.view.state.doc.sliceString(Math.min(primary.anchor,primary.head),Math.max(primary.anchor,primary.head)) : null;
    const stateForScope=owner.noteStandaloneText?.scope === target.scope ? owner.noteStandaloneText :
      (owner.noteStandaloneText={scope:target.scope,drafts:new Map()});
    let draft=stateForScope.drafts.get(doc.id);
    if (!draft) {
      const leafName=String(doc.name || 'Share').split('/').at(-1) || 'Share';
      draft={name:leafName.replace(/\.[^.]+$/,'').slice(0,220)+'-share.txt',text:selection ?? sourceValue(doc),
        attempt:null,saved:null,busy:false};
      stateForScope.drafts.set(doc.id,draft);
    }
    return import('../editor/standaloneTextShare.js').then(({openStandaloneTextShare})=>{
      if (!current()) return false;
      return openStandaloneTextShare({draft,client:filesFacadeClient,current,parentRef,status:(message,error=false)=>owner.window?.setStatus(message,error)});
    });
  }

  const deliverableTypes={
    workbook:{label:'workbook',suffix:'.clankbook',variant:'openclank-workbook-v1',source:(_name,appearance)=>newWorkbookSource(appearance)},
    slides:{label:'slide deck',suffix:'.clankslides',variant:'openclank-slides-v1',source:newSlideDeckSource},
  };

  function deliverableCreationCommands(owner,workspace,isContextCurrent) {
    return Object.entries(deliverableTypes).map(([kind,format])=>{
      const pending=owner?.noteDeliverableCreations?.get(kind)?.scope === currentScope(owner);
      const reason=pending ? '' : editorCreationReason(workspace,owner) ||
        (editorCreationFolder(workspace,owner)?.provider !== 'host' ? 'Open an authorized Host folder in Editor to create this file.' : '');
      return {kind,label:pending ? `Check ${format.label} creation…` : `New ${format.label}…`,reason,
        run:()=>createDeliverable(kind,isContextCurrent)};
    });
  }

  async function createDeliverable(kind,isContextCurrent) {
    const format=deliverableTypes[kind], owner=context(), workspace=ensureWorkspace(), scope=currentScope(owner), origin=capturePickerOrigin();
    const current=()=>Boolean(scope && currentScope(owner) === scope && pickerOriginCurrent(origin) && isContextCurrent());
    const attempts=owner.noteDeliverableCreations ||= new Map();
    const existing=attempts.get(kind);
    if (existing?.scope === scope) return observeCreation(existing);
    const folder=editorCreationFolder(workspace,owner);
    if (!current() || editorCreationReason(workspace,owner) || folder?.provider !== 'host' || folder.capabilities?.write !== true) {
      throw new Error('Open an authorized writable Host folder in Editor.');
    }
    const appearance=captureDeliverableAppearance();
    if (!appearance) throw new Error('The current account appearance is not ready.');
    const folderCurrent=()=>current() && editorCreationFolder(workspace,owner) === folder && !editorCreationReason(workspace,owner);
    const defaultTitle=kind === 'workbook' ? 'Untitled workbook' : 'Untitled slide deck';
    showForm(`New ${format.label}`,[['name','Name',defaultTitle+format.suffix]],async({name})=>{
      const outstanding=attempts.get(kind);
      if (outstanding?.scope === scope) return observeCreation(outstanding);
      const requested=String(name || '').trim();
      const title=requested.toLowerCase().endsWith(format.suffix) ? requested.slice(0,-format.suffix.length) : requested;
      const filename=title+format.suffix;
      if (!folderCurrent()) throw new Error('The original folder changed. Reopen the creation command.');
      if (!title || filename.length > 240 || /[\\/\u0000-\u001f\u007f]/.test(filename)) throw new Error('Enter a valid file name.');
      const stat=await filesFacadeClient.stat(folder.ref);
      const verified=normalizeAuthorizedResource(stat?.resource || stat,{purpose:'folder',...pickerScope()});
      if (!folderCurrent() || verified.resourceKey !== folder.resourceKey || verified.provider !== 'host' ||
          verified.kind !== 'folder' || !verified.capabilities.write || !verified.capabilities.children) {
        throw new Error('The original folder is no longer writable.');
      }
      const roots=await filesFacadeClient.roots({copalWorkspace:state.workspace || 'default'});
      const generation=Number(roots?.policy_generation);
      if (!folderCurrent() || !Number.isSafeInteger(generation) || generation < 0) throw new Error('Files authorization changed before creation.');
      if (attempts.get(kind)?.scope === scope) throw new Error('Check the existing creation request first.');
      const operationId=`editor-create-${crypto.randomUUID()}`, text=format.source(title,appearance);
      const attempt={scope,operationId,generation,text,filename,parentRef:verified.ref,busy:true};
      attempts.set(kind,attempt);
      try {
        const file=new File([text],filename,{type:'application/json'});
        const receipt=await filesFacadeClient.importFile(file,{operationId,itemId:operationId,generation,
          destinationRef:verified.ref,name:filename,collision:'fail'});
        return await finishCreation(attempt,receipt);
      } catch (error) {
        if (attempts.get(kind) !== attempt) throw error;
        if (Number(error?.status) >= 400 && Number(error.status) < 500 &&
            ![408,429].includes(Number(error.status)) && error.code !== 'operation_pending') {
          attempts.delete(kind);
          throw error;
        }
        throw new Error('Creation outcome is unavailable. Use Check creation to look up the original request.');
      } finally { attempt.busy=false; }
    });

    async function observeCreation(attempt) {
      if (!current() || attempts.get(kind) !== attempt) throw new Error('The original account or workspace changed.');
      if (attempt.busy) throw new Error('This creation is still in progress.');
      attempt.busy=true;
      try {
        const receipt=await filesFacadeClient.operationReceipt(attempt.operationId,{generation:attempt.generation});
        return await finishCreation(attempt,receipt);
      } finally { attempt.busy=false; }
    }

    async function finishCreation(attempt,receipt) {
      const item=receipt?.items?.find(entry=>entry.item_id === attempt.operationId);
      if (!item || item.outcome === 'pending') throw new Error('Creation is pending. Check its original status again.');
      if (!['committed','unchanged'].includes(item.outcome)) {
        attempts.delete(kind);
        throw new Error(item.outcome === 'conflict' ? 'A file with this name already exists.' : 'The file was not created.');
      }
      attempts.delete(kind);
      if (!current()) return false;
      if (!item.resource_ref || item.revision?.kind !== 'hostFingerprint') {
        owner.window?.setStatus(`Created ${attempt.filename}. Open it from Files to verify the saved revision.`,true);
        return false;
      }
      try {
        const opened=await resourceOpener({resourceRef:item.resource_ref,expectedRevision:item.revision,parentResourceRef:attempt.parentRef,
          name:attempt.filename,origin,isCurrent:current,validateResponse(response) {
            if (response?.resource?.provider !== 'host' || response.resource.format?.variant !== format.variant ||
                response?.payload?.text !== attempt.text) throw new Error('The original created source changed.');
          }});
        if (!opened) throw new Error('The created source is no longer current.');
        if (context() !== owner || currentScope(owner) !== scope) return false;
        owner.window?.setStatus(`Created ${attempt.filename} in Files.`);
        if (owner.noteFilesExplorer?.ready) void owner.noteFilesExplorer.refresh().catch(()=>{});
      } catch (_) {
        if (context() === owner && currentScope(owner) === scope) owner.window?.setStatus(`Created ${attempt.filename}. The exact saved revision could not be opened.`,true);
      }
      return true;
    }
  }

  function canSaveTextAs(doc) {
    return doc && !doc.sharedText && !doc.virtual && ['text', 'source', 'note', 'markdown', 'wiki'].includes(doc.kind);
  }

  async function saveTextAs(doc) {
    const owner = context();
    const origin = capturePickerOrigin();
    if (!canSaveTextAs(doc) || !flushPendingSourceEdits(doc.id)) return false;
    const revision = transitionRevision(owner, doc.id);
    const scopeIsCurrent = () => pickerOriginCurrent(origin) && activeDoc(owner.noteWorkspace)?.id === doc.id &&
      transitionRevision(owner, doc.id) === revision;
    const text = owner.noteBuffers?.get(doc.id)?.snapshot().envelope?.text ?? sourceValue(doc);
    const basename = String(doc.name || 'Untitled').split(/[/\\]/).pop();
    const name = await styledPrompt('Name the new UTF-8 file.', {
      title:'Save as…', defaultValue:basename.includes('.') ? basename : basename + '.md', confirmText:'Choose folder',
    });
    if (name == null || !scopeIsCurrent()) return false;
    if (!name.trim() || /[/\\]/.test(name) || ['.', '..'].includes(name.trim())) throw new Error('Enter a file name without a folder path.');
    const newline = doc.sourceMetadata?.newline;
    const content = newline === '\r\n' || newline === '\r' ? text.replace(/\r\n|\r|\n/g, newline) : text;
    const blob = new Blob([content], {type:'text/plain;charset=utf-8'});
    const operations = new Map();
    return showResourcePicker('folder', async (folder, _origin, selection) => {
      if (folder.capabilities?.write !== true) throw new Error('Choose a writable folder.');
      const roots = await filesFacadeClient.roots({ copalWorkspace:state.workspace });
      if (!selection.isCurrent() || !scopeIsCurrent()) return false;
      const generation = roots?.policy_generation;
      if (!Number.isSafeInteger(generation)) throw new Error('Files permissions could not be loaded.');
      const opKey = JSON.stringify([folder.ref,generation]);
      if (!operations.has(opKey)) operations.set(opKey, createSaveActionId('editor-save-as'));
      const operationId = operations.get(opKey);
      const receipt = await filesFacadeClient.importFile(blob, { operationId, itemId:operationId, generation,
        destinationRef:folder.ref, name:name.trim(), relativePath:name.trim(), collision:'fail', signal:selection.signal });
      if (!selection.isCurrent() || !scopeIsCurrent()) return false;
      const item = receipt?.items?.find(row => row.item_id === operationId);
      if (!item?.resource_ref || !['committed','unchanged'].includes(item.outcome)) throw new Error(item?.message || 'Files did not confirm the new file. Your original is still open.');
      const opened = await resourceOpener({ resourceRef:item.resource_ref, name:name.trim(), parentResourceRef:folder.ref, intent:'newTab' });
      if (opened === false) owner.window?.setStatus('The copy was saved but could not be opened.', true);
      return true;
    }, { isContextCurrent:scopeIsCurrent });
  }

  function createNew(initial = null, { isContextCurrent = () => true } = {}) {
    const workspace = ensureWorkspace();
    const reason = editorCreationReason(workspace);
    if (reason) { context()?.window?.setStatus(reason, true); return false; }
    const folder = editorCreationFolder(workspace);
    if (folder?.provider === 'host') {
      const capturedCurrent = context();
      const capturedScope = currentScope();
      const ref = String(folder.ref || '');
      const capturedKey = canonicalEditorResourceKey(folder.resourceKey || ref, folder.provider || '');
      const capturedAnchor = canonicalEditorResourceKey(workspace.left.folderWorkspaceRoot?.resourceKey || workspace.left.folderWorkspaceRoot?.ref, workspace.left.folderWorkspaceRoot?.provider || '');
      const capturedEpoch = Number(capturedCurrent?.noteResourceRequestEpoch || 0);
      let expectedEpoch = capturedEpoch;
      const stillCurrent = () => isContextCurrent() && capturedCurrent === context() && capturedCurrent?.noteWorkspace === workspace && capturedScope === currentScope()
        && Number(capturedCurrent?.noteResourceRequestEpoch || 0) === expectedEpoch
        && canonicalEditorResourceKey(editorCreationFolder(workspace)?.resourceKey, editorCreationFolder(workspace)?.provider || '') === capturedKey
        && !editorCreationReason(workspace)
        && canonicalEditorResourceKey(workspace.left.folderWorkspaceRoot?.resourceKey || workspace.left.folderWorkspaceRoot?.ref, workspace.left.folderWorkspaceRoot?.provider || '') === capturedAnchor;
      showForm('New file', [['name', 'Name', initial || 'Untitled.md']], async ({ name }) => {
        const requested = String(name || '').trim();
        if (!ref || !requested || !stillCurrent() || folder.capabilities?.write !== true) throw new Error('The folder changed; choose New again.');
        const roots = await filesFacadeClient.roots({ copalWorkspace:state.workspace || 'default' });
        const generation = Number(roots?.policy_generation);
        if (!Number.isSafeInteger(generation) || generation < 0) throw new Error('Folder creation policy is unavailable.');
        if (!stillCurrent()) throw new Error('The folder changed; choose New again.');
        const operationId = 'copal-folder-create-' + (globalThis.crypto?.randomUUID?.() || Date.now());
        const created = await filesFacadeClient.createFile(ref, { name:requested, operationId, itemId:operationId, generation, collision:'fail' });
        if (!stillCurrent()) return;
        const item = created?.items?.find?.((entry) => entry?.item_id === operationId && ['committed', 'unchanged'].includes(entry?.outcome));
        const resourceRef = String(item?.resource_ref || '');
        if (!resourceRef) throw new Error('The new file was not committed.');
        const reloadEpoch = expectedEpoch + 1;
        const reloaded = await refreshEditorCreationFolder(workspace, folder);
        if (!reloaded || Number(capturedCurrent?.noteResourceRequestEpoch || 0) !== reloadEpoch) return;
        expectedEpoch = reloadEpoch;
        if (!stillCurrent()) return;
        await resourceOpener({ resourceRef, name:requested, parentResourceRef:ref });
      });
      return;
    }
    const capturedCurrent = context(), capturedScope = currentScope(), binder = workspace.left.binderContext;
    const stillCurrent = () => isContextCurrent() && context() === capturedCurrent && currentScope() === capturedScope
      && capturedCurrent?.noteWorkspace === workspace && workspace.left.binderContext === binder;
    showForm(editorNewPageLabel(workspace, folder), [['name', 'Name', initial || 'Untitled'], ['content', 'Starting text', '', 'textarea']], async ({ name, content }, onCreated) => {
      if (!stillCurrent()) throw new Error('The captured Editor target changed. Reopen New.');
      const prefix = binder?.descriptor.source.root.join('/') || '';
      const target = prefix && !name.startsWith(prefix+'/') ? prefix+'/'+name : name;
      if (binder?.descriptor.source.corpus === 'wiki') {
        const result = await api('/documents', {method:'POST',body:JSON.stringify({name:target,corpus:'wiki',kind:'wiki',content})});
        if (!stillCurrent()) return;
        onJournalCreated();
        invalidateJournalDocuments();
        await loadDocuments(false);
        if (stillCurrent()) open(result.doc.id,{intent:'newTab'});
      } else await createDatabaseNote(target, content, {}, onCreated);
    }, { createsNote: binder?.descriptor.source.corpus !== 'wiki' });
  }

  function journalFolderState(workspace) {
    const binder = workspace.left.binderContext;
    if (!binder) return null;
    const owner = context(), key = JSON.stringify([currentScope(owner), binder.accountId, binder.descriptor]);
    if (owner.journalFolders?.key === key) return owner.journalFolders;
    const record = {key, paths:[], selected:'', ready:false};
    owner.journalFolders = record;
    filesFacadeClient.journalFolders(binder.accountId, binder.descriptor).then(result => {
      if (context() !== owner || owner.journalFolders !== record || !workspace.left.binderContext) return;
      record.paths = result.paths; record.ready = true; render();
    }).catch(error => {
      if (context() === owner && owner.journalFolders === record) owner.window.setStatus(error.message, true);
    });
    return record;
  }

  async function changeJournalFolder(workspace, record, operation, full) {
    const binder = workspace.left.binderContext;
    if (!binder || journalFolderState(workspace) !== record || !record.ready) throw new Error('Reopen the Journal to refresh its folders.');
    const root = binder.descriptor.source.root;
    const parts = full.split('/');
    if (!root.every((part, i) => part === parts[i]) || parts.length <= root.length) throw new Error('Choose a folder inside this Journal.');
    const result = await filesFacadeClient.journalFolders(binder.accountId, binder.descriptor, operation, parts.slice(root.length));
    if (context()?.noteWorkspace !== workspace || journalFolderState(workspace) !== record) return;
    record.paths = result.paths;
    record.selected = operation === 'add' ? full : parts.slice(0, -1).join('/');
    const expanded = new Set(workspace.left.expanded);
    if (operation === 'add') for (let i = root.length + 1; i <= parts.length; i++) expanded.add(parts.slice(0, i).join('/'));
    else expanded.delete(full);
    workspace.left.expanded = [...expanded]; persist(); render();
  }

  function createFolder({ isContextCurrent = () => true, parentPath = null } = {}) {
    const workspace = ensureWorkspace();
    const reason = editorCreationReason(workspace);
    if (reason) { context()?.window?.setStatus(reason, true); return false; }
    if (workspace.left.binderContext) {
      const record = journalFolderState(workspace);
      const root = workspace.left.binderContext.descriptor.source.root.join('/');
      const destination = parentPath ?? (record.selected || root);
      showForm('New folder', [['name', destination ? 'Folder name in ' + destination : 'Folder name', '']], async ({name}) => {
        const part = String(name || '').trim();
        if (!part || /[/\\]/.test(part) || ['.', '..'].includes(part)) throw new Error('Enter a single folder name.');
        if (!isContextCurrent() || context()?.noteWorkspace !== workspace) throw new Error('Reopen the Journal folder.');
        await changeJournalFolder(workspace, record, 'add', [destination, part].filter(Boolean).join('/'));
      });
      return;
    }
    const parent = editorCreationFolder(workspace);
    if (parent?.provider !== 'host') { createNew('New collection/Untitled', { isContextCurrent }); return; }
    const capturedCurrent = context();
    const capturedScope = currentScope();
    const ref = String(parent.ref || '');
    const capturedKey = canonicalEditorResourceKey(parent.resourceKey || ref, parent.provider || '');
    const capturedAnchor = canonicalEditorResourceKey(workspace.left.folderWorkspaceRoot?.resourceKey || workspace.left.folderWorkspaceRoot?.ref, workspace.left.folderWorkspaceRoot?.provider || '');
    const capturedEpoch = Number(capturedCurrent?.noteResourceRequestEpoch || 0);
    const stillCurrent = () => isContextCurrent() && capturedCurrent === context() && capturedCurrent?.noteWorkspace === workspace && capturedScope === currentScope()
      && Number(capturedCurrent?.noteResourceRequestEpoch || 0) === capturedEpoch
      && canonicalEditorResourceKey(editorCreationFolder(workspace)?.resourceKey, editorCreationFolder(workspace)?.provider || '') === capturedKey
      && !editorCreationReason(workspace)
      && canonicalEditorResourceKey(workspace.left.folderWorkspaceRoot?.resourceKey || workspace.left.folderWorkspaceRoot?.ref, workspace.left.folderWorkspaceRoot?.provider || '') === capturedAnchor;
    showForm('New folder', [['name', 'Name', 'Untitled folder']], async ({ name }) => {
      if (!ref || !String(name || '').trim() || !stillCurrent() || parent.capabilities?.write !== true) throw new Error('The folder changed; choose New again.');
      const roots = await filesFacadeClient.roots({ copalWorkspace:state.workspace || 'default' });
      const generation = Number(roots?.policy_generation);
      if (!Number.isSafeInteger(generation) || generation < 0 || !stillCurrent()) throw new Error('Folder creation policy is unavailable.');
      await filesFacadeClient.createDirectory(ref, {
        name:String(name).trim(),
        operationId:'copal-folder-create-' + (globalThis.crypto?.randomUUID?.() || Date.now()),
        generation,
        expectedRevision:parent.revision || null,
      });
      if (!stillCurrent()) return;
      await refreshEditorCreationFolder(workspace, parent);
    });
  }

  function localDate(now = new Date()) {
    const part = (value) => String(value).padStart(2, '0');
    return `${now.getFullYear()}-${part(now.getMonth() + 1)}-${part(now.getDate())}`;
  }

  async function openDailyNote(gesture) {
    const now = new Date();
    const date = localDate(now);
    const name = `Daily/${date}`;
    const existing = documents().find((doc) => doc.kind === 'note' && doc.name === name);
    if (existing) { open(existing.id); return; }
    if (manualWorkspace(ensureWorkspace())) return;
    const configured = getSettings().dailyTemplateId;
    const template = templateDocuments().find((doc) => configured && doc.id === configured)
      || templateDocuments().find((doc) => doc.properties?.daily === true || doc.properties?.daily === 'true');
    const expanded = template ? expandTemplate(template.text, { title:name, now, timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone }) : { text:'', diagnostics:[] };
    const stillCurrent = captureNoteTarget();
    await createDatabaseNote(name, expanded.text, { type:'daily', date }, beginNoteCreation(gesture));
    if (stillCurrent() && expanded.diagnostics.length) context()?.window?.setStatus(expanded.diagnostics.join(' '), true);
  }

  function createFromTemplate({ isContextCurrent = () => true } = {}) {
    if (manualWorkspace(ensureWorkspace())) return;
    const stillCurrent = captureNoteTarget();
    const templates = templateDocuments();
    const label = 'New from template';
    if (!templates.length) {
      context().window.setStatus('No templates yet. Set a note’s type property to template.');
      return;
    }
    showChooser({ title:label, docs:templates, allowCreate:false, choose:(template) => {
      if (!stillCurrent() || !isContextCurrent()) throw new Error('The captured Editor target changed. Reopen New from template.');
      const initial = `${displayName(template)} copy`;
      showForm(label, [['name', 'Name', initial]], async ({ name }, onCreated) => {
        if (!stillCurrent() || !isContextCurrent()) throw new Error('The captured Editor target changed. Reopen New from template.');
        const properties = copyTemplateProperties(template.properties);
        const expanded = expandTemplate(template.text, { title:name, now:new Date(), timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone });
        const accountId = achievementOwner(), workspaceId = state.workspace;
        const created = await createDatabaseNote(name, expanded.text, properties, onCreated);
        if (created?.id && created?.head) await recordPresentation('template.document.created', {
          templateId:template.id, documentId:created.id, revisionId:String(created.head), committed:true,
        }, { accountId, workspaceId, kind:'R', occurrenceId:`${created.id}:${created.head}` });
        if (stillCurrent() && expanded.diagnostics.length) context()?.window?.setStatus(expanded.diagnostics.join(' '), true);
      }, { createsNote: true });
    } });
  }

  function toggleWikiPin(docId) {
    const workspace = ensureWorkspace();
    if (!workspace) return;
    const bookmarks = workspace.bookmarks || [];
    workspace.bookmarks = bookmarks.includes(docId) ? bookmarks.filter(id => id !== docId) : [docId, ...bookmarks];
    persist(true); render();
  }

  function canMakeEditableWikiCopy(doc) {
    return typeof canCopyWikiArticle === 'function' && canCopyWikiArticle(doc)
      && typeof makeEditableWikiCopy === 'function';
  }

  function officialWikiCopyIdentity(doc) {
    const properties = doc?.properties && typeof doc.properties === 'object' && !Array.isArray(doc.properties)
      ? doc.properties : {};
    return JSON.stringify([
      String(doc?.id || ''), String(doc?.name || ''), String(doc?.kind || ''), String(doc?.head || ''),
      doc?.readOnly === true, doc?.builtin === true, String(doc?.product || ''),
      properties.builtin === true, String(properties.product || ''), String(properties.docId || ''),
      properties.seedVersion ?? null,
    ]);
  }

  function officialWikiCopySource(doc) {
    const source = { ...doc };
    const properties = doc?.properties && typeof doc.properties === 'object' && !Array.isArray(doc.properties)
      ? { ...doc.properties } : {};
    // A personal copy gets its own server document ID. Do not carry the
    // official seed identity into its note properties or a future provision
    // could mistake this editable copy for the canonical article.
    for (const key of ['builtin', 'product', 'docId', 'seedVersion']) delete properties[key];
    for (const key of ['builtin', 'product', 'docId', 'seedVersion', 'officialRef', 'officialDigest', 'officialVersion']) delete source[key];
    source.properties = properties;
    return source;
  }

  function makeEditableWikiCopyFrom(doc) {
    if (!canMakeEditableWikiCopy(doc)) throw new Error('This Wiki article is no longer available to copy.');
    return makeEditableWikiCopy(officialWikiCopySource(doc));
  }

  function startEditableWikiCopy(doc) {
    void Promise.resolve().then(() => makeEditableWikiCopyFrom(doc)).catch((error) => {
      context()?.window?.setStatus(error?.message || 'The editable Wiki copy could not be created.', true);
    });
  }

  function registerReadingContextMenu(root, cache, { allowWikiCopy = false } = {}) {
    const owner = context();
    const scope = currentScope(owner);
    const imageSelector = 'img.copal-attachment,img[data-copal-image-preview]';
    const hitTest = node => node.closest('img') && !node.closest(imageSelector)
      || node.closest('input,textarea,select,summary,audio,video,iframe,[contenteditable],.copal-inline-workbook,.copal-inline-preview')
      || (node.closest('button') && !node.closest('button[data-copal-reading-link]:not(:disabled)')) ? 'native' : true;
    const capture = (node, event) => {
      const internal = node.closest('button[data-copal-reading-link]:not(:disabled)');
      const anchor = node.closest('a[href]');
      const link = anchor && root.contains(anchor) && /^https?:/.test(anchor.href) ? anchor.href : '';
      const image = node.closest(imageSelector);
      const imageSource = image && root.contains(image) ? image.currentSrc || image.src : '';
      const imageURL = /^(https?:|blob:|data:image\/)/i.test(imageSource) ? imageSource : '';
      const block = node.closest('[data-md-start],pre.copal-readonly-source');
      const contentHit = block && root.contains(block) && block.textContent.trim();
      const keyboard = event.detail === 0 && event.button !== 2 && !event.pointerType;
      if (!internal && !link && !imageURL && !contentHit && !(keyboard && root.textContent.trim())) return null;
      const selection = root.ownerDocument.getSelection();
      const range = selection?.rangeCount === 1 && !selection.isCollapsed ? selection.getRangeAt(0) : null;
      const text = range && root.contains(range.startContainer) && root.contains(range.endContainer)
        && (keyboard || [...range.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX <= rect.right
          && event.clientY >= rect.top && event.clientY <= rect.bottom)) ? range.toString() : '';
      const doc = cache.doc;
      const copyIdentity = allowWikiCopy && canMakeEditableWikiCopy(doc) ? officialWikiCopyIdentity(doc) : null;
      return { node, doc, anchor, link, image, imageURL, internal, text, contentHit, copyIdentity, head:doc.head,
        revision:workbenchLocalRevision(owner, doc.id), mode:cache.leaf.mode, groupId:groupForLeaf(owner.noteWorkspace, cache.leaf.id)?.id };
    };
    const isCurrent = ({ adapterContext:hit } = {}) => Boolean(hit && root.isConnected && root.contains(hit.node)
      && context() === owner && currentScope(owner) === scope && owner.window.visible
      && owner.noteLeafViews.get(cache.leaf.id) === cache && cache.doc === hit.doc && cache.leaf.mode === hit.mode
      && cache.doc.head === hit.head && workbenchLocalRevision(owner, cache.doc.id) === hit.revision
      && groupForLeaf(owner.noteWorkspace, cache.leaf.id)?.activeLeafId === cache.leaf.id
      && groupForLeaf(owner.noteWorkspace, cache.leaf.id)?.id === hit.groupId
      && (!hit.copyIdentity || officialWikiCopyIdentity(cache.doc) === hit.copyIdentity)
      && (!hit.internal || root.contains(hit.internal) && !hit.internal.disabled)
      && (!hit.link || root.contains(hit.anchor) && hit.anchor.href === hit.link)
      && (!hit.imageURL || root.contains(hit.image) && (hit.image.currentSrc || hit.image.src) === hit.imageURL));
    return registerAdapter(root, {
      hitTest, capture, isCurrent, editingCommands:false, ownsObjectCommands:true,
      commands:request => {
        const hit = request.adapterContext;
        if (!isCurrent(request)) return [];
        return [
          ...(hit.internal || hit.link ? [{ id:'open-link', label:'Open link', menu:hit.imageURL ? 'Link' : undefined }] : []),
          ...(hit.link && navigator.clipboard?.writeText ? [{ id:'copy-link-address', label:'Copy link address', menu:hit.imageURL ? 'Link' : undefined }] : []),
          ...(hit.imageURL ? [{ id:'open-image', label:'Open image' }] : []),
          ...(hit.imageURL && navigator.clipboard?.writeText ? [{ id:'copy-image-address', label:'Copy image address' }] : []),
          ...(hit.text && navigator.clipboard?.writeText ? [{ id:'copy', label:'Copy' }] : []),
          ...(!hit.internal && !hit.link && !hit.imageURL ? [{ id:'select-all', label:'Select all' }] : []),
          ...(hit.copyIdentity && hit.contentHit ? [{ id:'copal-wiki-make-editable-copy', label:'Make editable copy' }] : []),
        ];
      },
      execute:async (command, request) => {
        if (!isCurrent(request)) throw new Error('This article changed. Reopen its menu and try again.');
        const { internal, link, imageURL, text, doc } = request.adapterContext;
        if (command === 'open-link' && internal) internal.click();
        else if (command === 'open-link' && link) window.open(link, '_blank', 'noopener,noreferrer');
        else if (command === 'copy-link-address' && link) await navigator.clipboard.writeText(link);
        else if (command === 'open-image' && imageURL) window.open(imageURL, '_blank', 'noopener,noreferrer');
        else if (command === 'copy-image-address' && imageURL) await navigator.clipboard.writeText(imageURL);
        else if (command === 'copy' && text) await navigator.clipboard.writeText(text);
        else if (command === 'select-all') root.ownerDocument.getSelection()?.selectAllChildren(root);
        else if (command === 'copal-wiki-make-editable-copy' && allowWikiCopy && canMakeEditableWikiCopy(doc)) await makeEditableWikiCopyFrom(doc);
        else return false;
        return true;
      },
    });
  }

  function renameWithForm(doc) {
    if (!canManageCopalDocument(doc)) return;
    showForm(`Rename ${doc.name}`, [['name', 'Path', doc.name]], async ({ name }) => {
      await renameNote(doc, name);
      render();
    });
  }

  function splitActive(orientation, groupId, leafId) {
    const workspace = ensureWorkspace();
    const group = groupId ? findWorkspaceGroup(workspace, groupId) : activeGroup(workspace);
    if (!group) return false;
    const source = group.tabs.find(tab => tab.id === (leafId || group.activeLeafId));
    if (!source) return false;
    const doc = workspaceDocuments().find(item => item.id === source.docId);
    const leaf = splitWorkspaceLeaf(workspace, group.id, source.id, doc, orientation);
    if (!leaf) return false;
    setActive(groupForLeaf(workspace, leaf.id).id, leaf.id);
    focusSplitTab(leaf.id);
    return true;
  }

  function focusSplitTab(leafId) {
    context()?.window.body.querySelector('[role="tab"][data-leaf-id="' + CSS.escape(leafId) + '"] .copal-note-tab-label')?.focus({preventScroll:true});
  }

  function setMode(mode) {
    const workspace = ensureWorkspace();
    if (setWorkspaceLeafMode(workspace, workspace.activeLeafId, mode)) { persist(true); render(); }
  }

  function getSettings() {
    const workspace = ensureWorkspace();
    return normalizeNotesSettings(workspace?.settings);
  }

  function updateSettings(patch = {}) {
    const workspace = ensureWorkspace();
    if (!workspace) return normalizeNotesSettings(patch);
    workspace.settings = normalizeNotesSettings({ ...workspace.settings, ...patch });
    persist(true);
    if (context()?.window?.visible) render();
    return { ...workspace.settings };
  }

  function setPreviewLayout(layout) {
    updateSettings({ previewLayout:layout });
  }

  function showSettings() {
    if (window.settingsModule?.open) { window.settingsModule.open('appearance'); return; }
    throw new Error('Appearance settings are still loading');
    /*
    const workspace = ensureWorkspace();
    const dialog = h('dialog', { class:'copal-dialog copal-notes-settings' }, h('h2', { text:'Editor settings' }));
    const layout = h('select', { 'aria-label':'Preview layout' },
      h('option', { value:'inline', text:'Inline Live Preview (default)' }),
      h('option', { value:'side-by-side', text:'Side-by-side source and preview' }));
    layout.value = workspace.settings.previewLayout;
    const lineNumbers = h('input', { type:'checkbox', 'aria-label':'Show line numbers' }); lineNumbers.checked = workspace.settings.lineNumbers;
    const readable = h('input', { type:'checkbox', 'aria-label':'Readable line width' }); readable.checked = workspace.settings.readableLineWidth;
    const ribbon = h('input', { type:'checkbox', 'aria-label':'Show Editor ribbon' }); ribbon.checked = workspace.settings.ribbon;
    const hideCompleted = h('input', { type:'checkbox', 'aria-label':'Hide completed tasks' }); hideCompleted.checked = workspace.settings.completedVisibility === 'hide';

    // Sidebar panels section
    const movablePanels = Object.entries(NOTES_PANELS).filter(([, def]) => def.allowedSides.length > 1);
    const panelControls = h('div', { class:'copal-settings-panels' });
    const panelState = {};
    for (const [id, def] of movablePanels) {
      const current = workspace.panels?.[id] || { side:def.defaultSide, hidden:false };
      const sideSelect = h('select', { 'aria-label':`${def.label} side` },
        h('option', { value:'left', text:'Left' }),
        h('option', { value:'right', text:'Right' }));
      sideSelect.value = current.side;
      const hiddenCheck = h('input', { type:'checkbox', 'aria-label':`Hide ${def.label}` }); hiddenCheck.checked = current.hidden === true;
      const orderUp = commandButton('↑', () => {
        const entries = Object.entries(panelState).filter(([, s]) => s.side === sideSelect.value && !s.hidden);
        const idx = entries.findIndex(([eid]) => eid === id);
        if (idx > 0) { const prev = entries[idx - 1][0]; panelState[prev].order = panelState[id].order; panelState[id].order = panelState[id].order - 1; rebuildPanelOrder(); }
      }, { title:'Move up', 'aria-label':`Move ${def.label} up` });
      const orderDown = commandButton('↓', () => {
        const entries = Object.entries(panelState).filter(([, s]) => s.side === sideSelect.value && !s.hidden);
        const idx = entries.findIndex(([eid]) => eid === id);
        if (idx >= 0 && idx < entries.length - 1) { const next = entries[idx + 1][0]; panelState[next].order = panelState[id].order; panelState[id].order = panelState[id].order + 1; rebuildPanelOrder(); }
      }, { title:'Move down', 'aria-label':`Move ${def.label} down` });
      panelState[id] = { side:current.side, order:current.order ?? def.defaultOrder, hidden:current.hidden };
      const row = h('div', { class:'copal-settings-panel-row' },
        h('span', { class:'copal-settings-panel-label', text:def.label }),
        sideSelect, hiddenCheck, h('span', { text:'Hidden' }), orderUp, orderDown);
      panelControls.append(row);
    }
    const rebuildPanelOrder = () => {
      for (const [id, def] of movablePanels) {
        const row = panelControls.querySelector(`[aria-label="${def.label} side"]`)?.closest('.copal-settings-panel-row');
        if (!row) continue;
        const sideSelect = row.querySelector('[aria-label$=" side"]');
        const hiddenCheck = row.querySelector('[aria-label^="Hide"]');
        if (sideSelect) { panelState[id].side = sideSelect.value; sideSelect.value = panelState[id].side; }
        if (hiddenCheck) { panelState[id].hidden = hiddenCheck.checked; hiddenCheck.checked = panelState[id].hidden; }
      }
    };

    dialog.append(
      h('label', {}, h('span', { text:'Preview layout' }), layout),
      h('label', { class:'copal-check' }, lineNumbers, h('span', { text:'Show line numbers' })),
      h('label', { class:'copal-check' }, readable, h('span', { text:'Use readable line width' })),
      h('label', { class:'copal-check' }, ribbon, h('span', { text:'Show optional Editor ribbon' })),
      h('label', { class:'copal-check' }, hideCompleted, h('span', { text:'Hide completed tasks in reading mode' })),
      h('p', { class:'copal-dialog-hint', text:'Document mode and preview layout are independent. Side-by-side is preserved but never the clean-profile default.' }),
      h('h3', { text:'Sidebar panels' }),
      h('p', { class:'copal-dialog-hint', text:'Choose which side each panel lives on and whether it is visible. Files and Search are always on the left.' }),
      panelControls,
      h('div', { class:'copal-dialog-actions' }, commandButton('Cancel', () => dialog.close()), commandButton('Save', () => {
        updateSettings({
          previewLayout:layout.value,
          lineNumbers:lineNumbers.checked,
          readableLineWidth:readable.checked,
          ribbon:ribbon.checked,
          completedVisibility:hideCompleted.checked ? 'hide' : 'show',
        });
        // Read current panel state from DOM before applying
        for (const [id, def] of movablePanels) {
          const row = panelControls.querySelector(`[aria-label="${def.label} side"]`)?.closest('.copal-settings-panel-row');
          if (!row) continue;
          const sideSel = row.querySelector('[aria-label$=" side"]');
          const hiddenChk = row.querySelector('[aria-label^="Hide"]');
          if (sideSel) panelState[id].side = sideSel.value;
          if (hiddenChk) panelState[id].hidden = hiddenChk.checked;
        }
        // Apply panel placements
        for (const [id] of movablePanels) {
          setWorkspacePanelPlacement(workspace, id, panelState[id]);
        }
        // Ensure active tab is still valid on each side
        const leftPanels = workspacePanelsForSide(workspace, 'left');
        if (leftPanels.length && !leftPanels.includes(workspace.left.tab)) workspace.left.tab = leftPanels[0];
        const rightPanels = workspacePanelsForSide(workspace, 'right');
        if (rightPanels.length && !rightPanels.includes(workspace.right.tab)) workspace.right.tab = rightPanels[0];
        persist(true);
        dialog.close();
        render();
      }, { class:'copal-btn primary' })),
    );
    wireDialog(dialog); document.body.append(dialog); dialog.showModal(); layout.focus();
    */
  }

  function showSyntaxGallery() {
    const dialog = h('dialog', { class:'copal-dialog copal-syntax-gallery' }, h('h2', { text:'Syntax Gallery' }));
    const search = h('input', { type:'search', placeholder:'Filter syntax…', 'aria-label':'Filter syntax examples', autocomplete:'off' });
    const list = h('div', { class:'copal-gallery-list' });
    const examples = [
      { category:'Text', title:'Headings', source:'# Heading 1\n## Heading 2\n### Heading 3' },
      { category:'Text', title:'Emphasis', source:'**bold** and *italic* and ~~strikethrough~~ and ==highlight==' },
      { category:'Text', title:'Inline code', source:'Use `code` inline' },
      { category:'Text', title:'Links', source:'[Link text](https://example.com)\n[[Other Note]]' },
      { category:'Text', title:'Blockquote', source:'> A blockquote\n> with multiple lines' },
      { category:'Text', title:'Horizontal rule', source:'---' },
      { category:'Tasks', title:'Task list', source:'- [ ] Incomplete task\n- [x] Completed task\n- [ ] Another task' },
      { category:'Tables', title:'Table', source:'| Name | Status | Value |\n| :--- | :---: | ---: |\n| Alpha | open | 42 |\n| Beta | done | 7 |' },
      { category:'Tables', title:'Typed table (dates, currency, totals)', source:'<!-- clank-table v=1 id=tbl-demo\ncolumn id=col-when type=date format=locale\ncolumn id=col-item type=text format=auto\ncolumn id=col-amount type=currency format=locale\ncolumn id=col-qty type=number format=locale\n-->\n| When | Item | Amount | Qty |\n| :--- | :--- | ---: | ---: |\n| 2026-09-22 | Hosting | USD 12.50 | 2 |\n| 2026-10-01 | Stickers | USD 4.00 | 5 |\n| 2026-10-15 | Lunch | USD 9.25 | 1 |\n| | Total | =SUM(C1:C3) | =SUM(D1:D3) |' },
      { category:'Math', title:'Inline math', source:'The equation $a^2 + b^2 = c^2$ is Pythagoras.' },
      { category:'Math', title:'Block math', source:'$$\nE = mc^2\n$$' },
      { category:'Structure', title:'Callout', source:'> [!info] Info callout\n> This is an informational callout.' },
      { category:'Structure', title:'Footnote', source:'Text with a footnote[^1].\n\n[^1]: Footnote content here.' },
      { category:'Structure', title:'Frontmatter', source:'---\ntitle: My Note\ntags: [reference, draft]\ndate: 2026-07-19\n---' },
      { category:'Structure', title:'Transclusion', source:'![[Other Note]]' },
      { category:'Plugins', title:'Dataview block', source:'```dataview\nLIST FROM #project\nWHERE status != "done"\n```' },
      { category:'Plugins', title:'Tasks query', source:'```tasks\nnot done\ntag includes #tasks\n```' },
      { category:'Plugins', title:'Templater', source:'<% tp.date.now("YYYY-MM-DD") %>' },
    ];
    const doc = activeDoc(ensureWorkspace());
    const insertAtCursor = (source) => {
      if (!doc) return;
      const leaf = activeLeaf();
      if (!leaf) return;
      const cache = context().noteLeafViews.get(leaf.id);
      if (!cache?.editor) return;
      // CodeMirror replaces every active range in one history transaction;
      // this keeps syntax-gallery insertion useful with multiple cursors.
      if (cache.editor.insertText) cache.editor.insertText(source);
      else {
        const sel = cache.editor.getSelection();
        const value = sourceValue(doc);
        const pos = sel?.anchor ?? value.length;
        applyDocumentSource(doc, `${value.slice(0, pos)}${source}${value.slice(pos)}`, { anchor:pos + source.length, head:pos + source.length });
      }
    };
    const copyToClipboard = async (source, button) => {
      try {
        await navigator.clipboard.writeText(source);
        button.textContent = 'Copied!';
        setTimeout(() => { button.textContent = 'Copy'; }, 1500);
      } catch {
        button.textContent = 'Denied';
        setTimeout(() => { button.textContent = 'Copy'; }, 1500);
      }
    };
    const draw = () => {
      const query = search.value.trim().toLowerCase();
      list.replaceChildren();
      for (const example of examples) {
        if (query && !example.title.toLowerCase().includes(query) && !example.source.toLowerCase().includes(query) && !example.category.toLowerCase().includes(query)) continue;
        const pre = h('pre', { class:'copal-gallery-source', tabindex:'0' }, h('code', { text:example.source }));
        const copyBtn = h('button', { type:'button', class:'copal-btn', text:'Copy', onclick:() => copyToClipboard(example.source, copyBtn) });
        const insertBtn = h('button', { type:'button', class:'copal-btn copal-btn primary', text:'Insert at cursor', disabled:!doc, onclick:() => { insertAtCursor(example.source); dialog.close(); } });
        const card = h('div', { class:'copal-gallery-card' },
          h('div', { class:'copal-gallery-card-header' },
            h('span', { class:'copal-gallery-badge', text:example.category }),
            h('strong', { text:example.title })),
          pre,
          h('div', { class:'copal-gallery-actions' }, copyBtn, insertBtn));
        list.append(card);
      }
      if (!list.children.length) list.append(h('p', { class:'copal-empty-inline', text:'No matching examples.' }));
    };
    search.addEventListener('input', draw);
    dialog.append(search, list, h('div', { class:'copal-dialog-actions' }, h('button', { class:'copal-btn', text:'Close', onclick:() => dialog.close() })));
    wireDialog(dialog); document.body.append(dialog); draw(); dialog.showModal(); search.focus();
  }

  function showCommands() {
    const workbench = window.__openClankWorkbench;
    if (workbench?.openPalette) {
      ensureWorkbenchProvider();
      // Explicit root capture keeps header invocations bound to the active
      // leaf editor; it never treats the header button as a text destination.
      workbench.openPalette(workbench.capture(context().window.root));
      return;
    }
    const workspace = ensureWorkspace();
    const binding = explorerBinding(workspace);
    const manual = binding === 'manual';
    const doc = activeDoc(workspace);
    const actions = [
      ...(!manual ? [[editorNewPageLabel(workspace), 'Ctrl+N', () => createNew()]] : []),
      ...(presentationId === 'notes' && !manual ? [['New image…', '', createBlankImageFromEditor]] : []),
      ['Open Folder', '', openFolderFromPicker],
      ...(binding ? [[explorerCloseLabel(binding), '', () => closeExplorerWorkspace(workspace)]] : []),
      ...(typeof createWikiArticle === 'function' && !manual ? [['New Wiki article', '', createWikiArticle]] : []),
      ...(!manual ? [
        ['Open today’s note', '', openDailyNote],
        ['New from template', '', createFromTemplate],
        ['Insert template', '', insertTemplate],
        ['Create template from current document', '', createTemplateFromCurrent],
      ] : []),
      ...(doc && !doc.readOnly && (doc.savePolicy === 'explicit' || isJournalPage(doc)) ? [['Save file', 'Ctrl+S', () => void saveDraft(doc.id)]] : []),
      ...(canSaveTextAs(doc) ? [['Save as…', 'Ctrl+Shift+S', () => void saveTextAs(doc).catch(error => context()?.window?.setStatus(error.message, true))]] : []),
      ['Quick switcher', 'Ctrl+O', () => showChooser()],
      ['Search documents', 'Ctrl+Shift+F', () => showSearch()],
      ['Open Timeline', '', () => open(TIMELINE_DOCUMENT.id)],
      ['Editor settings', '', showSettings],
      ...(doc?.virtual || doc?.readOnly ? [] : [[doc?.kind === 'note' ? 'Editing mode' : 'Live Preview mode', '', () => setMode('live')]]),
      ...(doc?.virtual || doc?.readOnly || doc?.kind === 'note' ? [] : [['Source mode', '', () => setMode('source')]]),
      ...(doc?.virtual ? [] : [['Reading mode', '', () => setMode('reading')]]),
      ['Inline preview layout', '', () => setPreviewLayout('inline')],
      ['Side-by-side preview layout', '', () => setPreviewLayout('side-by-side')],
      ['Split right', '', () => splitActive('horizontal')],
      ['Split below', '', () => splitActive('vertical')],
      ['Toggle Editor sidebar', '', () => toggleSidebar('left')],
      ['Toggle linked sidebar', '', () => toggleSidebar('right')],
      ...(doc ? [[presentationId === 'wiki' ? 'Open in Editor' : 'Open in Wiki', '', () => openOtherView?.(doc.id, presentationId === 'wiki' ? 'notes' : 'wiki')]] : []),
      ['Reopen closed tab', '', reopenClosed],
      ...(doc?.virtual ? [] : [['History', '', () => doc && (isHostDocument(doc) ? void openEditorResourceHistory(doc) : showHistory(doc))]]),
      ['Open Trash', '', () => showTrash()],
      ...(canManageCopalDocument(doc) ? [['Move current note to Trash', '', () => deleteDocument(doc)]] : []),
      ...(!manual ? [['Import Markdown or Obsidian backup', '', importVault]] : []),
      ...(typeof importWikiMemes === 'function' && !manual ? [['Import native .memes', '', importWikiMemes]] : []),
      ['Syntax gallery', '', () => { const gallery = state.docs.find((d) => d.name.includes('Syntax Gallery') || d.name.includes('syntax-gallery')); if (gallery) open(gallery.id); else showSyntaxGallery(); }],
      ['Export Markdown backup', '', () => { window.location.href = `/api/copal/export/obsidian?workspace=${encodeURIComponent(state.workspace)}`; }],
      ...(typeof exportWikiMemes === 'function' ? [['Export native .memes', '', exportWikiMemes]] : []),
    ];
    const recentCommands = context().noteRecentCommands ||= [];
    const dialog = h('dialog', { class:'copal-dialog copal-command-palette' }, h('h2', { text:'Editor commands' }));
    const search = h('input', { type:'search', placeholder:'Run a command…', 'aria-label':'Command palette', autocomplete:'off' });
    const dailyCommands = new WeakMap();
    const list = h('div', { class:'copal-switcher-results', role:'listbox' });
    let buttons = []; let active = 0;
    const select = (index) => { active = Math.max(0, Math.min(buttons.length - 1, index)); buttons.forEach((button, position) => button.classList.toggle('active', position === active)); buttons[active]?.scrollIntoView({ block:'nearest' }); };
    const draw = () => {
      const query = search.value.trim();
      list.replaceChildren();
      buttons = actions.map(([label, shortcut, run]) => ({ label, shortcut, run, score:fuzzyScore(`${label} ${shortcut}`, query), recent:recentCommands.indexOf(label) }))
        .filter((item) => item.score >= 0).sort((a, b) => b.score - a.score || (a.recent < 0 ? 999 : a.recent) - (b.recent < 0 ? 999 : b.recent))
        .map((item) => {
          const daily = item.run === openDailyNote;
          const execute = event => {
            context().noteRecentCommands = [item.label, ...recentCommands.filter((label) => label !== item.label)].slice(0, 12);
            dialog.close();
            if (daily) item.run(event);
            else item.run();
          };
          const button = h('button', { class:'copal-command-row', role:'option', type:'button', onclick:execute },
            h('span', { text:item.label }), h('kbd', { text:item.shortcut }));
          if (daily) {
            dailyCommands.set(button, execute);
            button.dataset.humanNoteCreate = 'true';
          }
          list.append(button); return button;
        });
      select(0);
    };
    search.addEventListener('input', draw);
    search.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') { event.preventDefault(); select(active + 1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); select(active - 1); }
      else if (event.key === 'Enter') {
        event.preventDefault();
        const daily = dailyCommands.get(buttons[active]);
        if (daily) daily(event);
        else buttons[active]?.click();
      }
    });
    dialog.append(search, list); wireDialog(dialog); document.body.append(dialog);
    draw(); dialog.showModal(); search.focus();
    if (!docs && needsFullIndex()) {
      void loadFullIndex().then(loaded => {
        if (loaded && dialog.open) draw();
      }).catch(error => {
        if (dialog.open) list.append(h('p', {role:'alert', text:error.message}));
      });
    }
  }

  function showSearch() {
    const workspace = ensureWorkspace();
    workspace.left.open = true;
    workspace.left.tab = 'search';
    persist(true); render();
    requestAnimationFrame(() => context()?.window.root.querySelector('.copal-note-search-input')?.focus());
  }

  function reopenClosed() {
    const workspace=ensureWorkspace(), owner=context();
    if (!workspace || !owner) return;
    const recoveries=workspace.closedImageRecovery || {};
    const ids=new Set([...workspace.closed,...Object.keys(recoveries).reverse()]);
    const docs=new Map(workspaceDocuments().map(doc=>[doc.id,doc]));
    let skipped=false;
    const reportSkipped=() => {
      if (skipped) owner.window?.setStatus('Reopened the next available tab. Skipped entries stay in Recently Closed.');
    };
    for (const id of ids) {
      const recovery=recoveries[id], doc=docs.get(id);
      if (!doc || recovery && !imageRecoveryInScope(recovery,owner)) {
        skipped=true;
        continue;
      }
      if (recovery) {
        let next;
        try { next=stageWorkspaceImageReopen(workspace,doc); }
        catch (_) { skipped=true; continue; }
        try {
          localStorage.setItem(copalStorageKey(`openclank-copal-${presentationId}-layout`,state.workspace),serializeNotesWorkspace(next));
        } catch (_) {
          owner.window?.setStatus('Image recovery stays in Recently Closed. Restore browser storage access and try again.',true);
          return;
        }
        clearTimeout(persistTimer);
        commitWorkspaceClose(workspace,next);
        owner.noteShellCache=null;
        syncSelectionToModel(workspace);
        render();
        reportSkipped();
        return;
      }
      const history=workspace.closed;
      workspace.closed=history.filter(item=>item!==id);
      const leaf=workspaceLeaves(workspace).find(item=>item.docId===id);
      const group=leaf && groupForLeaf(workspace,leaf.id);
      if (group) { setActive(group.id,leaf.id); reportSkipped(); return; }
      if (open(id,{intent:'newTab'})) { reportSkipped(); return; }
      workspace.closed=history;
      skipped=true;
    }
    owner.window?.setStatus(ids.size
      ? 'No closed tabs are available in this Editor and workspace. All entries were kept.'
      : 'There are no closed tabs.',Boolean(ids.size));
  }

  function emptyWorkspace(workspace) {
    return h('section', { class:'copal-empty copal-notes-empty-workspace', tabindex:'-1', role:'region', 'aria-label':'No open documents' },
      h('h2', { text:'No open documents' }),
      h('p', { text:'The workspace is empty. Nothing was reopened for you — pick what to open next.' }),
      h('div', { class:'copal-empty-workspace-actions' },
        commandButton(editorNewPageLabel(workspace), () => createNew(), { class:'copal-btn primary' }),
        ...(presentationId === 'notes' ? [commandButton('New image…', createBlankImageFromEditor)] : []),
        commandButton('Quick switcher', () => showChooser()),
        commandButton('Reopen closed', reopenClosed, workspace.closed.length || Object.keys(workspace.closedImageRecovery || {}).length ? {} : { disabled:true }),
        commandButton('Open Timeline', () => open(TIMELINE_DOCUMENT.id)),
        commandButton('Import backup', importVault)));
  }

  function chooseWritableHostFolder(current,isCurrent,type='PNG') {
    return new Promise((resolve,reject)=>{
      const origin=capturePickerOrigin();
      current.noteResourcePicker?.destroy();
      let selected=null;
      const picker=createResourcePicker({client:filesFacadeClient,purpose:'folder',...pickerScope(),originWindow:origin.window,
        initialDirectory:current.noteWorkspace?.left?.resourceRoot || null,
        getGeneration:()=>Number(state.filesGeneration || state.contextEpoch || 0),
        getAccountScope:()=>String(state.accountId || ''),getWorkspaceScope:()=>String(state.workspace || ''),
        isOriginCurrent:()=>pickerOriginCurrent(origin) && isCurrent(),
        isCompatible:item=>item.provider==='host' && item.capabilities?.write===true ? '' : 'Choose a writable Host folder.',
        onSelect:item=>{ if (!isCurrent()) return false; selected=item; return true; },
        onClose:cancelled=>{
          if (current.noteResourcePicker===picker) current.noteResourcePicker=null;
          resolve(cancelled ? null : selected);
        },
        rootLabel:type+' destination',title:'Choose '+type+' destination',confirmLabel:'Choose folder'});
      current.noteResourcePicker=picker;
      void picker.open().catch(error=>{reject(error); picker.destroy();});
    });
  }

  async function existingPngDestination(folder,name,current) {
    let cursor=null;
    const visited=new Set();
    do {
      if (!current()) throw Error('Image destination changed.');
      const page=await filesFacadeClient.children(folder.ref,{cursor,limit:200});
      const entry=page.entries?.find(row=>row.name===name);
      if (entry) {
        const stat=await filesFacadeClient.stat(entry.ref);
        const row=stat?.resource || stat;
        if (!current() || row?.id!==entry.id || row.name!==name) throw Error('Image destination changed.');
        return row;
      }
      cursor=page.next_cursor;
      if (cursor && visited.has(cursor)) throw Error('The selected folder changed. Choose it again.');
      visited.add(cursor);
    } while (cursor);
    return null;
  }

  async function replaceChosenPng(row,blob,expected,current) {
    const size=Number(row.revision.value.split(':').at(-1));
    if (!Number.isSafeInteger(size) || size<=0 || size>CANVAS_MAX_IMPORT_BYTES) throw Error('Choose another name. This destination is too large to verify.');
    const url=filesFacadeClient.contentUrl(row.ref,{purpose:'download',expectedRevision:row.revision});
    const response=await fetch(url,{credentials:'same-origin',cache:'no-store'});
    const original=await readBoundedImportBlob(response,size);
    const bytes=await original.arrayBuffer();
    if (bytes.byteLength!==size || size<24 || new DataView(bytes).getBigUint64(0)!==0x89504e470d0a1a0an ||
        hostRasterMime(bytes,'image/png')!=='image/png' || await hostRasterFingerprint(original)!==row.revision.value) {
      throw Error('Choose another name. Only a verified, single-frame PNG can be replaced.');
    }
    const target={resourceRef:row.ref,resourceId:row.id,revision:row.revision,mime:'image/png',stat:ref=>filesFacadeClient.stat(ref)};
    const result=await writeHostRaster(target,blob,current,fetch,expected);
    return {resourceRef:row.ref,resourceId:row.id,revision:result.revision};
  }

  async function saveImageToChosenHost(owner,image,viewId=null) {
    if (image.hostSaveInProgress) return image.hostSaveInProgress;
    const scope=currentScope(owner), id='image-session:'+image.session.sessionId;
    const current=()=>context()===owner && currentScope(owner)===scope && owner.noteImages?.get(id)===image;
    const save=async()=>{
      if (!current()) throw Error('The image is no longer open.');
      const controller=image.session.getPersistenceController();
      const folder=await chooseWritableHostFolder(owner,current);
      if (!folder || !current()) return {status:'cancelled'};
      const destination=folder.logicalPath || folder.name;
      const doc=state.docs.find(item=>item.id===id);
      const proposed=controller.hostOriginal?.name || image.draftName || doc?.name || 'Image';
      let name=proposed.replace(/\.[^.]+$/,'')+'.png', replacement, destinationLabel;
      for (;;) {
        const chosen=await styledPrompt('Save a PNG in '+destination, {
          title:'Save image as…', defaultValue:name, confirmText:'Save', maxLength:200,
        });
        if (chosen==null || !current()) return {status:'cancelled'};
        name=chosen.trim();
        if (!name || /[\/\\\u0000-\u001f\u007f]/.test(name) || name==='.' || name==='..') throw Error('Enter a file name.');
        if (!name.toLowerCase().endsWith('.png')) name+='.png';
        if (name.length>200) throw Error('Choose a shorter PNG file name.');
        destinationLabel=destination.replace(/\/$/,'')+'/'+name;
        replacement=await existingPngDestination(folder,name,current);
        if (!replacement) break;
        const writable=replacement.provider==='host' && replacement.kind==='file' && replacement.mime_type==='image/png' &&
          replacement.capabilities?.includes('write') && replacement.capabilities.includes('download') && replacement.revision?.kind==='hostFingerprint';
        const choice=await styledConfirm(writable ? destinationLabel+' already exists.' : destinationLabel+' cannot be replaced.', {
          title:writable ? 'Replace '+name+'?' : 'Choose another PNG name',
          confirmText:writable ? 'Replace' : 'Choose another name', cancelText:'Cancel',
          ...(writable ? {alternateText:'Choose another name',danger:true} : {}),
        });
        if (!choice || !current()) return {status:'cancelled'};
        if (writable && choice===true) break;
      }
      const write=async (blob,fingerprint)=>{
        if (!current()) throw Error('The image is no longer open.');
        const expected=fingerprint || await hostRasterFingerprint(blob);
        if (replacement) return replaceChosenPng(replacement,blob,expected,current);
        const key=JSON.stringify([folder.resourceKey,folder.generation,name,expected]);
        const previous=image.pendingPngImport;
        const operationId=previous?.key===key ? previous.id : createSaveActionId('editor-image-save-as');
        image.pendingPngImport={key,id:operationId};
        const receipt=await filesFacadeClient.importFile(blob,{operationId,itemId:operationId,generation:folder.generation,
          destinationRef:folder.ref,name,collision:'fail'});
        const item=receipt?.items?.find(entry=>entry.item_id===operationId);
        if (item?.outcome==='conflict') {
          image.pendingPngImport=null;
          throw Error('That file already exists. Choose another name.');
        }
        if (receipt?.state!=='complete' || !['committed','unchanged'].includes(item?.outcome) || !item.resource_ref ||
            !item.resource_key || item.revision?.kind!=='hostFingerprint' || item.revision.value!==expected) {
          throw Error('Could not confirm the PNG. Check '+destinationLabel+' before retrying.');
        }
        image.pendingPngImport=null;
        return {resourceRef:item.resource_ref,resourceId:item.resource_key,revision:item.revision};
      };
      let result;
      if (image.session.captureTarget().sourceKey) {
        const runtime=image.views.get(viewId)?.runtime;
        if (!runtime) throw Error('Open the image before exporting a PNG.');
        const snapshot=await runtime.captureAttachmentImage();
        const saved=await write(snapshot.blob);
        result={status:'exported',name,...saved};
      } else {
        result=await controller.saveToHostDestination({name,write});
        if (current()) {
          image.draftName=name;
          if (doc) doc.name=name;
          persistImageWorkspace(owner,scope);
        }
      }
      if (current()) owner.window?.setStatus('Saved to '+destinationLabel);
      return {...result,destinationLabel};
    };
    image.hostSaveInProgress=save().finally(()=>{image.hostSaveInProgress=null;});
    return image.hostSaveInProgress;
  }

  async function saveImageWithStatus(owner,image,viewId,copy=false) {
    const scope=currentScope(owner);
    const current=()=>context()===owner && currentScope(owner)===scope;
    try {
      const runtime = image.views.get(viewId)?.runtime;
      if (runtime?.isPhotoCraft) {
        await runtime.exportProject();
        return {status:'download_requested'};
      }
      const result=await (copy ? saveImageToChosenHost(owner,image,viewId) : image.session.save(viewId));
      if (result?.status==='cancelled') return result;
      if (result?.status==='unavailable') throw new Error(result.reason || 'Image save unavailable.');
      if (current()) {
        persistImageWorkspace(owner,scope);
        owner.window?.setStatus(result?.destinationLabel ? 'Saved to '+result.destinationLabel : copy || result?.status==='saved_copy' ? (result?.resource?.name ? `Saved to Files: ${result.resource.name}` : 'Image copy saved in Files.') : result?.lore_receipt?.history_status==='unavailable' ? 'Image saved. History recovery is unavailable.' : 'Image saved.');
      }
      return result;
    } catch(error) {
      if (current()) owner.window?.setStatus(error.message || 'Image save failed.',true);
      throw error;
    }
  }

  function bindKeys(workspace, doc) {
    const current = context();
    if (current.noteKeyHandler) current.window.root.removeEventListener('keydown', current.noteKeyHandler);
    current.noteKeyHandler = (event) => {
      if (current.window.body.hidden || event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const editorMode = current.window.root.dataset.editorMode;
      if (presentationId === 'wiki' && editorMode !== 'wiki') return;
      const dedicated = ['graph','wiki'].includes(editorMode);
      if (editorConsumer && dedicated && key !== 't' && key !== 'w') return;
      if (!editorConsumer && dedicated && (key === 't' || key === 'w')) return;
      if (key === 't' && !event.shiftKey && editorConsumer) {
        event.preventDefault(); event.stopPropagation(); void openFilesTab({ newTab:true });
      }
      else if (key === 'o') { event.preventDefault(); event.stopPropagation(); showChooser(); }
      else if (key === 'p') { event.preventDefault(); event.stopPropagation(); showCommands(); }
      else if (key === 'f' && event.shiftKey) { event.preventDefault(); event.stopPropagation(); showSearch(); }
      else if (key === 'n') { event.preventDefault(); event.stopPropagation(); createNew(); }
      else if (key === 's' && doc) {
        event.preventDefault(); event.stopPropagation();
        const leaf=activeLeaf(workspace), image=current.noteImages?.get(leaf?.docId);
        if (!image) {
          if (event.shiftKey) {
            if (canSaveTextAs(doc)) void saveTextAs(doc).catch(error => current.window?.setStatus(error.message, true));
          } else void saveDraft(doc.id);
          return;
        }
        void saveImageWithStatus(current,image,leaf.image?.viewId,event.shiftKey).catch(()=>{});
      }
      else if (key === 'w' && activeLeaf(workspace)) {
        event.preventDefault(); event.stopPropagation();
        const leaf = activeLeaf(workspace); if (!leaf || leaf.pinned) return;
        void requestCloseLeaves([leaf]);
      } else if ((key === 'z' || key === 'y') && doc && !doc.readOnly && !event.target.closest?.('input, textarea, [contenteditable]')) {
        event.preventDefault(); event.stopPropagation();
        const leaf=activeLeaf(workspace), image=current.noteImages?.get(leaf?.docId), redo=key === 'y' || event.shiftKey;
        if (image) { if (redo) image.session.redo(leaf.image?.viewId); else image.session.undo(leaf.image?.viewId); }
        else undoDocument(doc.id,redo);
      }
    };
    current.window.root.addEventListener('keydown', current.noteKeyHandler);
  }

  function fileTree(docs, workspace, basePath = [], folders = null) {
    const current = context();
    const treeScope = currentScope(current);
    const orderKey = 'openclank-journal-order:' + JSON.stringify([state.accountId, state.workspace,
      workspace.left.binderContext?.descriptor.source.workspaceId || state.workspace,
      workspace.left.binderContext?.descriptor.source.corpus || (presentationId === 'wiki' ? 'wiki' : 'notes')]);
    let savedOrder = {};
    try { savedOrder = JSON.parse(localStorage.getItem(orderKey) || '{}'); } catch {}
    if (!savedOrder || typeof savedOrder !== 'object' || Array.isArray(savedOrder)) savedOrder = {};
    const parentOf = doc => doc.name.split('/').slice(0, -1).join('/');
    const idsFor = path => Array.isArray(savedOrder[path]) ? savedOrder[path].filter(id => typeof id === 'string') : [];
    // Reuse the immutable tree between shell renders when the document set
    // and navigation state are unchanged.  Shell refreshes otherwise rebuild
    // thousands of rows even though every row's source and handlers remain
    // valid; rename, selection, expansion, and source revisions are in the
    // key so navigation never observes stale identity.
    const cacheKey = JSON.stringify([
      currentScope(current), basePath, folders?.key, folders?.paths,
      docs.map((doc) => [doc.id, doc.name, doc.head, doc.updatedAt ?? doc.ts]),
      workspace.left.sort, savedOrder, workspace.left.showDotFolders, workspace.left.expanded,
      workspace.left.selected, workspace.settings?.showTutorialFolder, activeLeaf(workspace)?.docId || null,
    ]);
    if (current?.noteFileTreeCache?.key === cacheKey) return current.noteFileTreeCache.tree;
    const newNode = () => ({folders:new Map(), docs:[], total:0, tutorials:0});
    const root = newNode();
    function branchFor(parts, doc) {
      let node = root;
      const tutorial = doc && (isOfficialDocument(doc) || (doc.owner === 'shared' && doc.name.startsWith('OpenClank/')));
      for (const name of parts) {
        if (!node.folders.has(name)) node.folders.set(name, newNode());
        node = node.folders.get(name);
        if (doc) { node.total++; if (tutorial) node.tutorials++; }
      }
      return node;
    }
    for (const doc of docs) branchFor(doc.name.split('/').slice(0, -1), doc).docs.push(doc);
    for (const path of folders?.paths || []) {
      const parts = path.split('/');
      if (workspace.left.showDotFolders || parts.every(part => !part.startsWith('.'))) branchFor([...basePath, ...parts]);
    }
    const expanded = new Set(workspace.left.expanded);
    const selectedIds = new Set(workspace.left.selected);
    const modifiedAt = doc => doc.updatedAt ?? (Date.parse(doc.ts) / 1000 || 0);
    const sorted = values => workspace.left.sort === 'manual' ? orderJournalRows(values, idsFor(values[0] ? parentOf(values[0]) : '')) : [...values].sort((a, b) => workspace.left.sort === 'modified'
      ? modifiedAt(b) - modifiedAt(a) || a.name.localeCompare(b.name)
      : a.name.localeCompare(b.name));
    const reorder = async (sourceId, targetId, after) => {
      if (context() !== current || current.noteWorkspace !== workspace || currentScope(current) !== treeScope) throw new Error('This Journal changed. Try again.');
      const source = journalRow(sourceId, workspace), target = journalRow(targetId, workspace);
      if (!source || !target || !canManageCopalDocument(source) || !canManageCopalDocument(target) || source.id === target.id) return;
      if ((source.kind === 'wiki') !== (target.kind === 'wiki')) throw new Error('Move pages within the same Journal corpus.');
      const path = parentOf(target);
      const siblings = sorted(docs.filter(doc => parentOf(doc) === path));
      const ids = [...new Set([...siblings.map(doc => doc.id), ...idsFor(path)])];
      const next = insertJournalRow(ids, source.id, target.id, after);
      if (!next) return;
      if (parentOf(source) !== path) {
        const name = [path, source.name.split('/').pop()].filter(Boolean).join('/');
        await renameNote(source, name);
        if (context() !== current || current.noteWorkspace !== workspace || currentScope(current) !== treeScope) return;
      }
      const order = {...savedOrder, [path]:next};
      localStorage.setItem(orderKey, JSON.stringify(order));
      savedOrder = order;
      workspace.left.sort = 'manual';
      for (const owner of documentContexts()) owner.noteShellCache = null;
      persist(true); render();
      requestAnimationFrame(() => {
        if (context() === current && current.noteWorkspace === workspace && currentScope(current) === treeScope) {
          current.window.body.querySelector(`[data-document-id="${CSS.escape(source.id)}"]`)?.focus({preventScroll:true});
        }
      });
    };
    const reorderNeighbor = async (doc, offset) => {
      const siblings = sorted(docs.filter(item => parentOf(item) === parentOf(doc)));
      const target = siblings[siblings.findIndex(item => item.id === doc.id) + offset];
      if (target) await reorder(doc.id, target.id, offset > 0);
    };
    const draw = (node, parent, path = []) => {
      for (const [name, folder] of [...node.folders].sort(([a], [b]) => a.localeCompare(b))) {
        const full = [...path, name].join('/'); let isOpen = expanded.has(full);
        const officialBranch = folders && (full === 'OpenClank' || full.startsWith('OpenClank/')) && folder.tutorials > 0 && folder.total === folder.tutorials;
        const guide = officialBranch && full === 'OpenClank';
        const label = guide ? 'Open Clank Guide' : name;
        const row = h('div', { class:'copal-folder-row', role:'treeitem', 'data-copal-context-object':'copal-folder', 'data-note-tree-key':`folder:${full}`, 'data-note-parent':path.join('/'), 'aria-expanded':String(isOpen), tabindex:'0' }, iconSpan(uiIcon(isOpen ? 'chevron-down' : 'chevron-right', 12), 'copal-tree-toggle'), iconSpan(fileIcon({ name, kind:'folder', open:isOpen }, 16), 'copal-file-kind'), h('span', { text:label }));
        const children = h('div', { class:'copal-tree-children', role:'group' }); children.hidden = !isOpen;
        let mounted = false;
        const mount = () => { if (!mounted) { mounted = true; draw(folder, children, [...path, name]); } };
        const setFolderOpen = (open) => {
          const currentExpanded = new Set(workspace.left.expanded);
          if (open) currentExpanded.add(full); else currentExpanded.delete(full);
          workspace.left.expanded = [...currentExpanded];
          isOpen = open;
          if (open) mount();
          children.hidden = !open;
          row.setAttribute('aria-expanded', String(open));
          row.children[0].innerHTML = uiIcon(open ? 'chevron-down' : 'chevron-right', 12);
          row.children[1].innerHTML = fileIcon({name,kind:'folder',open},16);
          if (!open) row.focus({preventScroll:true});
          persist();
        };
        const toggle = () => setFolderOpen(!isOpen);
        row.addEventListener('click', toggle);
        row.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ' || (event.key === 'ArrowRight' && !isOpen) || (event.key === 'ArrowLeft' && isOpen)) { event.preventDefault(); toggle(); }
        });
        row.addEventListener('dragover', (event) => event.preventDefault());
        row.addEventListener('drop', async (event) => {
          event.preventDefault(); event.stopPropagation();
          const id = event.dataTransfer.getData('text/x-copal-document');
          const doc = journalRow(id, workspace);
          if (doc && canManageCopalDocument(doc) && !officialBranch && context() === current && current.noteWorkspace === workspace && parentOf(doc) !== full) {
            try {
              if (folders && (doc.kind === 'wiki' ? 'wiki' : 'notes') !== workspace.left.binderContext?.descriptor.source.corpus) throw new Error('Move pages within the same Journal corpus.');
              await renameNote(doc, `${full}/${doc.name.split('/').pop()}`);
            }
            catch (error) { context().window.setStatus(error.message, true); }
          }
        });
        const info = folder;
        const descendantsForFolder = () => (journalPage(workspace)?.docs || documents()).filter(doc => !isHostDocument(doc) && doc.name.startsWith(full + '/')
          && (!folders || (doc.kind === 'wiki' ? 'wiki' : 'notes') === workspace.left.binderContext?.descriptor.source.corpus));
        const folderContext = () => {
          const current = context();
          const descendants = descendantsForFolder();
          return Object.freeze({
            current, workspace, scope:currentScope(current), path:full,
            descendantSignature:JSON.stringify(descendants.map((doc) => [doc.id, doc.name, String(doc.head || '')]).sort((a, b) => a[0].localeCompare(b[0]))),
            hasTutorials:info.tutorials > 0,
            canCreateNote:!officialBranch && !workspace.left.folderWorkspaceRoot && workspace.left.resourceRoot?.provider !== 'host',
          });
        };
        const folderAdapter={
          capture:folderContext,
          commands:(request) => {
            const captured = request?.adapterContext;
            if (!captured) return [];
            const commands = [{ id:'copal-folder-toggle', label:workspace.left.expanded.includes(full) ? 'Collapse folder' : 'Expand folder' }];
            if (captured.canCreateNote) commands.push({ id:'copal-folder-new-note', label:workspace.left.binderContext ? 'New journal page in folder' : 'New note in folder' });
            if (folders && !officialBranch) {
              commands.push({id:'copal-folder-new-folder', label:'New subfolder'});
              commands.push({id:'copal-folder-remove', label:folder.total || folder.folders.size ? 'Remove folder (move or trash pages and remove subfolders first)' : 'Remove empty folder', disabled:folder.total > 0 || folder.folders.size > 0});
            }
            if (captured.hasTutorials) commands.push({ id:'copal-folder-hide-tutorials', label:info.tutorials < info.total ? 'Hide built-in tutorials in this folder' : 'Hide Open Clank tutorial folder' });
            return commands;
          },
          execute:async (command, request) => {
            const captured = request?.adapterContext;
            const current = context();
            const descendants = descendantsForFolder();
            const signature = JSON.stringify(descendants.map((doc) => [doc.id, doc.name, String(doc.head || '')]).sort((a, b) => a[0].localeCompare(b[0])));
            if (!captured || captured.current !== current || current?.noteWorkspace !== workspace || captured.workspace !== workspace
              || captured.scope !== currentScope(current) || captured.path !== full || captured.descendantSignature !== signature) {
              throw new Error('This folder changed. Reopen its menu and try again.');
            }
            if (command === 'copal-folder-toggle') {
              setFolderOpen(!workspace.left.expanded.includes(full));
              return true;
            }
            if (command === 'copal-folder-new-folder' && folders && !officialBranch) {
              createFolder({parentPath:full, isContextCurrent:() => context()?.noteWorkspace === workspace && journalFolderState(workspace) === folders});
              return true;
            }
            if (command === 'copal-folder-remove' && folders && !officialBranch && !descendants.length && !folder.folders.size) {
              await changeJournalFolder(workspace, folders, 'remove', full);
              return true;
            }
            if (command === 'copal-folder-new-note' && folders && captured.canCreateNote) {
              createNew(full + '/Untitled', {isContextCurrent:() => context()?.noteWorkspace === workspace && journalFolderState(workspace) === folders});
              return true;
            }
            if (command === 'copal-folder-new-note' && captured.canCreateNote) {
              showForm(editorNewPageLabel(workspace), [['name', 'Name', `${full}/Untitled`], ['content', 'Starting text', '', 'textarea']], async ({ name, content }, onCreated) => {
                const liveContext = context();
                const liveDescendants = descendantsForFolder();
                const liveSignature = JSON.stringify(liveDescendants.map((doc) => [doc.id, doc.name, String(doc.head || '')]).sort((a, b) => a[0].localeCompare(b[0])));
                if (liveContext !== captured.current || liveContext?.noteWorkspace !== workspace || currentScope(liveContext) !== captured.scope
                  || liveSignature !== captured.descendantSignature || workspace.left.folderWorkspaceRoot || workspace.left.resourceRoot?.provider === 'host') {
                  throw new Error('This folder changed. Reopen its menu and try again.');
                }
                await createDatabaseNote(name, content, {}, onCreated);
              }, { createsNote: true });
              return true;
            }
            if (command === 'copal-folder-hide-tutorials' && captured.hasTutorials) {
              updateSettings({ showTutorialFolder:false });
              return true;
            }
            return false;
          },
        };
        registerAdapter(row,folderAdapter);
        const select = () => {
          if (folders) {
            folders.selected = officialBranch ? basePath.join('/') : full;
            const destination = row.closest('aside')?.querySelector('[data-journal-destination]');
            if (destination) destination.textContent = 'New items in ' + (folders.selected || workspace.left.binderContext.descriptor.displayName);
          }
          current.noteFolderActions = {workspace, row, adapter:folderAdapter, label};
        };
        if (folders?.selected === full) select();
        row.addEventListener('focus',select);
        row.addEventListener('click',select);
        parent.append(row, children); if (isOpen) mount();
      }
      for (const doc of sorted(node.docs)) {
        const selected = activeLeaf(workspace)?.docId === doc.id;
        const chosen = selectedIds.has(doc.id);
        const row = h('div', { class:`copal-file-entry${selected ? ' active' : ''}${chosen ? ' selected' : ''}` });
        const openButton = h('button', { class:'copal-file-row', role:'treeitem', 'data-copal-context-object':'copal-document', 'data-document-id':doc.id, 'data-note-tree-key':`document:${doc.id}`, 'data-note-parent':path.join('/'), 'aria-selected':String(chosen || selected), draggable:canManageCopalDocument(doc) ? 'true' : false, title:doc.name, onclick:(event) => {
          if (canManageCopalDocument(doc) && (event.ctrlKey || event.metaKey)) {
            chosen ? selectedIds.delete(doc.id) : selectedIds.add(doc.id);
            workspace.left.selected = [...selectedIds]; persist(true); render(); return;
          }
          workspace.left.selected = []; open(doc.id);
        } },
          fileGlyph(doc), h('span', { text:displayName(doc) }), ...(doc.readOnly ? [h('small', { class:'copal-readonly-badge', text:'RO', title:'Read only', 'aria-label':'Read only' })] : []));
        if (canManageCopalDocument(doc)) {
          openButton.addEventListener('dragstart', (event) => {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/x-copal-document', doc.id);
          });
          const clearInsertion = () => { row.style.boxShadow = ''; delete row.dataset.journalInsertion; };
          row.addEventListener('dragover', event => {
            if (!event.dataTransfer.types.includes('text/x-copal-document')) return;
            event.preventDefault(); event.stopPropagation();
            const after = event.clientY >= row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2;
            row.dataset.journalInsertion = after ? 'after' : 'before';
            row.style.boxShadow = `inset 0 ${after ? '-2' : '2'}px var(--accent, currentColor)`;
            event.dataTransfer.dropEffect = 'move';
          });
          row.addEventListener('dragleave', clearInsertion);
          row.addEventListener('dragend', clearInsertion);
          row.addEventListener('drop', async event => {
            const id = event.dataTransfer.getData('text/x-copal-document');
            if (!id) return;
            event.preventDefault(); event.stopPropagation();
            const after = row.dataset.journalInsertion === 'after';
            clearInsertion();
            try { await reorder(id, doc.id, after); }
            catch (error) { context()?.window.setStatus(error.message, true); }
          });
        }
        const menuItems=h('div',{class:'copal-popover-menu'});
        const menu = wirePopover(h('details', { class:'copal-file-menu' }, h('summary', { title:`Actions for ${doc.name}`, 'aria-label':`Actions for ${doc.name}`, text:'⋯' }),
          menuItems));
        const resourceAdapter={
          capture:() => Object.freeze({
            current, workspace, scope:currentScope(current), docId:doc.id, name:doc.name,
            head:String(doc.head || ''), readOnly:Boolean(doc.readOnly || doc.virtual), managed:canManageCopalDocument(doc), kind:String(doc.kind || ''),
            generation:Number(state.filesGeneration||state.contextEpoch||0),localRevision:workbenchLocalRevision(current,doc.id),
            selection:Object.freeze(workspace.left.selected.includes(doc.id)?[...workspace.left.selected]:[doc.id]),
          }),
          commands:(request) => {
            const captured = request?.adapterContext;
            if (!captured) return [];
            return [
              {id:'editor.code-graph',label:CODE_GRAPH_LABEL,disabled:captured.selection.length!==1||Boolean(graphDisabledReason([graphResourceForDocument(doc)]))},
              { id:'copal-document-open', label:'Open' },
              { id:'copal-document-new-tab', label:'Open in new tab' },
              { id:'copal-document-split-right', label:'Open right' },
              { id:'copal-document-split-below', label:'Open below' },
              { id:'copal-document-reveal', label:'Reveal path' },
              ...(!captured.managed || captured.kind === 'timeline' ? [] : [
                { id:'copal-document-rename', label:'Rename or move' },
                { id:'copal-document-up', label:'Move up (manual order)', disabled:sorted(node.docs)[0]?.id === doc.id },
                { id:'copal-document-down', label:'Move down (manual order)', disabled:sorted(node.docs).at(-1)?.id === doc.id },
                { id:'copal-document-trash', label:'Trash' },
              ]),
            ];
          },
          execute:async (command, request) => {
            const captured = request?.adapterContext;
            const currentContext = context();
            const target = journalRow(captured?.docId, workspace);
            if (!captured || captured.current !== currentContext || captured.workspace !== workspace || currentContext?.noteWorkspace !== workspace
              || captured.scope !== currentScope(currentContext) || !target || target.name !== captured.name
              || String(target.head || '') !== captured.head || Boolean(target.readOnly || target.virtual) !== captured.readOnly
              || canManageCopalDocument(target) !== captured.managed
              || String(target.kind || '') !== captured.kind) {
              throw new Error('This document changed. Reopen its menu and try again.');
            }
            if(command==='editor.code-graph'){
              if(captured.selection.length!==1)throw new Error('Select exactly one Host file for Code Graph.');
              await openEditorCodeGraph(graphResourceForDocument(target),{generation:captured.generation,
                dirty:Boolean(current.noteDrafts?.has(target.id)||current.noteBuffers?.get(target.id)?.state?.().dirty),
                current:g=>context()===captured.current&&currentScope()===captured.scope&&row.isConnected&&current.window.visible
                  &&g===Number(state.filesGeneration||state.contextEpoch||0)&&target.name===captured.name&&String(target.head||'')===captured.head
                  &&workbenchLocalRevision(current,target.id)===captured.localRevision});return true;
            }
            if (command === 'copal-document-open') { open(target.id); return true; }
            if (command === 'copal-document-new-tab') { open(target.id, { intent:'newTab' }); return true; }
            if (command === 'copal-document-split-right') { open(target.id, { intent:'splitRight' }); return true; }
            if (command === 'copal-document-split-below') { open(target.id, { intent:'splitBelow' }); return true; }
            if (command === 'copal-document-reveal') { revealInExplorer(target, workspace); persist(true); render(); return true; }
            if ((command === 'copal-document-up' || command === 'copal-document-down') && captured.managed) {
              await reorderNeighbor(target, command === 'copal-document-up' ? -1 : 1);
              return true;
            }
            if (command === 'copal-document-rename' && captured.managed && captured.kind !== 'timeline') {
              showForm(`Rename ${target.name}`, [['name', 'Path', target.name]], async ({ name }) => {
                const liveContext = context();
                const liveTarget = journalRow(captured.docId, workspace);
                if (liveContext !== captured.current || liveContext?.noteWorkspace !== captured.workspace
                  || currentScope(liveContext) !== captured.scope || !liveTarget || liveTarget.name !== captured.name
                  || String(liveTarget.head || '') !== captured.head || !canManageCopalDocument(liveTarget)) {
                  throw new Error('This document changed. Reopen its menu and try again.');
                }
                await renameNote(liveTarget, name);
                render();
              });
              return true;
            }
            if (command === 'copal-document-trash' && captured.managed && captured.kind !== 'timeline') {
              await deleteDocument(target);
              return true;
            }
            return false;
          },
        };
        registerAdapter(row,resourceAdapter);
        menu.addEventListener('toggle',()=>{
          if(!menu.open)return;
          const request={adapterContext:resourceAdapter.capture()};
          menuItems.replaceChildren(...resourceAdapter.commands(request).map(command=>commandButton(command.label,()=>{
            menu.open=false;void resourceAdapter.execute(command.id,request).catch(error => context()?.window.setStatus(error.message,true));
          },{disabled:command.disabled===true})));
        });
        row.append(openButton, menu); parent.append(row);
      }
    };
    const tree = h('div', { class:'copal-file-tree', 'data-note-panel':'files', role:'tree', 'aria-label':'Editor documents', tabindex:'-1' });
    tree.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = [...tree.querySelectorAll('[role="treeitem"]')].filter((item) => item.offsetParent !== null);
      const current = items.indexOf(document.activeElement);
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)));
      if (items[index]) { event.preventDefault(); items[index].focus(); }
    });
    const branch = basePath.reduce((node,part) => node?.folders.get(part),root);
    if (branch) draw(branch, tree, basePath);
    if (!tree.children.length) tree.append(h('p',{class:'copal-empty-inline',text:'No files here yet.'}));
    if (current) current.noteFileTreeCache = { key:cacheKey, tree };
    return tree;
  }

  function fileGlyph(doc) {
    const span = h('span', { class:'copal-file-kind', 'aria-hidden':'true' });
    const type = noteViewType(doc);
    span.innerHTML = ['canvas', 'base', 'timeline'].includes(type)
      ? uiIcon(({ canvas:'image', base:'database', timeline:'timeline' })[type], 15)
      : fileIcon({ name:doc?.name || 'Document', kind:'file', language:isHostDocument(doc) ? languageForPath(doc.name) : ['note','markdown','wiki'].includes(type) ? 'Markdown' : undefined }, 15);
    return span;
  }

  function displayName(doc) {
    const name = String(doc?.name || '').split('/').pop();
    const title = officialTranslatedTitle(doc);
    if (title) return title;
    if (noteViewType(doc) === 'base') return name.replace(/\.base$/i, '');
    return ['note', 'markdown'].includes(noteViewType(doc)) ? name.replace(/\.md$/i, '') : name;
  }

  // Roving tabindex keyboard navigation for a tab strip.
  // Tabs is a container with role="tablist"; panelIds is the ordered list of
  // visible panel ids matching the buttons in DOM order; onSelect fires when
  // the user activates a tab (Enter/Space).
  function addRovingFocus(tabs, panelIds, onSelect) {
    const buttons = () => [...tabs.querySelectorAll('[role="tab"]')];
    tabs.addEventListener('keydown', (event) => {
      const btns = buttons();
      const current = btns.indexOf(document.activeElement);
      if (current < 0) return;
      let next = current;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % btns.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + btns.length) % btns.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = btns.length - 1;
      else return;
      event.preventDefault();
      btns.forEach((btn, i) => { btn.tabIndex = i === next ? 0 : -1; });
      btns[next].focus();
      const id = panelIds[next];
      if (id && typeof onSelect === 'function') onSelect(id);
    });
  }

  function iconSpan(markup, className) {
    const span = h('span', { class:className, 'aria-hidden':'true' }); span.innerHTML = markup; return span;
  }

  function iconCommandButton(icon, run, attrs = {}) {
    const button = commandButton('', run, attrs);
    button.innerHTML = uiIcon(icon, 16);
    return button;
  }

  function disposeEditorFiles(current) {
    current.noteHostFileWatch?.dispose(); current.noteHostFileWatch=null; current.noteHostNotices?.clear();
    if (current.noteStandaloneText?.scope !== currentScope(current)) current.noteStandaloneText=null;
    current.noteResourcePicker?.destroy(); current.noteResourcePicker = null;
    current.noteFilesExplorer?.dispose(); current.noteFilesExplorer = null;
    current.noteDocumentNavigation?.dispose(); current.noteDocumentNavigation = null;
    current.noteDocumentNavigationScope = null; current.noteDocumentNavigationKey = null;
  }

  function trackDocumentNavigation(current, workspace) {
    const scope = currentScope(current);
    if (!current.noteDocumentNavigation || current.noteDocumentNavigationScope !== scope) {
      current.noteDocumentNavigation?.dispose();
      current.noteDocumentNavigationScope = scope;
      current.noteDocumentNavigationKey = null;
      current.noteAutosaveDocument = null;
      current.noteDocumentNavigation = createWindowNavigation({
        scope:{ account:state.accountId || '', workspace:state.workspace || '' },
        restore:entry => {
          if (current !== context() || scope !== currentScope(current) || !current.window.visible) return false;
          const model = current.noteWorkspace;
          const doc = workspaceDocuments().find(item => item.id === entry.docId);
          if (!doc || !findWorkspaceGroup(model, entry.groupId)) return false;
          current.noteDocumentNavigationRestoring = true;
          try {
            const leaf = findWorkspaceLeaf(model, entry.leafId);
            if (leaf?.docId === entry.docId) setActive(entry.groupId, entry.leafId);
            else open(entry.docId, { groupId:entry.groupId, intent:'current' });
            return true;
          } finally { current.noteDocumentNavigationRestoring = false; }
        },
      });
    }
    const leaf = activeLeaf(workspace);
    const previousDocument = current.noteAutosaveDocument;
    current.noteAutosaveDocument = leaf?.docId;
    if (previousDocument && previousDocument !== leaf?.docId) void flushScheduledJournalSave(previousDocument);
    if (!leaf?.docId) return;
    const group = groupForLeaf(workspace, leaf.id);
    const key = `${leaf.docId}:${group?.id || ''}:${leaf.id}`;
    if (key === current.noteDocumentNavigationKey) return;
    current.noteDocumentNavigationKey = key;
    if (!current.noteDocumentNavigationRestoring) current.noteDocumentNavigation.commit({
      docId:leaf.docId, groupId:group?.id, leafId:leaf.id,
      scope:{ account:state.accountId || '', workspace:state.workspace || '' },
    });
  }

  function editorFilesExplorer(workspace) {
    const current = context();
    const scope = currentScope(current);
    const viewKey=workspace.left.folderWorkspaceRoot?.resourceKey || 'places';
    let record = current.noteFilesExplorer;
    if (record?.scope!==scope || record?.viewKey!==viewKey) { record?.dispose(); record=null; }
    if (record) { record.sync(); record.update(); return record.element; }
    const controller = new AbortController();
    const browserHost = h('div', { class:'copal-editor-files-mount' });
    const controls = editorConsumer ? null : h('nav', { class:'copal-editor-files-navigation', 'aria-label':'Explorer folder navigation' });
    const location = h('div', { class:'copal-editor-files-location' });
    const status = h('div', { class:'copal-editor-files-status', role:'status' });
    const retry = commandButton('Retry', () => { void record.refresh(); }, { class:'copal-editor-files-retry', title:'Retry the current or chosen Editor folder', hidden:true });
    const closeBinder = commandButton('Close Journal', () => {
      if (!stillCurrent() || !current.noteWorkspace?.left?.binderContext) return;
      record.requestController?.abort(); record.requestEpoch += 1;
      current.noteResourceRootValidationController?.abort?.();
      current.noteResourceRequestEpoch = Number(current.noteResourceRequestEpoch || 0) + 1;
      current.noteWorkspace.left.binderContext = null;
      current.noteWorkspace.left.resourceRoot = null;
      current.noteWorkspace.left.folderWorkspaceRoot = null;
      current.noteWorkspace.left.folderWorkspaceId = '';
      current.noteWorkspace.left.resourceRows = [];
      current.noteWorkspace.left.resourceCursor = null;
      current.noteWorkspace.left.resourceQuery = '';
      current.noteResourceRootReady = false; current.noteResourceRootValidationKey = null;
      record.filterQuery = ''; record.displayedRoot = null; record.directoryReady = false;
      persist(true); record.update();
      void record.navigate(() => runFilesNavigation(record.browser, 'home'), 'Files home could not be opened.');
    }, { title:'Close this Journal without closing documents', hidden:true });
    const element = h('section', { class:'copal-editor-files-explorer', 'aria-label':'Files places and folders', 'data-copal-context-object':'editor-resource' }, ...(controls ? [controls] : []), location, closeBinder, browserHost, status, retry);
    record = { scope, viewKey, element, browser:null, resources:new Map(), ready:false, syncing:false, syncedRef:null, syncedGeneration:null,
      requestEpoch:0, requestController:null, navigationPromise:null, activeNavigation:null, interactionEpoch:0,
      pendingSync:false, pendingReveal:null, pendingAction:null, failedSync:null,
      displayedRoot:null, directoryReady:false, directoryPending:false,
      filterQuery:workspace.left.resourceQuery || '',
      dispose:null, sync:null, update:null, refresh:null, reveal:null, navigate:null };
    current.noteFilesExplorer = record;
    const stillCurrent = () => !controller.signal.aborted && current === context() && current.noteFilesExplorer === record && scope === currentScope(current);
    const showError = error => { if (stillCurrent()) { status.textContent = error?.message || 'Folder unavailable.'; status.classList.add('error'); retry.hidden = false; } };
    const clearError = () => { status.textContent = ''; status.classList.remove('error'); retry.hidden = true; };
    const filesGeneration = () => Number(state.filesGeneration || state.contextEpoch || 0);
    const cache = row => {
      const resource = normalizeAuthorizedResource(filesBrowserResource(row), { purpose:'file', ...pickerScope() });
      if (resource.resourceId) record.resources.set(resource.resourceId, resource);
      return resource;
    };
    const navButtons = new Map();
    let anchorButton = null;
    if (controls) {
    for (const [command, label] of [['back','Previous folder'], ['forward','Next folder'], ['up','Parent folder'], ['home','Files home'], ['refresh','Refresh folder']]) {
      const button = iconCommandButton(command, async () => {
        try {
          if (command === 'refresh') await record.refresh();
          else await record.navigate(() => runFilesNavigation(record.browser, command), `${label} could not be completed.`);
          record.update();
        } catch (error) { showError(error); }
      }, { title:label, 'aria-label':label });
      navButtons.set(command, button); controls.append(button);
    }
    anchorButton = iconCommandButton('workspace', async () => {
      const anchor = current.noteWorkspace?.left?.folderWorkspaceRoot;
      if (!anchor || !record.browser || !stillCurrent()) return;
      try {
        const id = current.noteWorkspace.left.folderWorkspaceId;
        await record.navigate(() => id
          ? record.browser.revealWorkspaceResource(id, '')
          : record.browser.openDirectory(filesBrowserResource(anchor)), 'The chosen Editor folder could not be shown.');
      } catch (error) { showError(error); }
    }, { title:'Chosen Editor workspace folder', 'aria-label':'Chosen Editor workspace folder' });
    controls.append(anchorButton);
    }
    record.update = () => {
      if (!stillCurrent()) return;
      const model = current.noteWorkspace;
      const folder = record.browser?.getCurrentDirectory();
      const anchor = model?.left?.folderWorkspaceRoot;
      if (editorConsumer) record.browser?.setEditorRoot?.(
        anchor && current.noteResourceRootReady && anchor.generation===filesGeneration() ? filesBrowserResource(anchor) : null,
        Boolean(anchor));
      location.hidden=editorConsumer && (!folder || !!anchor);
      location.textContent=folder?.name || '';
      closeBinder.hidden=!model?.left?.binderContext;
      location.title = location.textContent;
      if (controls) {
      anchorButton.hidden = !anchor;
      const navigation = record.browser?.window?.navigation;
      navButtons.get('back').disabled = !navigation?.canGoBack?.();
      navButtons.get('forward').disabled = !navigation?.canGoForward?.();
      for (const name of ['up','home','refresh']) navButtons.get(name).disabled = !record.ready;
      }
      retry.disabled = !record.ready || record.directoryPending || current.noteResourceLoading;
      if (current.noteResourceRootError && !record.directoryReady) showError(new Error(current.noteResourceRootError));
      const reason = editorCreationReason(model, current);
      for (const button of current.window.body.querySelectorAll('[data-editor-create]')) {
        button.disabled = !!reason;
        const label = button.dataset.editorCreate === 'folder' ? 'New folder' : editorNewPageLabel(model, editorCreationFolder(model, current));
        button.title = reason || label;
        button.setAttribute('aria-label', label);
      }
    };
    const directoryChanged = async (row, { force = false, guard = stillCurrent } = {}) => {
      if (!stillCurrent() || !guard() || !record.ready
        || !force && record.syncing && record.activeNavigation?.interactionEpoch === record.interactionEpoch) return false;
      record.requestController?.abort();
      const request = record.requestController = new AbortController();
      const epoch = ++record.requestEpoch;
      const generation = filesGeneration();
      const model = current.noteWorkspace;
      const requestCurrent = () => stillCurrent() && guard() && !request.signal.aborted && epoch === record.requestEpoch
        && generation === filesGeneration() && model === current.noteWorkspace;
      record.directoryReady = false; record.directoryPending = !!row;
      record.displayedRoot = null;
      record.update();
      try {
        if (!row) {
          current.noteResourceRequestEpoch = Number(current.noteResourceRequestEpoch || 0) + 1;
          record.directoryReady = true;
          record.syncedRef = model.left.resourceRoot?.ref || null; record.syncedGeneration = generation;
          clearError(); return true;
        }
        const column = filesBrowserResource(row);
        const binder = row.binderContext || null;
        if (binder) {
          if (binder.accountId !== String(state.accountId || '') || binder.workspace !== String(state.workspace || '')) throw new Error('The Journal scope changed.');
          await filesFacadeClient.resolveBinder(binder.descriptor.id, binder.catalogRevision, binder.descriptor, { signal:request.signal });
          if (!requestCurrent()) return false;
        }
        const response = await filesFacadeClient.stat(column.ref, { signal:request.signal });
        if (!requestCurrent()) return false;
        let root = cache(response?.resource || response);
        const anchor = model.left.folderWorkspaceRoot;
        for (const child of row.entries || []) cache(child);
        // Browsing Places is independent of explicitly choosing Open Folder.
        // Once chosen, keep that anchor while visiting Favorites elsewhere.
        if (anchor && root.provider === 'host') {
          if (root.resourceKey === anchor.resourceKey) root = withHostRelativePath(root, '');
          else {
            const revealed = await filesFacadeClient.reveal(root.ref, { signal:request.signal });
            if (!requestCurrent()) return false;
            const ancestors = (revealed.ancestors || []).map(item => cache(item));
            const at = ancestors.findIndex(item => item.resourceKey === anchor.resourceKey);
            if (at >= 0) {
              const relative = [...ancestors.slice(at + 1).map(item => item.name), root.name].join('/');
              root = withHostRelativePath(root, relative);
            }
          }
          if (!requestCurrent()) return false;
          // Persist only locations the chosen Workspace can renew. Outside
          // Favorites are current display targets, not replacement anchors.
          if (savedHostRelativePath(root).present) {
            model.left.resourceRoot = root;
            model.left.resourceRows = (row.entries || []).map(item => withHostChildRelativePath(root, cache(item)));
            model.left.resourceCursor = row.nextCursor || null;
            model.left.resourceQuery = row.query || '';
            current.noteResourceRootReady = true; current.noteResourceRootError = null;
            current.noteResourceRootValidationKey = `${scope}:${generation}:${root.resourceKey}`;
            persist(true);
          }
        }
        current.noteResourceRequestEpoch = Number(current.noteResourceRequestEpoch || 0) + 1;
        record.displayedRoot = root; record.directoryReady = true;
        record.syncedRef = model.left.resourceRoot?.ref || null; record.syncedGeneration = generation;
        clearError(); return true;
      } catch (error) {
        if (requestCurrent() && error?.name !== 'AbortError') showError(error);
        return false;
      } finally {
        if (stillCurrent() && epoch === record.requestEpoch) { record.directoryPending = false; record.update(); }
      }
    };
    const captureNavigation = task => ({ ...task, model:current.noteWorkspace, root:current.noteWorkspace?.left?.resourceRoot,
      anchor:current.noteWorkspace?.left?.folderWorkspaceRoot, workspaceId:current.noteWorkspace?.left?.folderWorkspaceId,
      generation:filesGeneration(), interactionEpoch:record.interactionEpoch });
    const navigationCurrent = task => stillCurrent() && task.model === current.noteWorkspace
      && task.root === current.noteWorkspace?.left?.resourceRoot && task.anchor === current.noteWorkspace?.left?.folderWorkspaceRoot
      && task.workspaceId === current.noteWorkspace?.left?.folderWorkspaceId && task.generation === filesGeneration()
      && task.interactionEpoch === record.interactionEpoch;
    const folderReady = () => !current.noteWorkspace?.left?.resourceRoot?.ref
      || current.noteResourceRootReady === true && !current.noteResourceLoading;
    const drainNavigation = () => {
      if (!stillCurrent() || !record.ready) return Promise.resolve(false);
      if (record.navigationPromise) return record.navigationPromise;
      record.navigationPromise = Promise.resolve().then(async () => {
        let result = false;
        while (stillCurrent()) {
          if (!record.pendingAction && !folderReady()) break;
          const task = record.pendingAction
            ? record.pendingAction
            : record.pendingSync && current.noteWorkspace?.left?.resourceRoot?.ref
              ? captureNavigation({ kind:'sync' })
              : record.pendingReveal && record.pendingReveal.generation === filesGeneration()
                && record.pendingReveal.workspaceId === current.noteWorkspace?.left?.folderWorkspaceId
                ? captureNavigation({ kind:'reveal', ref:record.pendingReveal.ref }) : null;
          if (!task) { record.pendingSync = false; record.pendingReveal = null; break; }
          if (task.kind === 'action') record.pendingAction = null;
          else if (task.kind === 'sync') record.pendingSync = false;
          else record.pendingReveal = null;
          if (!navigationCurrent(task)) continue;
          record.activeNavigation = task; record.syncing = true;
          try {
            if (task.kind === 'sync') {
              const locator = savedHostRelativePath(task.root);
              result = task.workspaceId && locator.present && !editorConsumer
                ? await record.browser.revealWorkspaceResource(task.workspaceId, locator.path)
                : await record.browser.openDirectory({ ...filesBrowserResource(task.root), binderContext:task.model.left.binderContext || null });
            } else result = await (task.kind === 'reveal' ? record.browser.revealResource(task.ref) : task.run());
            if (!navigationCurrent(task)) {
              // A normalized workspace/renewed ref can replace the captured
              // model while Files is awaiting its own roots or children.
              if (stillCurrent() && task.interactionEpoch === record.interactionEpoch) {
                record.pendingSync = true;
                if (task.kind === 'reveal' && task.generation === filesGeneration()
                  && task.workspaceId === current.noteWorkspace?.left?.folderWorkspaceId && !record.pendingReveal) record.pendingReveal = { ref:task.ref, generation:task.generation, workspaceId:task.workspaceId };
              }
              continue;
            }
            if (result === false) {
              if (task.kind === 'sync') record.failedSync = { ref:task.root.ref, generation:task.generation };
              if (task.kind !== 'action' || task.failure) {
                const failure = record.browser.element?.querySelector('.files-pane-status.error')?.textContent;
                showError(new Error(failure || task.failure || (task.kind === 'sync' ? 'The Editor folder could not be shown.' : 'The Editor file could not be shown.')));
              }
              continue;
            }
            const shown = record.browser.getCurrentDirectory();
            if (shown) cache(shown);
            for (const row of shown?.entries || []) cache(row);
            result = await directoryChanged(shown, { force:true, guard:() => navigationCurrent(task) });
            if (result && task.kind === 'sync') record.failedSync = null;
            else if (!result && task.kind === 'sync' && navigationCurrent(task)) record.failedSync = { ref:task.root.ref, generation:task.generation };
          } catch (error) {
            if (navigationCurrent(task) && error?.name !== 'AbortError') {
              if (task.kind === 'sync') record.failedSync = { ref:task.root.ref, generation:task.generation };
              showError(error);
            }
          } finally { record.activeNavigation = null; record.update(); }
        }
        return result;
      }).finally(() => {
        record.navigationPromise = null; record.syncing = false; record.update();
        if (stillCurrent() && (record.pendingAction || folderReady() && (record.pendingSync || record.pendingReveal))) void drainNavigation();
      });
      return record.navigationPromise;
    };
    record.sync = () => {
      if (!stillCurrent()) return Promise.resolve(false);
      if (record.pendingAction || record.activeNavigation?.kind === 'action') return drainNavigation();
      const root = current.noteWorkspace?.left?.resourceRoot;
      const generation = filesGeneration();
      if (root?.ref && (root.ref !== record.syncedRef || generation !== record.syncedGeneration)
        && !(record.failedSync?.ref === root.ref && record.failedSync.generation === generation)
        && !(record.activeNavigation?.kind === 'sync' && navigationCurrent(record.activeNavigation))) {
        record.pendingSync = true; record.directoryReady = false;
      }
      record.update();
      return drainNavigation();
    };
    record.navigate = (run, failure = '') => {
      if (!stillCurrent()) return Promise.resolve(false);
      record.browser?.cancelReveal(); record.requestController?.abort();
      record.interactionEpoch += 1; record.pendingSync = false; record.pendingReveal = null;
      record.directoryReady = false; record.update();
      record.pendingAction = captureNavigation({ kind:'action', run, failure });
      return drainNavigation();
    };
    record.refresh = () => {
      const displayed = record.directoryReady && record.displayedRoot;
      return record.navigate(async () => {
        const task = record.activeNavigation;
        const model = current.noteWorkspace;
        const root = model.left.resourceRoot || model.left.folderWorkspaceRoot;
        if (!displayed && root && (record.failedSync || current.noteResourceRootReady !== true)) {
          current.noteResourceRootValidationKey = null;
          const renewed = await revalidateSavedResourceRoot(model);
          if (!stillCurrent() || record.activeNavigation !== task || task.interactionEpoch !== record.interactionEpoch || current.noteWorkspace !== model) return false;
          if (renewed !== true) throw new Error(current.noteResourceRootError || 'The Editor folder could not be reauthorized.');
          // This owned renewal legitimately replaces the immutable saved refs.
          Object.assign(task, captureNavigation({}));
          const target = model.left.resourceRoot;
          const locator = savedHostRelativePath(target);
          const opened = model.left.folderWorkspaceId && locator.present && !editorConsumer
            ? await record.browser.revealWorkspaceResource(model.left.folderWorkspaceId, locator.path)
            : await record.browser.openDirectory(filesBrowserResource(target));
          if (opened) record.failedSync = null;
          return opened;
        }
        return record.browser.refresh();
      }, 'The Editor folder could not be refreshed.');
    };
    const supersedePresentation = () => {
      if (!stillCurrent()) return;
      const wasPresenting = record.activeNavigation?.interactionEpoch === record.interactionEpoch;
      record.browser?.cancelReveal(); record.requestController?.abort();
      record.interactionEpoch += 1; record.pendingSync = false; record.pendingReveal = null;
      current.noteResourceRequestEpoch = Number(current.noteResourceRequestEpoch || 0) + 1;
      if (wasPresenting && record.ready) void directoryChanged(record.browser.getCurrentDirectory());
    };
    // Actual interaction with shared sidebar controls also supersedes automatic
    // presentation, including Home/filter controls that select no tree row.
    browserHost.addEventListener('pointerdown', supersedePresentation, { capture:true, signal:controller.signal });
    browserHost.addEventListener('keydown', supersedePresentation, { capture:true, signal:controller.signal });
    const retainFolderQuery = event => {
      if (!stillCurrent() || !event.target.matches?.('.files-folder-search')) return;
      record.filterQuery = event.target.value;
      if (record.directoryReady && savedHostRelativePath(record.displayedRoot).present) {
        current.noteWorkspace.left.resourceQuery = record.filterQuery; persist(true);
      }
    };
    browserHost.addEventListener('input', retainFolderQuery, { signal:controller.signal });
    browserHost.addEventListener('search', retainFolderQuery, { signal:controller.signal });
    record.reveal = ref => {
      if (!ref || !stillCurrent()) return Promise.resolve(false);
      record.pendingReveal = { ref, generation:filesGeneration(), workspaceId:current.noteWorkspace?.left?.folderWorkspaceId };
      return record.sync();
    };
    const renameRetargetsEditor = resource => state.docs.some(doc =>
      ((doc.resourceRef || doc.resource?.locator?.opaqueRef) === resource.ref
        || canonicalEditorResourceKey(doc.resource?.key || doc.resourceKey, resource.provider) === resource.resourceKey
        || resource.provider === 'host' && resource.resourceId && resource.resourceKey === canonicalEditorResourceKey({
          accountId:resource.accountScope, workspaceId:resource.workspaceScope, provider:'host', resourceId:resource.resourceId,
        }) && canonicalEditorResourceKey(doc.resource?.key || doc.resourceKey, 'host') === canonicalEditorResourceKey({
          accountId:resource.accountScope, workspaceId:'host', provider:'host', resourceId:resource.resourceId,
        }))
      && (workspaceLeaves(current.noteWorkspace).some(leaf => leaf.docId === doc.id)
        || current.noteDrafts?.has(doc.id) || current.noteBuffers?.get(doc.id)?.state?.().dirty));
    const treeTargetCurrent = target => Boolean(target && stillCurrent() && target.node.isConnected
      && target.hit.current() && pickerOriginCurrent(target.origin)
      && target.generation === Number(state.filesGeneration || state.contextEpoch || 0));
    const contextDispose = registerAdapter(element, {
      ownsObjectCommands:true,
      isCurrent:request => treeTargetCurrent(request.adapterContext),
      hitTest:node => browserHost.contains(node) && (!node.closest('button,input,select,summary,a') || node.closest('[data-explorer-toggle]')) ? true : 'native',
      capture:node => {
        const hit = record.browser?.captureEditorExplorerTarget(node);
        if (!hit) return null;
        const resource = normalizeAuthorizedResource(filesBrowserResource(hit.entry), { purpose:'file', ...pickerScope() });
        return Object.freeze({ resource, hit, node, generation:filesGeneration(), origin:capturePickerOrigin() });
      },
      commands:request => {
        const target = request?.adapterContext;
        if (!target) return [];
        const { resource, hit } = target;
        const folderActions = [
          ...(hit.create ? [{ id:'editor-tree-new-file', label:'New file', dialog:true }, { id:'editor-tree-new-folder', label:'New folder', dialog:true }] : []),
          ...(hit.favoriteLabel ? [{ id:'editor-tree-favorite', label:hit.favoriteLabel }] : []),
        ];
        if (hit.background) return folderActions;
        return [
          ...folderActions,
          { id:'editor-tree-open', label:resource.kind === 'folder' ? 'Open folder' : 'Open in Editor', disabled:resource.capabilities[resource.kind === 'folder' ? 'children' : 'open'] !== true },
          { id:'editor.code-graph',label:CODE_GRAPH_LABEL,disabled:!fileResourceCanOpenCodeGraph(resource) },
          ...(fileResourceCanReveal(resource) ? [{ id:'editor-tree-reveal', label:'Reveal in Files' }] : []),
          ...(fileResourceCanCopyPath({path:resource.logicalPath}) ? [{ id:'copy-file-path', label:'Copy path' }] : []),
          ...(resource.capabilities.rename && !renameRetargetsEditor(resource) ? [{ id:'editor-tree-rename', label:resource.kind === 'folder' ? 'Rename folder' : 'Rename file', dialog:true }] : []),
        ].filter(item => !item.disabled);
      },
      execute:async (command, request) => {
        const target = request?.adapterContext;
        const assertCurrent = () => {
          if (!treeTargetCurrent(target)) throw new Error('This Editor Files target changed. Reopen its menu.');
        };
        assertCurrent();
        const resource = target.resource;
        if (command === 'editor-tree-new-file' || command === 'editor-tree-new-folder') {
          if (!target.hit.create) return false;
          await target.hit.create(command === 'editor-tree-new-folder' ? 'folder' : 'file', () => treeTargetCurrent(target));
          return true;
        }
        if (command === 'editor-tree-favorite' && target.hit.favoriteLabel) {
          await target.hit.toggleFavorite(() => treeTargetCurrent(target)); return true;
        }
        if (command === 'copy-file-path') return fileResourceCopyPath({path:resource.logicalPath});
        if(command==='editor.code-graph'){
          await openEditorCodeGraph(resource,{generation:target.generation,current:g=>{
            // Reconcile only this command's exact returned policy generation;
            // the immutable origin still owns its window/leaf/account ticket.
            return stillCurrent()&&target.node.isConnected
              &&pickerOriginCurrent({...target.origin,generation:g})
              &&g===Number(state.filesGeneration||state.contextEpoch||0);
          }});return true;
        }
        if (command === 'editor-tree-reveal') {
          if (!await showResourceInFiles(resource.ref)) throw new Error('This resource could not be shown in Files.');
          return true;
        }
        if (command === 'editor-tree-open') {
          if (resource.kind === 'folder') await record.navigate(() => record.browser.openDirectory(filesBrowserResource(resource)), 'The Editor folder could not be opened.');
          else await resourceOpener({ resourceRef:resource.ref, name:resource.name, origin:target.origin });
          return true;
        }
        if (command !== 'editor-tree-rename') return false;
        if (renameRetargetsEditor(resource)) throw new Error('Close this file in Editor before renaming it.');
        const folder = resource.kind === 'folder';
        const name = await styledPrompt(folder ? 'Choose a new folder name.' : 'Choose a new file name.', { title:folder ? 'Rename folder' : 'Rename file', defaultValue:resource.name });
        if (name == null) return true;
        assertCurrent();
        if (!name.trim() || /[\\/\0]/.test(name) || name === '.' || name === '..') throw new Error('Choose a name without path separators.');
        const fresh = await filesFacadeClient.stat(resource.ref, { signal:controller.signal });
        assertCurrent();
        const authorized = normalizeAuthorizedResource(fresh.resource || fresh, {
          purpose:'file', generation:target.generation, accountScope:resource.accountScope, workspaceScope:resource.workspaceScope, parentRef:resource.parentRef,
        });
        if (authorized.resourceKey !== resource.resourceKey || !authorized.capabilities.rename || renameRetargetsEditor(authorized)) throw new Error('This file can no longer be renamed.');
        if (folder && authorized.provider === 'host') {
          // A folder move invalidates path-backed handles for its descendants.
          // Only inspect documents that still have a tab or a pending edit.
          const open = new Set(workspaceLeaves(current.noteWorkspace).map(leaf => leaf.docId));
          for (const doc of state.docs) {
            if (!isHostDocument(doc) || !(open.has(doc.id) || current.noteDrafts?.has(doc.id)
                || current.noteBuffers?.get(doc.id)?.state?.().dirty)) continue;
            const ref = doc.resource?.locator?.opaqueRef || doc.resourceRef;
            if (!ref) throw new Error('Close this host file before renaming a folder.');
            const location = await filesFacadeClient.reveal(ref, { signal:controller.signal });
            assertCurrent();
            if (!Array.isArray(location?.ancestors)) throw new Error('Could not verify where an open file is located.');
            if (location.ancestors.some(item => item.id === authorized.resourceId) || location.parent?.id === authorized.resourceId) {
              throw new Error('Close the files open in this folder before renaming it.');
            }
          }
        }
        const response = await filesFacadeClient.action(authorized.ref, 'rename', { name:name.trim() }, {
          signal:controller.signal, expectedRevision:authorized.revision, actionId:`editor-rename-${globalThis.crypto?.randomUUID?.() || Date.now()}`,
        });
        assertCurrent();
        window.dispatchEvent(new CustomEvent('openclank-files-resource-mutated', { detail:{ resourceRef:authorized.ref, action:'rename', resource:response?.resource || null, history:response?.history || null } }));
        await target.hit.refreshParent(); return true;
      },
    });
    record.dispose = () => {
      controller.abort(); record.requestController?.abort(); contextDispose(); record.browser?.cancelReveal(); record.browser?.dispose();
      record.pendingAction = null; record.pendingSync = false; record.pendingReveal = null;
      record.resources.clear(); element.remove();
    };
    record.update();
    // render attaches this retained element before the dynamic import resolves.
    const initialFolderQuery = { query:record.filterQuery, rootKey:workspace.left.resourceRoot?.resourceKey, interactionEpoch:record.interactionEpoch };
    void mountEditorFilesBrowser({ container:browserHost, parentWindow:current.window, navigationOnly:true,
      sharedNavigationTarget:editorConsumer ? () => current.noteFilesTabs?.activeBrowser?.currentPane() : null,
      getLayoutScope:()=>({owner:state.accountId || state.username,workspace:state.workspace,surface:presentationId === "wiki" ? "wiki" : "editor"}),
      onDirectory:directoryChanged,
      onSelection:row => { if (stillCurrent() && row) {
        supersedePresentation();
        try {
          const resource = cache(row);
          if (resource.capabilities.children) { record.displayedRoot = null; record.directoryReady = false; retry.hidden = false; record.update(); }
          else if (!record.directoryReady) void directoryChanged(record.browser.getCurrentDirectory());
        } catch (error) { showError(error); }
      } },
      onConfirm:async (row, activation = {}) => {
        if (!stillCurrent()) return false;
        const origin = capturePickerOrigin();
        try {
          const resource = cache(row);
          if (resource.capabilities.open !== true) throw new Error('This resource cannot be opened in Editor.');
          await resourceOpener({ resourceRef:resource.ref, name:resource.name, origin, intent:activation.intent });
          return true;
        } catch (error) { showError(error); return false; }
      },
    }, stillCurrent).then(async browser => {
      if (!browser || !stillCurrent()) { browser?.dispose(); return; }
      record.browser = browser;
      await browser.open();
      if (!stillCurrent()) return;
      record.ready = true; await record.sync();
      if (!current.noteWorkspace?.left?.resourceRoot && stillCurrent()) await directoryChanged(browser.getCurrentDirectory());
      if (stillCurrent() && initialFolderQuery.query && record.directoryReady && !(editorConsumer && current.noteWorkspace.left.folderWorkspaceRoot)
        && initialFolderQuery.interactionEpoch === record.interactionEpoch
        && record.displayedRoot?.resourceKey === initialFolderQuery.rootKey) {
        await record.navigate(() => browser.search(initialFolderQuery.query), 'The Editor folder could not be searched.');
      }
      record.update();
    }).catch(showError);
    return element;
  }

  function customizeExplorer() {
    const places = context()?.noteFilesExplorer?.browser?.explorerLayout;
    if (places) return showExplorerCustomization([places]);
    context()?.window?.setStatus('Open Explorer to customize its sections.');
  }

  function manualExplorer(workspace) {
    const title = 'Instruction Manual';
    const selected = activeLeaf(workspace)?.docId;
    const tree = h('div', { class:'copal-file-tree copal-manual-tree', 'data-note-panel':'instruction-manual', role:'tree', 'aria-label':title });
    const canonical = new Map();
    for (const doc of state.docs) {
      const id = manualArticleId(doc);
      if (id && (!canonical.has(id) || doc.officialRef)) canonical.set(id,doc);
    }
    const articles = [...canonical].map(([id,doc])=>{
      const home = id === 'openclank-docs-home';
      return { doc, home, label:home ? 'Home' : officialTranslatedTitle(doc) || doc.properties?.title || displayName(doc) };
    }).sort((a,b)=>Number(b.home)-Number(a.home) || a.label.localeCompare(b.label));
    for (const {doc,label} of articles) {
      const active = doc.id === selected;
      tree.append(h('div', { class:`copal-file-entry${active ? ' active' : ''}` },
        h('button', { type:'button', class:'copal-file-row', role:'treeitem', title:label, 'aria-selected':String(active),
          tabindex:active ? '0' : '-1', 'data-manual-article':doc.id, onclick:() => {
            if (!manualWorkspace(workspace)) return;
            open(doc.id, {intent:'current', mode:'reading', resolvedDirty:true});
            if (shellViewport().narrow) {
              context().noteDrawer = null;
              render();
            } else context()?.window.root.querySelector(`[data-manual-article="${CSS.escape(doc.id)}"]`)?.focus({preventScroll:true});
          } }, fileGlyph(doc), h('span', { text:label }))));
    }
    tree.addEventListener('keydown',event=>{
      if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
      const items = [...tree.querySelectorAll('[role="treeitem"]')];
      const index = items.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : Math.max(0,Math.min(items.length - 1,index + (event.key === 'ArrowDown' ? 1 : -1)));
      event.preventDefault();
      items[next]?.focus();
    });
    return h('div', { class:'copal-side-body copal-explorer-overview' },
      h('section', { class:'copal-explorer-overview-docs', 'aria-label':title },
        h('h3', { text:title }),
        commandButton('Close Instruction Manual', () => closeExplorerWorkspace(workspace)),
        tree));
  }

  function sidebarKind(leaf) {
    if (leaf?.view === 'text') return 'files';
    return ['graph', 'wiki', 'files'].includes(editorTabView(leaf)) ? leaf.view : 'document';
  }

  function leftSidebarVisible(workspace, current, viewport, kind) {
    if (viewport.narrow) return current.noteDrawer === 'left';
    if (kind !== 'document') return workspace.left.open;
    return manualWorkspace(workspace, current) ? current.noteManualExplorerOpen !== false
      : current.noteImageExplorer?.left ?? workspace.left.open;
  }

  function createViewSidebar(workspace, leaf) {
    const kind = sidebarKind(leaf);
    if (kind === 'document') return leftSidebar(workspace);
    const title = {files:'Files', graph:'Graph', wiki:'Wiki'}[kind];
    const panel = h('aside', {
      id:'copal-notes-left-sidebar', class:'copal-notes-explorer', 'aria-label':title,
      'data-editor-sidebar':kind, 'data-leaf-id':leaf.id,
    });
    panel.style.setProperty('--copal-pane-width', workspace.left.width + 'px');
    const body = h('div', {class:'copal-side-body', 'data-editor-sidebar-body':''});
    if (kind === 'files') body.append(editorFilesExplorer(workspace));
    panel.append(h('header', {class:'copal-shell-side-header left'}, h('strong', {text:title})), body, resizeHandle('left',workspace));
    return panel;
  }

  function afterRender(shell, leaf) {
    // Focusing an already visible split keeps the editing surface and its
    // selection mounted. Exchange just the shared sidebar in that path.
    if (editorConsumer && shell?.isConnected) {
      const current = context(), workspace = current.noteWorkspace;
      const kind = sidebarKind(leaf);
      const existing = shell.querySelector(':scope > .copal-notes-explorer');
      const visible = leftSidebarVisible(workspace, current, shellViewport(), kind);
      const same = existing && (existing.dataset.editorSidebar || 'document') === kind
        && (!existing.dataset.editorSidebar || existing.dataset.leafId === leaf?.id);
      if (existing && (!visible || !same)) {
        existing.querySelector('.copal-sidebar-resize')?._copalResizeCleanup?.();
        existing.remove();
      }
      if (visible && !same) shell.querySelector(':scope > .copal-notes-main')?.before(createViewSidebar(workspace,leaf));
      shell.classList.toggle('left-closed', !visible);
    }
    onRendered?.(shell,leaf);
  }

  function leftSidebar(workspace) {
    const current = context();
    current.noteJournalPagingObserver?.disconnect();
    current.noteJournalPagingObserver = null;
    const binding=explorerBinding(workspace);
    const folderMode=binding==='folder';
    const aside = h('aside', { id:`copal-${presentationId}-left-sidebar`, class:'copal-notes-explorer', 'aria-label':binding === 'binder' && workspace.left.tab === 'files' ? 'Journal explorer' : 'Explorer', 'data-journal-explorer':binding === 'binder' && workspace.left.tab === 'files' ? 'true' : false });
    aside.style.setProperty('--copal-pane-width', `${workspace.left.width}px`);
    if (binding === 'manual') {
      aside.append(h('header', { class:'copal-shell-side-header left' }, h('strong', { text:'Explorer' })),
        manualExplorer(workspace),resizeHandle('left',workspace));
      return aside;
    }
    const closeMenu = (menu) => { if (menu?.open) menu.open = false; };
    const fileMenu = h('details', { class:'copal-editor-file-menu' });
    const summary = h('summary', { class:'copal-btn', 'aria-label':'Editor File menu', text:'File' });
    fileMenu.append(summary);
    const origin=capturePickerOrigin();
    const menuItems = [
      ['Open File', openFileFromPicker],
      ...(presentationId === 'notes' ? [
        ...deliverableCreationCommands(origin.current,workspace,()=>pickerOriginCurrent(origin)).map(command=>[command.label,command.run,command.reason]),
        ['New image…', createBlankImageFromEditor],
        ['Open image draft…', () => openImageDraftCopy(() => pickerOriginCurrent(origin))],
        ['Import image project…', () => importImageProject(() => pickerOriginCurrent(origin))],
      ] : []),
      ['Open Folder', openFolderFromPicker],
      ...(binding ? [[binding === 'binder' ? 'Close Journal' : 'Close Folder', () => closeFolderWorkspace(workspace)]] : []),
      ...(typeof createWikiArticle === 'function' ? [['New Wiki article', createWikiArticle]] : []),
      ['New from template', createFromTemplate],
      ['Insert template', insertTemplate],
      ['Choose template folder', configureTemplateFolder],
      ...(typeof importWikiMemes === 'function' ? [['Import native .memes', importWikiMemes]] : []),
      ...(typeof exportWikiMemes === 'function' ? [['Export native .memes', exportWikiMemes]] : []),
    ];
    const menu = h('div', { class:'copal-editor-file-menu-items', role:'menu', 'aria-label':'Editor File actions' });
    for (const [label, action, reason] of menuItems) {
      menu.append(h('button', { type:'button', role:'menuitem', text:label, disabled:Boolean(reason), title:reason || label, onclick:async () => {
        closeMenu(fileMenu);
        try { await action(); }
        catch (error) { if (pickerOriginCurrent(origin)) origin.window.setStatus(error.message || 'Editor action could not be completed.',true); }
      } }));
    }
    fileMenu.append(menu);
    const explorerOverflow = h('details', { class:'copal-file-menu copal-editor-explorer-overflow' });
    const explorerOverflowSummary = h('summary', { class:'copal-btn', text:'⋯', 'aria-label':'More Explorer actions', title:'More Explorer actions' });
    const explorerOverflowItems = h('div', { class:'copal-popover-menu', role:'menu', 'aria-label':'More Explorer actions' });
    const explorerMenuItem = (label, run, attrs = {}) => {
      const item = h('button', { type:'button', class:'copal-btn', role:'menuitem', text:label, ...attrs });
      item.addEventListener('click', () => { closeMenu(explorerOverflow); void run(); });
      return item;
    };
    const toggleHiddenFolders = () => { workspace.left.showDotFolders = !workspace.left.showDotFolders; persist(true); render(); };
    explorerOverflowItems.append(
      ...(!binding ? [explorerMenuItem('Customize Explorer', customizeExplorer)] : []),
      explorerMenuItem(workspace.left.showDotFolders ? 'Hide hidden folders' : 'Show hidden folders', toggleHiddenFolders, { 'aria-pressed':String(workspace.left.showDotFolders) }),
    );
    explorerOverflow.append(explorerOverflowSummary, explorerOverflowItems);
    const folderCommands = h('div');
    explorerOverflowItems.prepend(folderCommands);
    explorerOverflow.addEventListener('toggle', () => {
      if (!explorerOverflow.open) return;
      folderCommands.replaceChildren();
      const selected = context()?.noteFolderActions;
      if (workspace.left.binderContext) folderCommands.append(explorerMenuItem('New folder at Journal root', () => createFolder({parentPath:workspace.left.binderContext.descriptor.source.root.join('/')})));
      if (selected?.workspace !== workspace || !selected.row.isConnected) return;
      const request = {adapterContext:selected.adapter.capture()};
      folderCommands.append(h('strong',{text:selected.label}), ...selected.adapter.commands(request).map(command =>
        explorerMenuItem(command.label, async () => {
          try { await selected.adapter.execute(command.id, request); } catch (error) { context()?.window.setStatus(error.message,true); }
        }, {disabled:command.disabled === true})));
    });
    wirePopover(explorerOverflow);
    const sideHead = h('header', { class:'copal-shell-side-header left' },
      h('strong', { text: NOTES_PANELS[workspace.left.tab]?.label || 'Explorer' }),
      // Fallback while this applet's local menu module is loading.
      ...(context()?.noteWorkbenchMenu ? [] : [fileMenu]),
      iconCommandButton('file-plus', () => { const parent = workspace.left.binderContext && journalFolderState(workspace)?.selected; createNew(parent ? parent + '/Untitled' : null); }, { 'data-editor-create':'file', disabled:!!editorCreationReason(workspace), title:editorCreationReason(workspace) || editorNewPageLabel(workspace), 'aria-label':editorNewPageLabel(workspace) }),
      iconCommandButton('folder-plus', createFolder, { 'data-editor-create':'folder', disabled:!!editorCreationReason(workspace), title:editorCreationReason(workspace) || 'New folder', 'aria-label':'New folder' }),
      explorerOverflow);
    if (!binding && workspace.left.tab === 'files') {
      registerAdapter(sideHead.querySelector('strong'), {
        capture:() => capturePickerOrigin(),
        isCurrent:request => sideHead.isConnected && pickerOriginCurrent(request.adapterContext),
        commands:() => [{ id:'editor.customize-explorer', label:'Customize Explorer…', dialog:true }],
        execute:(command, request) => {
          if (command !== 'editor.customize-explorer' || !sideHead.isConnected || !pickerOriginCurrent(request.adapterContext)) return false;
          customizeExplorer();
          return true;
        },
      });
    }
    const binder = workspace.left.binderContext?.descriptor;
    const localPath=binder?.source.root || workspace.left.copalFolderRoot || [];
    const body = h('div', { class:'copal-side-body', 'data-note-panel':workspace.left.tab === 'files' ? false : workspace.left.tab });
    if (workspace.left.tab === 'files') {
      const corpus = binder?.source.corpus || (editorConsumer ? 'notes' : 'wiki');
      const prefix=localPath.length ? localPath.join('/')+'/' : '';
      const localBinding=(!editorConsumer && !folderMode) || binding==='copal' || binding==='binder';
      const folders = binder ? journalFolderState(workspace) : null;
      const page = binder ? journalPage(workspace) : null;
      const loadedById = page && new Map(state.docs.map(doc => [doc.id, doc]));
      const listing = page ? page.docs.map(row => {
        const loaded = loadedById.get(row.id);
        return loaded?.head === row.head ? {...loaded, updatedAt:row.updatedAt} : row;
      }).filter(doc => workspace.settings?.showTutorialFolder !== false || !isOfficialDocument(doc)) : null;
      const scopedDocs=localBinding ? (listing || explorerDocs()).filter(doc=>!isHostDocument(doc)
        && (doc.kind==='wiki' ? 'wiki' : 'notes')===corpus && doc.name.startsWith(prefix)
        && !(binder && doc.name.startsWith('TreeHouse/') && (doc.owner === 'shared' || isOfficialDocument(doc) || /^TreeHouse\/Courses\/courses\/[a-z0-9-]+-[a-f0-9]{12}\/(?:course\.json$|(?:lessons|work)\/)/.test(doc.name)))) : [];
      const allFolders = new Set();
      for (const doc of scopedDocs) {
        const parts = doc.name.split('/').slice(0, -1);
        for (let i = localPath.length + 1; i <= parts.length; i++) allFolders.add(parts.slice(0,i).join('/'));
      }
      for (const path of folders?.paths || []) {
        if (workspace.left.showDotFolders || path.split('/').every(part => !part.startsWith('.'))) allFolders.add([...localPath,path].join('/'));
      }
      const previousExpanded = new Set(workspace.left.expanded);
      const allExpanded = allFolders.size > 0 && [...allFolders].every(path => previousExpanded.has(path));
      const expand = () => {
        for (const path of allFolders) { if (allExpanded) previousExpanded.delete(path); else previousExpanded.add(path); }
        workspace.left.expanded = [...previousExpanded]; persist(); render();
      };
      if (localBinding) {
        explorerOverflowItems.append(
          explorerMenuItem('Manual order', () => { workspace.left.sort = 'manual'; persist(true); render(); }, { role:'menuitemradio', 'aria-checked':String(workspace.left.sort === 'manual') }),
          explorerMenuItem('Sort by name', () => { workspace.left.sort = 'name'; persist(true); render(); }, { role:'menuitemradio', 'aria-checked':String(workspace.left.sort === 'name') }),
          explorerMenuItem('Sort by modified', () => { workspace.left.sort = 'modified'; persist(true); render(); }, { role:'menuitemradio', 'aria-checked':String(workspace.left.sort === 'modified') }),
          explorerMenuItem('Open Timeline', () => open(TIMELINE_DOCUMENT.id)),
          explorerMenuItem(allExpanded ? 'Collapse all collections' : 'Expand all collections', expand),
        );
      }
      const chosen = workspace.left.selected.length
        ? scopedDocs.filter(doc => workspace.left.selected.includes(doc.id)) : [];
      if (chosen.length) {
        body.append(h('div', { class:'copal-file-selection', role:'status' }, h('span', { text:`${chosen.length} selected` }),
          commandButton('Clear', () => { workspace.left.selected = []; persist(true); render(); }),
          commandButton('Trash', async () => {
            if (deleteDocuments) await deleteDocuments(chosen);
            else for (const doc of chosen) await deleteDocument(doc);
            workspace.left.selected = []; persist(true);
          }, { class:'copal-btn danger' })));
      }
      body.classList.add('copal-explorer-overview');
      if (localBinding) {
        const name=binder?.displayName || localPath.at(-1);
        const listingSection = h('section',{class:'copal-explorer-overview-docs','aria-label':name},
          ...(name ? [h('h3',{text:name})] : []),
          ...(folders ? [h('small',{'data-journal-destination':'true',text:'New items in ' + (folders.selected || name)})] : []));
        if (!page?.loading || scopedDocs.length) listingSection.append(fileTree(scopedDocs,workspace,localPath,folders));
        if (page?.loading) listingSection.append(h('p', {role:'status', text:'Loading Journal pages…'}));
        if (page?.error) listingSection.append(h('p', {role:'alert', text:page.error.message || 'Journal pages are unavailable.'}));
        current.noteJournalPagingObserver?.disconnect();
        current.noteJournalPagingObserver = null;
        if (page?.error) {
          listingSection.append(commandButton('Retry', () => { void page.more(); render(); }, {disabled:page.loading}));
        } else if (page?.cursor && !page.loading) {
          const sentinel = h('div', {'aria-hidden':'true', style:'height:1px', 'data-journal-continuation':'true'});
          listingSection.append(sentinel);
          requestAnimationFrame(() => {
            if (!sentinel.isConnected || context() !== current || current.noteWorkspace !== workspace) return;
            const observer = new IntersectionObserver(entries => {
              if (!entries.some(entry => entry.isIntersecting)) return;
              observer.disconnect();
              if (sentinel.isConnected && context() === current && current.noteWorkspace === workspace) { void page.more(); }
            }, {rootMargin:'160px'});
            current.noteJournalPagingObserver = observer;
            observer.observe(sentinel);
          });
        }
        body.append(listingSection);
      } else body.append(editorFilesExplorer(workspace));
    } else if (workspace.left.tab === 'search') {
      const input = h('input', { class:'copal-note-search-input', type:'search', placeholder:'Search documents and properties…', 'aria-label':'Search documents', value:context().noteSearch || '' });
      const results = h('div', { class:'copal-search-results' });
      let indexMessage = needsFullIndex() ? 'Loading documents…' : '';
      const draw = () => {
        context().noteSearch = input.value;
        const query = input.value.trim().toLowerCase();
        // Search ALL documents, including those in hidden dot-folders.
        const allDocs = documents();
        const matches = query ? allDocs.map((doc) => {
          const source = String(doc.text || ''); const lower = source.toLowerCase(); const at = lower.indexOf(query);
          const metadata = `${JSON.stringify(doc.properties || {})} ${(doc.tags || []).join(' ')}`.toLowerCase();
          const nameScore = fuzzyScore(doc.name, query); const contentScore = at >= 0 ? 500 - Math.min(400, at) : metadata.includes(query) ? 450 : -1;
          const start = Math.max(0, at - 55); const snippet = at >= 0 ? source.slice(start, at + query.length + 85).replace(/\s+/g, ' ').trim() : '';
          return { doc, score:Math.max(nameScore, contentScore), snippet };
        }).filter((item) => item.score >= 0).sort((a, b) => b.score - a.score || a.doc.name.localeCompare(b.doc.name)).slice(0, 100) : [];
        results.replaceChildren(...matches.map(({ doc, snippet }) => {
          const hidden = isHiddenDoc(doc);
          const cls = 'copal-doc-row' + (hidden ? ' copal-doc-row--hidden' : '');
          return h('button', { class:cls, onclick:() => open(doc.id) },
            h('strong', { text:doc.name }),
            hidden ? h('small', { class:'copal-hidden-badge', text:'hidden' }) : null,
            snippet ? h('small', { text:snippet }) : null);
        }));
        if (indexMessage) results.append(h('p', {role:'status', text:indexMessage}));
        else if (query && !matches.length) results.append(h('p', { class:'copal-empty-inline', text:'No matches' }));
      };
      input.addEventListener('input', draw); body.append(input, results); draw();
      if (indexMessage) {
        void loadFullIndex().then(loaded => {
          if (loaded && input.isConnected) { indexMessage = ''; draw(); }
        }).catch(error => {
          if (input.isConnected) { indexMessage = error.message; draw(); }
        });
      }
    } else if (['properties', 'links', 'outline'].includes(workspace.left.tab)) {
      const doc = inspectorDoc(workspace);
      if (!doc) body.append(h('p', { class:'copal-empty-inline', text:'No active document.' }));
      else if (doc.virtual) body.append(h('p', { class:'copal-empty-inline', text:'Timeline is a canonical database view.' }));
      else if (workspace.left.tab === 'properties') body.append(propertiesPane(doc));
      else if (workspace.left.tab === 'links') body.append(linksPane(doc));
      else body.append(outlinePane(doc, workspace));
    } else if (workspace.left.tab === 'recent') {
      appendRecentDocuments(body, workspace);
    }
    const handle = resizeHandle('left', workspace);
    aside.append(sideHead, body);
    if (binding === 'binder' && manualFooter) aside.append(manualFooter());
    aside.append(handle);
    return aside;
  }

  function resizeHandle(side, workspace) {
    const minimum = side === 'left' ? 150 : 190; const maximum = side === 'left' ? 420 : 480;
    const handle = h('div', { class:`copal-sidebar-resize ${side}`, role:'separator', tabindex:'0', 'aria-label':`Resize ${side} Editor sidebar`, 'aria-orientation':'vertical', 'aria-valuemin':minimum, 'aria-valuemax':maximum, 'aria-valuenow':workspace[side].width });
    let activePointerId = null; let startX = 0; let startWidth = workspace[side].width; let frame = 0; let pending = null;
    let finishActive = () => {};
    handle._copalResizeCleanup = () => finishActive();
    const apply = (value) => {
      workspace[side].width = Math.max(minimum, Math.min(maximum, value));
      handle.setAttribute('aria-valuenow', String(Math.round(workspace[side].width)));
      const shell = handle.closest('.copal-notes-workspace');
      const pane = shell?.querySelector(side === 'left' ? '.copal-notes-explorer' : '.copal-notes-right-sidebar');
      pane?.style.setProperty('--copal-pane-width', `${workspace[side].width}px`);
    };
    handle.addEventListener('keydown', (event) => {
      const delta = event.key === 'ArrowLeft' ? -12 : event.key === 'ArrowRight' ? 12 : 0;
      const next = event.key === 'Home' ? minimum : event.key === 'End' ? maximum : null;
      if (!delta && next == null) return;
      event.preventDefault(); apply(next == null ? workspace[side].width + (side === 'right' ? -delta : delta) : next); persist(true);
    });
    handle.addEventListener('pointerdown', (event) => {
      if (activePointerId != null || event.isPrimary === false || (event.button != null && event.button !== 0)) return;
      event.preventDefault(); activePointerId = event.pointerId; startX = event.clientX; startWidth = workspace[side].width;
      try { handle.setPointerCapture(event.pointerId); } catch (_) {}
      const move = (next) => {
        if (next.pointerId !== activePointerId) return;
        pending = startWidth + (side === 'right' ? startX - next.clientX : next.clientX - startX);
        if (!frame) frame = (globalThis.requestAnimationFrame || ((callback) => setTimeout(callback, 0)))(() => { frame = 0; if (pending != null) { apply(pending); pending = null; } });
      };
      const finish = (next) => {
        if (next?.pointerId != null && next.pointerId !== activePointerId) return;
        if (frame) { globalThis.cancelAnimationFrame?.(frame); frame = 0; }
        if (pending != null) { apply(pending); pending = null; }
        const pointerId = activePointerId; activePointerId = null;
        finishActive = () => {};
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', finish); handle.removeEventListener('pointercancel', finish); handle.removeEventListener('lostpointercapture', finish); window.removeEventListener('blur', finish);
        try { if (pointerId != null) handle.releasePointerCapture?.(pointerId); } catch (_) {}
        persist(true);
      };
      finishActive = finish;
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', finish); handle.addEventListener('pointercancel', finish); handle.addEventListener('lostpointercapture', finish); window.addEventListener('blur', finish, { once:true });
    });
    return handle;
  }

  function paneImages(group) {
    return createOrbImageDrop({
      capture() {
        const owner=context(), scope=currentScope(owner), generation=state.filesGeneration;
        return {id:group.id,scope:bufferScope(owner),current:() => Boolean(owner && scope && owner===context() &&
          currentScope(owner)===scope && generation===state.filesGeneration && owner.window.visible &&
          // Adding a document normalizes the tree and replaces group objects.
          owner.noteWorkspace && findWorkspaceGroup(owner.noteWorkspace,group.id))};
      },
      validate:validateEditorTransfer, openResource:resourceOpener, openLocal:openBlankImage,
      async stat(ref,transfer) {
        const response=await filesFacadeClient.stat(ref), row=response?.resource || response;
        // Files scopes selection keys by username and Files workspace.
        const identity=normalizeAuthorizedResource(row,{accountScope:transfer.owner,workspaceScope:transfer.workspace});
        return {...identity,mime:row.mime_type,size:row.size};
      },
      report:(message,error) => context()?.window?.setStatus(message,error),
    });
  }

  function groupTabs(group, workspace, docs, shellState) {
    const bar = h('div', { class:'copal-note-tabs' });
    const ownsShellControls = shellState.controlGroupId === group.id;
    const tablist = h('div', { class:'copal-note-tab-scroll', role:'tablist', 'aria-label':'Open Editor tabs' });
    bar.append(tablist);
    const owner = context();
    const scope = currentScope(owner);
    const recentlyClosed = () => JSON.stringify([workspace.closed, Object.keys(workspace.closedImageRecovery || {})]);
    const tabStripCurrent = request => request.adapterContext && tablist.isConnected && context() === owner
      && owner.window.visible && owner.noteWorkspace === workspace && currentScope(owner) === scope
      && findWorkspaceGroup(workspace, group.id) === group && request.adapterContext.closed === recentlyClosed();
    const blank = node => node === tablist || Boolean(node.closest?.('[data-editor-tab-empty]'));
    if (editorConsumer) {
      tablist.addEventListener('dblclick', event => {
        if (blank(event.target)) void openFilesTab({ groupId:group.id, newTab:true });
      });
    }
    registerAdapter(tablist, {
      hitTest:blank,
      capture:() => editorConsumer || activeGroup(workspace)?.id === group.id && (workspace.closed.length || Object.keys(workspace.closedImageRecovery || {}).length)
        ? { closed:recentlyClosed(), canReopen:activeGroup(workspace)?.id === group.id &&
          Boolean(workspace.closed.length || Object.keys(workspace.closedImageRecovery || {}).length) } : null,
      isCurrent:tabStripCurrent,
      commands:request => [
        ...(editorConsumer ? [{ id:'editor.new-files-tab', label:'New Files Tab' }] : []),
        ...(request.adapterContext.canReopen ? [{ id:'editor.reopen-closed', label:'Reopen closed tab' }] : []),
      ],
      execute:(command, request) => {
        if (!tabStripCurrent(request)) return false;
        if (command === 'editor.new-files-tab') return openFilesTab({ groupId:group.id, newTab:true });
        if (command !== 'editor.reopen-closed' || !request.adapterContext.canReopen || activeGroup(workspace)?.id !== group.id) return false;
        reopenClosed();
        return true;
      },
    });
    for (const leaf of group.tabs) {
      if (editorConsumer && !leaf.docId) {
        const [label, icon] = { files:['Files','folder'], text:['Text','text'], graph:['Graph','graph'], wiki:['Wiki','book'] }[leaf.view];
        const selected = leaf.id === group.activeLeafId;
        const close = () => requestCloseLeaves([leaf]);
        const tab = h('div', {
          class:`copal-note-tab${selected ? ' active' : ''}`, role:'tab', 'aria-selected':String(selected),
          'data-leaf-id':leaf.id, ['data-editor-' + leaf.view + '-tab']:leaf.id,
        },
        h('button', { class:'copal-note-tab-label', title:label, 'aria-label':label, onclick:() => setActive(group.id, leaf.id) },
          iconSpan(uiIcon(icon, 16), 'copal-file-kind'), h('span', { text:label })),
        h('button', { class:'copal-note-tab-close', text:'×', 'aria-label':`Close ${label} tab`, onclick:close }));
        const current = () => tab.isConnected && owner.window.visible && !owner.window.body.hidden
          && context() === owner && currentScope(owner) === scope && findWorkspaceLeaf(owner.noteWorkspace, leaf.id) === leaf;
        registerAdapter(tab, {
          hitTest:node => node.closest('.copal-note-tab-close') ? 'native' : true,
          capture:() => current() ? { leafId:leaf.id } : null,
          isCurrent:current,
          commands:() => [{ id:'copal-tab-close', label:'Close tab' },
            { id:'copal-tab-split-right', label:'Split right' }, { id:'copal-tab-split-below', label:'Split below' }],
          execute:command => {
            if (!current()) return false;
            if (command === 'copal-tab-close') return close();
            if (command === 'copal-tab-split-right') return splitActive('horizontal', group.id, leaf.id);
            if (command === 'copal-tab-split-below') return splitActive('vertical', group.id, leaf.id);
            return false;
          },
        });
        tab.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); void close(); } });
        tablist.append(tab);
        continue;
      }
      const doc = docs.find((item) => item.id === leaf.docId); if (!doc) continue;
      const tabDirty = Boolean(context()?.noteDrafts?.has(doc.id) || context()?.noteBuffers?.get(doc.id)?.state?.().dirty);
      const tab = h('div', { class:`copal-note-tab${leaf.id === group.activeLeafId ? ' active' : ''}${leaf.pinned ? ' pinned' : ''}`, role:'tab', 'aria-selected':String(leaf.id === group.activeLeafId), draggable:'true', 'data-leaf-id':leaf.id },
        h('button', { class:'copal-note-tab-label', title:doc.name, 'aria-label':`Open ${doc.name}${doc.readOnly ? ', read only' : ''}`, onclick:() => setActive(group.id, leaf.id) }, fileGlyph(doc), h('span', { text:`${displayName(doc)}${doc.readOnly ? ' · RO' : ''}` })),
        h('span', { class:'copal-note-tab-state', 'aria-label':tabDirty ? 'Unsaved changes' : 'Saved', title:tabDirty ? 'Unsaved changes' : 'Saved', text:tabDirty ? '●' : '' }),
        h('button', { class:'copal-note-tab-pin', text:leaf.pinned ? '●' : '○', title:leaf.pinned ? 'Unpin tab' : 'Pin tab', 'aria-pressed':String(leaf.pinned), onclick:() => { leaf.pinned = !leaf.pinned; persist(true); render(); } }),
        h('button', { class:'copal-note-tab-close', text:'×', disabled:leaf.pinned, 'aria-label':`Close ${doc.name}`, onclick:async () => {
          await requestCloseLeaves([leaf]);
        } }));
      registerAdapter(tab, {
        hitTest:node => node.closest('.copal-note-tab-close,.copal-note-tab-pin') ? 'native' : true,
        capture:() => Object.freeze({
          current:context(), workspace, scope:currentScope(context()), leafId:leaf.id, docId:doc.id,
          groupId:group.id, name:doc.name, head:String(doc.head || ''), readOnly:doc.readOnly === true,
          pinned:leaf.pinned === true,
          generation:Number(state.filesGeneration||state.contextEpoch||0),
          graphResource:graphResourceForDocument(doc),localRevision:workbenchLocalRevision(context(),doc.id),
          otherLeaves:Object.freeze(group.tabs.filter((item) => item.id !== leaf.id).map((item) => Object.freeze({ id:item.id, docId:item.docId, pinned:item.pinned === true }))),
          groups:Object.freeze(workspaceGroups(workspace).filter((item) => item.id !== group.id).map((item) => String(item.id))),
        }),
        commands:(request) => {
          const captured = request?.adapterContext;
          if (!captured) return [];
          const closableOthers = captured.otherLeaves.filter((item) => !item.pinned);
          return [
            {id:'editor.code-graph',label:CODE_GRAPH_LABEL,disabled:Boolean(graphDisabledReason(captured.graphResource?[captured.graphResource]:[]))},
            {id:'editor.reveal-files',label:'Reveal in Files',disabled:!captured.graphResource},
            ...(!captured.pinned ? [{ id:'copal-tab-close', label:'Close tab' }] : []),
            ...(closableOthers.length ? [{ id:'copal-tab-close-others', label:'Close other tabs' }] : []),
            { id:captured.pinned ? 'copal-tab-unpin' : 'copal-tab-pin', label:captured.pinned ? 'Unpin tab' : 'Pin tab' },
            { id:'copal-tab-split-right', label:'Split right' },
            { id:'copal-tab-split-below', label:'Split below' },
            ...captured.groups.map(groupId => ({ id:`copal-tab-move-group:${encodeURIComponent(groupId)}`, label:'Move to pane ' + (workspaceGroups(workspace).findIndex(pane => pane.id === groupId) + 1) })),
          ].filter(item => !item.disabled);
        },
        execute:async (command, request) => {
          const captured = request?.adapterContext;
          const resolveTarget = ({ checkDom = true, checkRevision = true, checkPinned = true } = {}) => {
            const currentContext = context();
            const currentWorkspace = currentContext?.noteWorkspace;
            const currentLeaf = captured && findWorkspaceLeaf(currentWorkspace, captured.leafId);
            const currentGroup = currentLeaf && groupForLeaf(currentWorkspace, currentLeaf.id);
            const currentDoc = captured && state.docs.find((item) => item.id === captured.docId);
            if (!captured || captured.current !== currentContext || captured.workspace !== currentWorkspace || currentWorkspace !== workspace
              || captured.scope !== currentScope(currentContext) || !currentLeaf || currentLeaf.docId !== captured.docId
              || currentGroup?.id !== captured.groupId || !currentDoc
              || checkDom && !tab.isConnected
              || checkRevision && (currentDoc.name !== captured.name || String(currentDoc.head || '') !== captured.head || (currentDoc.readOnly === true) !== captured.readOnly)
              || checkPinned && (currentLeaf.pinned === true) !== captured.pinned) {
              throw new Error('This Editor tab changed. Reopen its menu and try again.');
            }
            return { workspace:currentWorkspace, leaf:currentLeaf, group:currentGroup, doc:currentDoc };
          };
          const target = resolveTarget();
          if(command==='editor.code-graph'||command==='editor.reveal-files'){
            const current=g=>{
              try{const fresh=resolveTarget();return fresh.doc===target.doc&&captured.generation<=g
                && g===Number(state.filesGeneration||state.contextEpoch||0)
                && workbenchLocalRevision(context(),captured.docId)===captured.localRevision
                && context()?.window?.visible===true;}
              catch{return false;}
            };
            if(!current(captured.generation))throw new Error('The captured Editor resource changed. Reopen its menu.');
            if(command==='editor.reveal-files'){await showResourceInFiles(captured.graphResource.resource_ref);return true;}
            await openEditorCodeGraph(captured.graphResource,{generation:captured.generation,current,
              dirty:Boolean(context().noteDrafts?.has(captured.docId)||context().noteBuffers?.get(captured.docId)?.state?.().dirty)});return true;
          }
          if (command === 'copal-tab-pin' || command === 'copal-tab-unpin') {
            if (command === 'copal-tab-pin' && target.leaf.pinned || command === 'copal-tab-unpin' && !target.leaf.pinned) throw new Error('This Editor tab changed. Reopen its menu and try again.');
            target.leaf.pinned = command === 'copal-tab-pin';
            persist(true); render();
            return true;
          }
          if (command === 'copal-tab-split-right' || command === 'copal-tab-split-below') {
            const orientation = command === 'copal-tab-split-right' ? 'horizontal' : 'vertical';
            return splitActive(orientation, target.group.id, target.leaf.id);
          }
          if (command.startsWith('copal-tab-move-group:')) {
            const targetGroupId = decodeURIComponent(command.slice('copal-tab-move-group:'.length));
            if (!captured.groups.includes(targetGroupId) || !findWorkspaceGroup(target.workspace, targetGroupId)) throw new Error('The destination tab group changed. Reopen the menu and try again.');
            if (moveWorkspaceLeaf(target.workspace, target.leaf.id, targetGroupId)) { persist(true); render(); }
            return true;
          }
          if (command === 'copal-tab-close') {
            if (target.leaf.pinned) return true;
            await requestCloseLeaves([target.leaf]);
            return true;
          }
          if (command === 'copal-tab-close-others') {
            const closable = captured.otherLeaves.filter((item) => !item.pinned);
            const live = closable.map((item) => ({ captured:item, leaf:findWorkspaceLeaf(target.workspace, item.id) }));
            if (live.some(({ captured:item, leaf:currentLeaf }) => !currentLeaf || currentLeaf.docId !== item.docId || groupForLeaf(target.workspace, currentLeaf.id)?.id !== captured.groupId || currentLeaf.pinned)) {
              throw new Error('The other tabs changed. Reopen the menu and try again.');
            }
            await requestCloseLeaves(live.map(({ leaf:other }) => other));
            return true;
          }
          return false;
        },
      });
      tab.addEventListener('auxclick', async (event) => {
        if (event.button !== 1 || leaf.pinned) return;
        event.preventDefault(); await requestCloseLeaves([leaf]);
      });
      tab.addEventListener('dragstart', (event) => event.dataTransfer.setData('text/x-copal-note-leaf', leaf.id));
      tab.addEventListener('dragover', (event) => {
        const internalRaw = event.dataTransfer?.getData?.(FILES_TRANSFER_MIME);
        const hasInternal = [...(event.dataTransfer?.types || [])].includes(FILES_TRANSFER_MIME);
        if (internalRaw || hasInternal) {
          event.preventDefault();
          const checked = validateEditorTransfer(internalRaw, { sourceKind:'file' });
          if (checked.ok && checked.payload.sources.length === 1) { event.dataTransfer.dropEffect = 'copy'; }
          else event.dataTransfer.dropEffect = 'none';
          return;
        }
        if (event.dataTransfer?.types?.includes?.('text/x-copal-note-leaf')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }
        else event.dataTransfer.dropEffect = 'none';
      });
      tab.addEventListener('drop', (event) => {
        const internalRaw = event.dataTransfer?.getData?.(FILES_TRANSFER_MIME);
        const hasInternal = [...(event.dataTransfer?.types || [])].includes(FILES_TRANSFER_MIME);
        if (internalRaw || hasInternal) {
          event.preventDefault();
          const checked = validateEditorTransfer(internalRaw, { sourceKind:'file' });
          if (!checked.ok || checked.payload.sources.length !== 1) {
            context()?.window?.setStatus(checked.reason || 'This Files drop cannot open a resource.', true); return;
          }
          void openFilesResourceDrop(checked.payload.sources[0], checked.context).catch(error => context()?.window?.setStatus(error?.message || 'Files resource could not be opened.', true));
          return;
        }
        event.preventDefault(); const source = event.dataTransfer.getData('text/x-copal-note-leaf');
        const index = group.tabs.findIndex((item) => item.id === leaf.id);
        if (source && moveWorkspaceLeaf(workspace, source, group.id, index)) { persist(true); render(); }
      });
      tablist.append(tab);
    }
    const otherGroups = () => workspaceGroups(workspace).filter((candidate) => candidate.id !== group.id);
    const moveToGroupItems = (leafId) => otherGroups().map(target => commandButton(
      'Move to pane ' + (workspaceGroups(workspace).indexOf(target) + 1),
      () => { if (moveWorkspaceLeaf(workspace, leafId, target.id)) { persist(true); render(); } },
    ));
    const openNote = () => showChooser({ title:'Open note in this group', choose:(doc) => {
      if (context() !== owner || currentScope(owner) !== scope || findWorkspaceGroup(workspace, group.id) !== group) return;
      const leaf = openWorkspaceDocument(workspace, doc, { groupId:group.id, intent:'newTab' });
      if (leaf) setActive(group.id, leaf.id);
    } });
    if (editorConsumer) tablist.append(h('span', { class:'copal-note-tab-empty', 'data-editor-tab-empty':'', 'aria-hidden':'true' }));
    const isSinglePanel = ['graph','wiki'].includes(editorTabView(group.tabs.find(tab => tab.id === group.activeLeafId)));
    const groups = workspaceGroups(workspace);
    const groupNumber = groups.indexOf(group) + 1;
    const paneLeaf = group.tabs.find(tab => tab.id === group.activeLeafId);
    const isSplit = groups.length > 1;
    const label = editorConsumer ? 'Split view and tab group actions' : 'Tab group actions';
    const groupMenu = wirePopover(h('details', { class:'copal-leaf-menu copal-group-menu' },
      h('summary', { text:editorConsumer ? 'Split' : '⋯', title:label, 'aria-label':label, 'data-orb-split-menu':'' }),
      h('div', { class:'copal-popover-menu' },
      ...[['right','horizontal'],['below','vertical']].map(([direction, orientation]) =>
        commandButton('Split ' + direction + (isSinglePanel ? ' · open a file' : ''), () => splitActive(orientation, group.id),
          {'data-orb-split':direction})),
      ...otherGroups().map(target => commandButton('Focus pane ' + (groups.indexOf(target) + 1), () => {
        setActive(target.id, target.activeLeafId);
        focusSplitTab(target.activeLeafId);
      }, {'data-orb-focus-pane':target.id})),
      ...(editorConsumer ? [commandButton('Open note', openNote), commandButton('Open images…', () => paneImages(group).pick(), {'data-orb-open-images':''})] : []),
      ...(isSplit && paneLeaf && !paneLeaf.pinned
        ? [commandButton('Close active tab', () => requestCloseLeaves([paneLeaf]))] : []),
      ...moveToGroupItems(group.activeLeafId),
      commandButton('Close other tabs', async () => {
        const activeId = group.activeLeafId; const candidates = group.tabs.filter((leaf) => leaf.id !== activeId && !leaf.pinned);
        await requestCloseLeaves(candidates);
      }),
      commandButton('Close tab group', async () => {
        await requestCloseLeaves(group.tabs.filter(leaf => !leaf.pinned));
      }, {'data-orb-close-pane':'', 'aria-label':'Close pane ' + groupNumber}))));
    const controls = h('div', { class:'copal-tab-group-controls', role:'group', 'aria-label':'Pane ' + groupNumber + ' controls' },
      editorConsumer
        ? commandButton('+', () => openFilesTab({ groupId:group.id, newTab:true }), { title:'New Files Tab', 'aria-label':'New Files Tab', 'data-editor-new-files-tab':'' })
        : commandButton('+', openNote, { title:'Open note', 'aria-label':'Open note' }),
      groupMenu);
    const rightSlot = h('div', { class:'copal-shell-tab-slot right', 'data-shell-slot':'right' });
    if (isSplit && paneLeaf && !['files','graph','wiki'].includes(paneLeaf.view)) {
      const details = commandButton('Details', () => {
        if (bar.isConnected && group.activeLeafId === paneLeaf.id) toggleSidebar('right', { groupId:group.id, leafId:paneLeaf.id });
      }, {
        class:'copal-btn copal-shell-toggle right',
        'data-pane-details':group.id,
        'aria-controls':`copal-${presentationId}-right-sidebar`,
      });
      syncShellControl(details, ownsShellControls && shellState.rightVisible, 'tabs');
      rightSlot.append(details);
    } else if (!isSplit && ownsShellControls && !['files','graph','wiki'].includes(paneLeaf?.view) && (shellState.compact || !shellState.rightVisible)) {
      rightSlot.append(shellState.controls.right);
    }
    bar.append(controls, rightSlot); return bar;
  }

  function textLanding(group, leaf, workspace, docs) {
    const owner = context(), scope = currentScope(owner);
    const isCurrent = () => context() === owner && currentScope(owner) === scope &&
      owner.noteWorkspace === workspace && group.activeLeafId === leaf.id && findWorkspaceGroup(workspace, group.id) === group;
    const run = action => () => {
      if (!isCurrent()) return;
      if (workspace.activeLeafId !== leaf.id) setActive(group.id, leaf.id);
      return action();
    };
    const landing = h('section', {class:'copal-text-start', 'data-editor-text-landing':''},
      h('h2', {text:'Open a file'}),
      h('div', {class:'copal-text-start-actions'},
        commandButton('Open file…', run(() => openFileFromPicker({isContextCurrent:isCurrent}))),
        commandButton('Open folder…', run(() => openFolderFromPicker({isContextCurrent:isCurrent}))),
        commandButton('Browse files', run(() => openFilesTab({groupId:group.id})))));
    const recent = scope ? recentDocuments(workspace, docs).slice(0, 6) : [];
    if (recent.length) {
      landing.append(h('h3', {text:'Recent documents'}),
        h('div', {class:'copal-text-start-recent'}, ...recent.map(doc =>
          commandButton(displayName(doc).split(/[/\\]/).pop(), run(() => open(doc.id)), {class:'copal-doc-row'}))));
    }
    return landing;
  }

  function renderNode(node, workspace, docs, shellState) {
    if (node.type === 'group') {
      const group = h('section', { class:`copal-note-group${node.tabs.some((leaf) => leaf.id === workspace.activeLeafId) ? ' active-group' : ''}`, 'data-group-id':node.id, role:'region', 'aria-label':'Editor pane ' + (workspaceGroups(workspace).indexOf(node) + 1) });
      const active = node.tabs.find((leaf) => leaf.id === node.activeLeafId) || node.tabs[0] || null;
      if (active && node.activeLeafId !== active.id) node.activeLeafId = active.id;
      if (editorConsumer) {
        paneImages(node).bind(group);
        group.append(groupTabs(node, workspace, docs, shellState));
      }
      const body = h('div', { class:'copal-note-group-body' });
      if (editorConsumer && active?.view === 'files') {
        body.append(filesTabPanel(context(), active));
      } else if (editorConsumer && active?.view === 'text') {
        body.append(textLanding(node, active, workspace, docs));
      } else if (editorConsumer && ['graph','wiki'].includes(editorTabView(active))) {
        body.append(editorModePanel(active.view));
        const focusGroup = () => {
          if (workspace.activeLeafId === active.id || !activateWorkspaceLeaf(workspace, node.id, active.id)) return;
          const current = context();
          syncSelectionToModel(workspace);
          current.window.body.querySelectorAll('.copal-note-group').forEach(el => el.classList.toggle('active-group', el === group));
          bindKeys(workspace, null);
          void syncFilesTabs(current, workspace);
          afterRender?.(current.noteShellCache?.shell, active);
          persist(true);
        };
        for (const type of ['focusin','pointerdown']) body.addEventListener(type, focusGroup, true);
      } else if (active) {
        const doc = docs.find((item) => item.id === active.docId);
        if (doc) body.append(renderLeaf(active, doc, workspace, node));
        const actions = active.image && context().noteLeafViews.get(active.id)?.photoActions;
        if (actions) {
          const menu = wirePopover(h('details', { class:'copal-leaf-menu orb-image-menu' },
            h('summary', { title:'Image editor','aria-label':'Image' },
              iconSpan(uiIcon('image',16),'copal-file-kind'), h('span', {text:'Image'})), actions));
          menu.addEventListener('click', event => {
            if (event.target.closest('button')) menu.open = false;
          });
          group.querySelector('.copal-tab-group-controls').prepend(menu);
        }
      } else if (!workspaceLeaves(workspace).length) body.append(emptyWorkspace(workspace));
      else body.append(h('div', { class:'copal-empty' }, h('p', { text:'This tab group is empty.' }), commandButton('Open note', () => showChooser({ choose:(doc) => { openWorkspaceDocument(workspace, doc, { groupId:node.id }); persist(true); render(); } }))));
      group.addEventListener('dragover', (event) => event.preventDefault());
      group.addEventListener('drop', (event) => {
        const leafId = event.dataTransfer.getData('text/x-copal-note-leaf');
        if (leafId && moveWorkspaceLeaf(workspace, leafId, node.id)) { event.preventDefault(); persist(true); render(); }
      });
      group.append(body); return group;
    }
    const renderedOrientation = node.orientation;
    const split = h('div', { class:`copal-note-split ${renderedOrientation}`, 'data-split-id':node.id, 'data-stored-orientation':node.orientation });
    node.children.forEach((child, index) => {
      const wrap = h('div', { class:'copal-note-split-child', style:`flex-basis:${node.sizes[index] || 50}%` }, renderNode(child, workspace, docs, shellState));
      split.append(wrap);
      if (index >= node.children.length - 1) return;
      const handle = h('div', { class:'copal-note-splitter', role:'separator', tabindex:'0', 'aria-label':`Resize ${renderedOrientation} split`, 'aria-orientation':renderedOrientation === 'horizontal' ? 'vertical' : 'horizontal', 'aria-valuemin':'15', 'aria-valuemax':'85', 'aria-valuenow':String(Math.round(node.sizes[0])) });
      handle.addEventListener('keydown', (event) => {
        const negative = renderedOrientation === 'horizontal' ? event.key === 'ArrowLeft' : event.key === 'ArrowUp';
        const positive = renderedOrientation === 'horizontal' ? event.key === 'ArrowRight' : event.key === 'ArrowDown';
        if (!negative && !positive) return; event.preventDefault();
        resizeWorkspaceSplit(workspace, node.id, node.sizes[0] + (negative ? -5 : 5)); handle.setAttribute('aria-valuenow', String(Math.round(node.sizes[0]))); persist(true); render();
      });
      handle.addEventListener('pointerdown', (event) => {
        event.preventDefault(); handle.setPointerCapture(event.pointerId);
        const rect = split.getBoundingClientRect();
        const move = (next) => {
          const value = renderedOrientation === 'horizontal' ? ((next.clientX - rect.left) / rect.width) * 100 : ((next.clientY - rect.top) / rect.height) * 100;
          if (resizeWorkspaceSplit(workspace, node.id, value)) {
            handle.setAttribute('aria-valuenow', String(Math.round(node.sizes[0])));
            split.children[0].style.flexBasis = `${node.sizes[0]}%`; split.children[2].style.flexBasis = `${node.sizes[1]}%`;
          }
        };
        const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); persist(true); };
        handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
      });
      split.append(handle);
    });
    return split;
  }

  function leafHeader(cache, leaf, doc, workspace, group) {
    const parts = doc.name.split('/');
    const manualArticle = editorConsumer && isManualArticle(doc);
    const breadcrumb = h('div', { class:'copal-note-breadcrumb', 'aria-label':'Document path' });
    breadcrumb.title = doc.name;
    breadcrumb.append(fileGlyph(doc));
    if (parts.length > 1 || manualArticle) breadcrumb.append(h('span', { class:'copal-breadcrumb-parent', text:manualArticle ? 'Instruction Manual' : parts.slice(0, -1).join(' / ') }), h('span', { text:' / ', 'aria-hidden':'true' }));
    const resourceRef = String(doc.resourceRef || doc.resource?.locator?.opaqueRef || '').trim();
    const resourceReadOnly = Boolean(resourceRef);
    const hostFile = isHostDocument(doc);
    const historyResource = hostHistoryResourceForDocument(doc);
    const historyButton = historyResource
      ? commandButton('History', () => { void openEditorResourceHistory(doc); })
      : commandButton('History', () => showHistory(doc));
    if (doc.readOnly) {
      const menu = wirePopover(h('details', { class:'copal-leaf-menu' }, h('summary', { text:'⋯', title:'Knowledge note actions', 'aria-label':'Knowledge note actions' }), h('div', { class:'copal-popover-menu' },
        ...(historyResource || !resourceReadOnly ? [historyButton] : []),
        ...(canMakeEditableWikiCopy(doc) ? [commandButton('Make editable copy', () => startEditableWikiCopy(doc))] : []),
        ...(resourceReadOnly ? [commandButton('Show in Files', () => { void showResourceInFiles(resourceRef); })] : []),
        commandButton('Split right', () => splitActive('horizontal', group.id, leaf.id)),
        commandButton('Split below', () => splitActive('vertical', group.id, leaf.id)),
        ...workspaceGroups(workspace).filter((target) => target.id !== group.id).map(target => commandButton(
          'Move to pane ' + (workspaceGroups(workspace).indexOf(target) + 1),
          () => { if (moveWorkspaceLeaf(workspace, leaf.id, target.id)) { persist(true); render(); } },
        )),
        commandButton('Reveal in Editor', () => {
          if (manualArticle) {
            open(doc.id,{leafId:leaf.id,manualEntry:true});
            showExplorer(true);
          } else {
            workspace.left.open = true; workspace.left.tab = 'files'; revealInExplorer(doc, workspace); persist(true); render();
          }
        }))));
      const title = manualArticle && manualArticleId(doc) === 'openclank-docs-home'
        ? 'Home' : officialTranslatedTitle(doc) || (manualArticle && doc.properties?.title) || parts.at(-1);
      breadcrumb.append(h('strong', { class:'copal-inline-title', text:title }));
      cache.header.replaceChildren(breadcrumb, h('span', { class:'copal-leaf-mode', text:'Read only' }), menu);
      return;
    }
    const fileName = parts.at(-1); const extension = /\.[A-Za-z0-9]+$/.exec(fileName)?.[0] || '';
    const title = hostFile
      ? h('strong', { class:'copal-inline-title', text:fileName, title:doc.name, 'aria-label':'File name' })
      : h('input', { class:'copal-inline-title', value:displayName(doc), 'aria-label':'Note title' });
    if (!hostFile) title.addEventListener('change', async () => {
      const entered = title.value.trim();
      const nextFile = entered && /\.[A-Za-z0-9]+$/.test(entered) ? entered : `${entered}${extension}`;
      const name = [...parts.slice(0, -1), nextFile].filter(Boolean).join('/');
      if (!entered) { title.value = displayName(doc); return; }
      if (name !== doc.name) {
        try { await renameNote(doc, name); }
        catch (error) { title.value = displayName(doc); context().window.setStatus(error.message, true); }
      }
    });
    const menu = wirePopover(h('details', { class:'copal-leaf-menu' }, h('summary', { text:'⋯', title:hostFile ? 'File actions' : 'Note actions', 'aria-label':hostFile ? 'File actions' : 'Note actions' }), h('div', { class:'copal-popover-menu' },
      ...(doc.sourceKind === 'host' && doc.kind !== 'markdown'
        ? [commandButton('Source mode', () => { setWorkspaceLeafMode(workspace, leaf.id, 'source'); persist(true); render(); })]
        : [commandButton(doc.kind === 'note' ? 'Editing mode' : 'Live Preview', () => { setWorkspaceLeafMode(workspace, leaf.id, 'live'); persist(true); render(); }), ...(doc.kind === 'note' ? [] : [commandButton('Source mode', () => { setWorkspaceLeafMode(workspace, leaf.id, 'source'); persist(true); render(); })])]),
      commandButton('Reading mode', () => { setWorkspaceLeafMode(workspace, leaf.id, 'reading'); persist(true); render(); }),
      commandButton(workspace.settings.previewLayout === 'inline' ? 'Use side-by-side preview' : 'Use inline preview', () => setPreviewLayout(workspace.settings.previewLayout === 'inline' ? 'side-by-side' : 'inline')),
      commandButton('Find and replace', () => cache.editor && showFindReplace(cache.editor)),
      historyButton,
      commandButton('Split right', () => splitActive('horizontal', group.id, leaf.id)),
      commandButton('Split below', () => splitActive('vertical', group.id, leaf.id)),
      commandButton('Move tab left', () => { const index = group.tabs.findIndex((item) => item.id === leaf.id); if (index > 0 && moveWorkspaceLeaf(workspace, leaf.id, group.id, index - 1)) { persist(true); render(); } }),
      commandButton('Move tab right', () => { const index = group.tabs.findIndex((item) => item.id === leaf.id); if (index >= 0 && index < group.tabs.length - 1 && moveWorkspaceLeaf(workspace, leaf.id, group.id, index + 1)) { persist(true); render(); } }),
      ...workspaceGroups(workspace).filter((target) => target.id !== group.id).map(target => commandButton(
        'Move to pane ' + (workspaceGroups(workspace).indexOf(target) + 1),
        () => { if (moveWorkspaceLeaf(workspace, leaf.id, target.id)) { persist(true); render(); } },
      )),
      ...(resourceRef ? [commandButton('Show in Files', () => { void showResourceInFiles(resourceRef); })] : []),
      commandButton('Reveal in Editor', () => { workspace.left.open = true; workspace.left.tab = 'files'; revealInExplorer(doc, workspace); persist(true); render(); }),
      ...(leaf.view === 'canvas' || leaf.view === 'base' ? [commandButton(leaf.rawSource ? 'Back to typed view' : 'View raw source', () => { leaf.rawSource = !leaf.rawSource; persist(true); render(); })] : []),
      ...(canManageCopalDocument(doc) ? [commandButton('Rename', () => renameWithForm(doc)),
        commandButton('Move to trash', () => deleteDocument(doc), { class:'copal-btn danger' })] : []))));
    const actions = h('div', { class:'copal-note-header-actions' },
      ...(context()?.noteBuffers?.get(doc.id)?.uncertainSave ? [commandButton(doc.sharedText ? 'Check original status' : 'Retry previous Save', () => void retryDocumentSave(doc.id), { title:'Reconcile the previously submitted version before saving newer changes' })] : []),
      ...(doc.savePolicy === 'explicit' ? [commandButton('Save', () => void saveDraft(doc.id), { title:'Save file (Ctrl/Cmd+S)', 'aria-label':`Save ${fileName}` })] : []),
      ...(uploadAttachment && !hostFile ? [commandButton('Attach file', () => chooseAttachment(cache, doc), { title:'Attach a file at the captured cursor', 'aria-label':'Attach file' })] : []),
      menu);
    const mode = doc.sourceKind === 'host' && doc.kind !== 'markdown' ? 'Source' : leaf.mode === 'live' ? doc.kind === 'note' ? 'Editing' : 'Live Preview' : leaf.mode === 'source' ? 'Source' : 'Reading';
    breadcrumb.append(title);
    cache.header.replaceChildren(breadcrumb, h('span', { class:'copal-leaf-mode', text:mode }), actions);
  }

  // S21 plan item 5: the Markdown Formatting Demo is the only page whose
  // rendered elements reveal their matching raw Markdown source. Ordinary
  // documentation pages stay rendered with no universal source toggle.
  const FORMATTING_DEMO_DOC_ID = 'openclank-docs-formatting-demo';

  function officialTranslationId(doc) {
    const id = doc?.officialRef;
    return doc?.readOnly === true && doc.kind === 'wiki' && isOfficialDocument(doc)
      && id === doc.properties?.docId && typeof id === 'string' ? id : '';
  }

  function officialTranslatedTitle(doc) {
    const id = officialTranslationId(doc);
    return id ? window.openClankI18n?.officialArticleTranslation?.(id, 'title', doc.properties.title)?.text : null;
  }

  function renderReadonlyArticle(doc, source) {
    const id = officialTranslationId(doc);
    const draw = value => renderMarkdown(value, new Set([doc.id]), doc);
    const translation = id && window.openClankI18n?.officialArticleTranslation?.(id, 'body', source);
    let rendered = null;
    let displayedSource = source;
    if (translation) {
      const canonicalHeadings = outlineEntries(source);
      const headings = outlineEntries(translation.text);
      const referenceKeys = text => {
        const { references, truncated } = extractDocumentReferences(text);
        return truncated ? null : JSON.stringify(references.map(({ target, embed }) => JSON.stringify([target, embed])).sort());
      };
      const canonicalReferences = referenceKeys(translation.canonical ?? source);
      if (canonicalReferences !== null && canonicalReferences === referenceKeys(translation.text)
          && headings.length === canonicalHeadings.length
          && headings.every(({ level }, index) => level === canonicalHeadings[index].level)) {
        rendered = draw(translation.text);
        const byLine = new Map([...rendered.children].filter(node => /^H[1-6]$/.test(node.tagName))
          .map(node => [Number(node.dataset.line), node]));
        // Fragment lookup uses the canonical body. Preserve its heading
        // line identities even if translating the prose moved a heading.
        headings.forEach(({ line }, index) => {
          const heading = byLine.get(line);
          if (heading) heading.dataset.line = String(canonicalHeadings[index].line);
        });
        rendered.lang = translation.lang;
        rendered.dir = translation.dir;
        displayedSource = translation.text;
      }
    }
    if (!rendered) rendered = draw(source);
    if (id) {
      rendered.classList.add('copal-manual-article');
      for (const media of rendered.querySelectorAll(':scope > p:has(img[src^="/static/docs/media/manual-"])')) {
        const caption = media.nextElementSibling;
        const emphasis = caption?.matches('p') && caption.querySelector(':scope > em:only-child');
        if (!emphasis || caption.textContent.trim() !== emphasis.textContent.trim()) continue;
        const figure = h('figure', { class:'copal-manual-figure',
          'data-md-start':media.dataset.mdStart, 'data-md-end':caption.dataset.mdEnd },
          ...media.childNodes, h('figcaption', {}, ...emphasis.childNodes));
        media.replaceWith(figure);
        caption.remove();
      }
      rendered.setAttribute('data-i18n-skip', '');
      if (!rendered.lang) { rendered.lang = 'en'; rendered.dir = 'ltr'; }
    }
    return { rendered, displayedSource };
  }

  function isFormattingDemoDocument(doc) {
    if (!doc) return false;
    const docId = doc.properties && doc.properties.docId;
    if (String(docId || '') === FORMATTING_DEMO_DOC_ID) return true;
    const name = String(doc.name || doc.path || '');
    return name === 'OpenClank/Markdown Formatting Demo'
      || name === 'Markdown Formatting Demo'
      || name.endsWith('/Markdown Formatting Demo');
  }

  function renderFormattingDemoBody(doc, { rendered, displayedSource }) {
    const sourceLines = displayedSource.split('\n');
    const shell = h('div', { class:'copal-md-source-reveal' });
    let inspector = null;
    const backToRendered = () => {
      if (inspector) { inspector.remove(); inspector = null; }
      rendered.style.display = '';
    };
    const revealSource = (node) => {
      const start = Number(node.getAttribute('data-md-start') || 0);
      const end = Number(node.getAttribute('data-md-end') || 0) || start;
      const from = Math.max(0, (start || 1) - 1);
      const to = Math.max(from + 1, end);
      const snippet = sourceLines.slice(from, to).join('\n');
      if (inspector) inspector.remove();
      rendered.style.display = 'none';
      inspector = h('div', {
        class:'copal-md-source-inspector',
        role:'region',
        'aria-label':'Markdown source inspector',
      },
        h('div', { class:'copal-md-source-inspector-bar' },
          h('span', { class:'copal-md-source-inspector-label', text:`Source · lines ${from + 1}–${to}` }),
          h('button', {
            class:'copal-btn',
            type:'button',
            text:'Back to rendered',
            onclick:() => backToRendered(),
          })),
        // Read-only inspector: selectable, copyable, never editable, never a save.
        h('pre', { class:'copal-md-source-inspector-body', tabindex:'0' }, h('code', { text:snippet })));
      // Defensive: reject paste/drop so the inspector cannot become an editor.
      inspector.addEventListener('paste', (event) => event.preventDefault());
      inspector.addEventListener('drop', (event) => event.preventDefault());
      inspector.addEventListener('dragover', (event) => event.preventDefault());
      shell.append(inspector);
      if (isOfficialDocument(doc) && String(doc.properties?.docId || '') === FORMATTING_DEMO_DOC_ID) {
        acknowledgeVisible(inspector, 'formatting.demo.toggled', { officialDemo:true, demoId:doc.id, fromView:'rendered', toView:'source' }, { workspaceId:state.workspace });
      }
    };
    for (const child of Array.from(rendered.children)) {
      if (!child || child.nodeType !== 1 || !child.hasAttribute('data-md-start')) continue;
      child.setAttribute('tabindex', '0');
      child.setAttribute('role', 'button');
      child.setAttribute('aria-label', 'Reveal Markdown source for this element');
      child.classList.add('copal-md-source-reveal-target');
      child.addEventListener('click', (event) => {
        // Keep real links, chips and controls doing their own work.
        const interactive = event.target && event.target.closest
          ? event.target.closest('a, button, input, select, textarea, .copal-chip, .copal-code-copy')
          : null;
        if (interactive && child.contains(interactive)) return;
        event.preventDefault();
        event.stopPropagation();
        revealSource(child);
      });
      child.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          revealSource(child);
        }
      });
    }
    shell.append(rendered);
    return shell;
  }

  function syncFocusedImage(current, workspace) {
    const leaf=activeLeaf(workspace);
    const imageEntry = current.noteImages?.get(leaf?.docId);
    const runtime = imageEntry?.views?.get(leaf?.image?.viewId)?.runtime;
    current.window.root?.classList.toggle('orb-photo-active', Boolean(runtime?.isPhotoCraft));
    current.noteWorkbenchMenu?.setContextualMenus?.(leaf?.view === 'files' ? 'files'
      : runtime?.isPhotoCraft ? 'photocraft' : imageEntry ? 'image' : 'document');
    for (const image of current.noteImages?.values() || []) {
      for (const view of image.views.values()) view.runtime?.setFocused(view.leafId === leaf?.id);
    }
  }

  function focusVisibleEditorLeaf(current, cache) {
    const workspace=current.noteWorkspace, leaf=cache.leaf;
    if (!workspace || !leaf || current !== context() || !current.window.visible || !cache.root.isConnected ||
        current.noteLeafViews.get(leaf.id) !== cache || workspace.activeLeafId === leaf.id) return;
    const group=groupForLeaf(workspace,leaf.id);
    if (group?.activeLeafId !== leaf.id || !activateWorkspaceLeaf(workspace,group.id,leaf.id)) return;
    current.noteActivationSequence=Number(current.noteActivationSequence || 0)+1;
    syncSelectionToModel(workspace); bindKeys(workspace,cache.doc); trackDocumentNavigation(current,workspace);
    current.window.root.querySelectorAll('.copal-note-group').forEach(node=>node.classList.toggle('active-group',node.dataset.groupId === group.id));
    void syncFilesTabs(current, workspace);
    syncFocusedImage(current,workspace);
    if (editorConsumer) afterRender?.(current.noteShellCache?.shell, leaf);
    persistActiveContext(); persist(true);
  }

  async function sendImageRegionFeedback(region, chat, isCurrent) {
    if (!chat || !region) throw new Error('Draw a crop preview on the unchanged saved source image first.');
    const scope = await captureFeedbackScope(chat, isCurrent, fetch);
    if (!isCurrent()) throw new Error('The image or region changed.');
    const detail = {
      chat, target:{ resourceRef:region.resourceRef, expectedRevision:region.expectedRevision, anchor:region.anchor, scope },
      label:'Image region · bounding rectangle', isCurrent, accepted:false,
    };
    document.dispatchEvent(new CustomEvent('openclank:resource-feedback-target', {detail}));
    if (!detail.accepted) throw new Error('Open the original chat feedback panel first.');
    return true;
  }

  function renderLeaf(leaf, doc, workspace, group) {
    const current = context();
    if (isJournalPage(doc) && !current.noteBuffers.has(doc.id) && !current.noteDrafts.has(doc.id)) {
      current.noteJournalRecoveryChecked ||= new Set();
      if (!current.noteJournalRecoveryChecked.has(doc.id)) {
        current.noteJournalRecoveryChecked.add(doc.id);
        const recovered = sourceEditBuffer(doc, null, { recoverJournal:true });
        if (recovered?.state().dirty) publishBufferDraft(doc.id, recovered);
      }
    }
    let cache = current.noteLeafViews.get(leaf.id);
    if (!cache || cache.docId !== doc.id || cache.view !== leaf.view) {
      const languageMode = cache?.docId === doc.id ? cache.languageMode : [...current.noteLeafViews.values()].find(view => view.docId === doc.id)?.languageMode;
      if (cache) disposeLeaf(leaf.id);
      const root = h('article', { class:'copal-note-leaf', 'data-leaf-id':leaf.id, 'data-view-type':leaf.view });
      const header = h('header', { class:'copal-note-view-header' });
      const body = h('div', { class:'copal-note-leaf-content' });
      const propsFooter = h('div', { class:'copal-note-props-footer' });
      const status = h('footer', { class:'copal-note-status', role:'status', 'aria-live':'polite' });
      root.append(header, body, propsFooter, status);
      cache = { root, header, body, propsFooter, status, docId:doc.id, view:leaf.view, saveState:'saved', cursorLine:1, editor:null, languageMode };
      const viewCache=cache;
      root.addEventListener('pointerdown',event=>{ if (event.button === 0) focusVisibleEditorLeaf(current,viewCache); },true);
      root.addEventListener('focusin',()=>focusVisibleEditorLeaf(current,viewCache));
      current.noteLeafViews.set(leaf.id, cache);
    }
    cache.suspended = false;
    cache.graphicalMedia ||= mountImageRegion({root:cache.body, selector:'img.copal-attachment',
      isCurrent:() => !cache.suspended && context()?.noteLeafViews?.get(leaf.id) === cache});
    cache.leaf = leaf; cache.doc = doc;
    const helpMode = presentationId === 'wiki' ? 'wiki' : leaf.view === 'image' ? 'image' :
      isJournalPage(doc) ? 'journal' :
      leaf.rawSource || ['note','markdown','wiki'].includes(leaf.view) ? 'text' : null;
    if (helpMode) cache.root.dataset.editorHelpMode = helpMode;
    else delete cache.root.dataset.editorHelpMode;
    if (renderMediaLeaf(cache, leaf, doc, current)) return cache.root;
    if (leaf.view === 'base' || leaf.view === 'canvas') {
      if (cache.rawSourceActive !== leaf.rawSource) {
        if (leaf.rawSource) disposeSheet(cache);
        else disposeRawEditor(cache);
        cache.rawSourceActive = leaf.rawSource;
      }
    }
    if (leaf.view === 'event') {
      // Auto-open the native event editor for copal-event documents.
      if (openEventEditor) openEventEditor(doc.id);
      cache.header.replaceChildren(
        h('strong', { class:'copal-inline-title', text:doc.name.split('/').pop().replace(/\.md$/i, '') }),
        h('span', { class:'copal-leaf-mode', text:'Event' }),
      );
      cache.body.replaceChildren();
      cache.status.replaceChildren(h('span', { text:'Event · opened in event editor' }));
      return cache.root;
    }
    if (leaf.view === 'timeline') {
      cache.header.replaceChildren(
        h('strong', { class:'copal-inline-title', text:'Timeline' }),
        h('span', { class:'copal-leaf-mode', text:'Canonical Redb view' }),
      );
      renderTimeline?.(cache.body);
      cache.status.replaceChildren(h('span', { text:'Timeline · saved planning records' }));
      return cache.root;
    }
    leafHeader(cache, leaf, doc, workspace, group);
    cache.body.classList.toggle('copal-rendered-article-scroll', doc.readOnly === true);
    if (renderDeliverableLeaf(cache, leaf, doc, workspace, current)) return cache.root;
    if (doc.readOnly) {
      const readonlySource = sourceValue(doc), formattingDemo = isFormattingDemoDocument(doc);
      cache.inlineReading?.dispose(); cache.inlineReading = null;
      cache.inlinePreview?.dispose(); cache.inlinePreview = null;
      if (leaf.mode === 'source') {
        const source = h('pre', { class:'copal-readonly-source', tabindex:'0', 'aria-label':'Read-only article source' }, h('code', { text:readonlySource }));
        registerReadingContextMenu(source, cache);
        cache.body.replaceChildren(source);
      } else {
        const article = renderReadonlyArticle(doc, readonlySource);
        article.rendered.tabIndex = 0;
        registerReadingContextMenu(article.rendered, cache, { allowWikiCopy:leaf.view === 'wiki' });
        cache.body.replaceChildren(formattingDemo ? renderFormattingDemoBody(doc, article) : article.rendered);
      }
      if (leaf.mode !== 'source' && !formattingDemo) cache.inlineReading = ownInlinePreview(cache,cache.body,doc,readonlySource);
      if (leaf.view === 'wiki' && leaf.mode !== 'source') {
        cache.body.append(wikiArticleChrome(doc));
        if (canMakeEditableWikiCopy(doc)) {
          cache.body.append(h('div', { class:'copal-dialog-actions' },
            h('button', { class:'copal-btn primary', text:'Make editable copy', onclick:() => startEditableWikiCopy(doc) })));
        }
      }
      updateLeafStatus(cache);
      return cache.root;
    }
    if (leaf.view === 'wiki'
      && (doc.note_error || doc.rawPreserved
        || (doc.recoveryState && doc.recoveryState !== 'supported'))) {
      cache.body.replaceChildren(wikiRecoveryPanel(doc));
      cache.status.replaceChildren(h('span', { text:'Wiki · preserved source recovery' }));
      return cache.root;
    }
    if (doc.note_error) cache.body.replaceChildren(h('div', { class:'copal-inspector-error' },
      h('strong', { text:'This database note could not be decoded' }),
      h('p', { text:'Its stored record is preserved and has not been opened for editing.' }),
      h('p', { text:doc.note_error })));
    else if (leaf.view === 'markdown' || leaf.view === 'note' || leaf.view === 'wiki') updateMarkdownLeaf(cache, leaf, doc, workspace);
    else if (leaf.rawSource) updateSourceLeaf(cache, leaf, doc, workspace);
    else if (leaf.view === 'canvas') updateCanvasLeaf(cache, doc);
    else if (leaf.view === 'base') updateBaseLeaf(cache, doc);
    else updateAssetLeaf(cache, doc, leaf.view);
    // Properties footer for note/markdown/wiki views — inline editable card
    if ((leaf.view === 'markdown' || leaf.view === 'note' || leaf.view === 'wiki') && !doc.readOnly && !doc.note_error) {
      const props = buildInlineProps(doc);
      if (leaf.view === 'wiki') props.append(wikiArticleChrome(doc));
      cache.propsFooter.replaceChildren(props);
      cache.propsFooter.style.display = '';
    } else {
      cache.propsFooter.replaceChildren();
      cache.propsFooter.style.display = 'none';
    }
    updateLeafStatus(cache);
    return cache.root;
  }

  function sourceValue(doc) {
    return context().noteDrafts.get(doc.id)?.value ?? String(doc.text || '');
  }

  // The global Copal menu captures a CodeMirror selection before it moves
  // focus into its own DOM. Commands resolve through this adapter instead of
  // execCommand, so an async clipboard permission prompt cannot retarget a
  // split editor or dialog.
  function registerEditorContextMenu(cache) {
    if (cache.contextMenuDispose || !cache.editor?.view) return;
    const editor = cache.editor;
    const owner = context();
    const leafId = cache.leaf.id;
    const editing = createCodeMirrorContextAdapter(editor, {
      bufferIdentity:() => cache.doc,
      revision:() => JSON.stringify([cache.doc?.head, cache.doc?.resource?.revision, workbenchLocalRevision(owner, cache.doc?.id)]),
      scope:() => currentScope(),
      onCommand:async (command, request) => {
        if (command !== 'insert-template' || request.adapterContext?.ranges?.length !== 1
          || request.adapterContext.ranges[0].anchor !== request.adapterContext.ranges[0].head) return false;
        const target = captureTemplateTarget(cache);
        if (!target) return false;
        insertTemplateAt(target);
        return true;
      },
    });
    const isCurrent = request => context() === owner && owner.window.visible && owner.noteLeafViews.get(leafId) === cache
      && groupForLeaf(owner.noteWorkspace, leafId)?.activeLeafId === leafId && cache.editor === editor && editing.isCurrent(request);
    cache.contextMenuDispose = registerAdapter(editor.view.dom, {
      ...editing, isCurrent,
      commands:request => editing.commands(request).filter(item => item.id !== 'new-from-template'
        && (item.id !== 'insert-template' || !cache.doc?.virtual && !cache.doc?.readOnly
          && !request.adapterContext?.text && request.adapterContext?.ranges?.length === 1
          && request.editable && templateDocuments().length > 0)),
      execute:(command, request) => {
        if (!isCurrent(request)) throw new Error('The captured Editor pane changed. Reopen its menu.');
        return editing.execute(command, request);
      },
    });
  }

  function attachmentCursor(cache, event = null, doc = cache.doc) {
    const editor = cache.editor;
    if (!editor?.view) return null;
    const selection = editor.getSelection();
    let from = selection.anchor;
    let to = selection.head;
    if (event?.clientX != null && event?.clientY != null) {
      const position = editor.view.posAtCoords({ x:event.clientX, y:event.clientY });
      if (Number.isInteger(position)) from = to = position;
    }
    if (to < from) [from, to] = [to, from];
    const current = context();
    const buffer = current?.noteBuffers?.get(doc?.id);
    const sourceDocument = editor.view.state.doc;
    return {
      from, to, length:editor.view.state.doc.length, docId:doc?.id || cache.docId,
      resourceKey:doc?.resource?.key || doc?.resourceKey || null,
      revision:doc?.head || doc?.resource?.revision || null,
      scope:currentScope(), localRevision:buffer?.state?.().localRevision || current?.noteDrafts?.get(doc?.id)?.localRevision || 0,
      sourceDocument, sourceText:sourceDocument.toString(),
      selectionGeneration:Number(cache.selectionGeneration || 0),
      selection:{ anchor:selection.anchor, head:selection.head },
    };
  }

  function attachmentCursorCurrent(cache, doc, cursor) {
    const current = context();
    const key = doc?.resource?.key || doc?.resourceKey || null;
    const currentRevision = doc?.head || doc?.resource?.revision || null;
    const buffer = current?.noteBuffers?.get(doc?.id);
    const localRevision = buffer?.state?.().localRevision || current?.noteDrafts?.get(doc?.id)?.localRevision || 0;
    return current && cursor?.scope === currentScope() && cursor.docId === doc?.id
      && JSON.stringify(cursor.resourceKey) === JSON.stringify(key)
      && JSON.stringify(cursor.revision) === JSON.stringify(currentRevision)
      && cursor.localRevision === localRevision && cache.editor?.view?.dom?.isConnected
      && cache.editor.view.state.doc.length === cursor.length
      && cache.editor.view.state.doc === cursor.sourceDocument
      && cache.editor.view.state.doc.toString() === cursor.sourceText
      && Number(cache.selectionGeneration || 0) === Number(cursor.selectionGeneration || 0)
      && cache.editor.getSelection?.().anchor === cursor.selection.anchor
      && cache.editor.getSelection?.().head === cursor.selection.head;
  }

  /** Workspace-relative media stem for a document: ``projects/design.md`` -> ``projects/design``. */
  function documentMediaStem(doc) {
    const raw = String(doc?.name || doc?.path || 'untitled').replace(/\\/g, '/').replace(/^\/+/, '');
    const withoutExt = raw.replace(/\.[^./]+$/, '');
    return withoutExt || 'untitled';
  }

  function attachmentName(file, doc) {
    const name = String(file?.name || 'attachment').replace(/\\/g, '/').split('/').pop().replace(/[^\w.()\- ]+/g, '_').trim() || 'attachment';
    return `media/${documentMediaStem(doc)}/${name}`;
  }

  /** Direct inline image syntax with a correctly escaped relative reference. */
  function attachmentReference(target, label, mediaKind, mode = 'embed') {
    return serializeAttachmentInsertion(
      { format: 'markdown', link_target: target, label: label || 'attachment', media_kind: mediaKind || 'application/octet-stream' },
      { mode },
    );
  }

  /**
   * Paste-image placement for programming source: inside a documentation
   * region the Markdown embeds as-is; outside, wrap it in the language's
   * comment syntax at a safe line boundary. Strict JSON reports its real
   * limitation and refuses to mutate the file.
   */
  function placeAttachmentMarkdown(cache, doc, cursor, markdown) {
    const editor = cache.editor;
    const isSourceDoc = doc.sourceKind === 'host' && doc.kind !== 'markdown';
    if (!isSourceDoc || typeof editor.safeCommentInsertion !== 'function') return { ok:true, text:markdown };
    const placement = editor.safeCommentInsertion(cursor?.from ?? 0);
    if (!placement.ok) return placement;
    if (placement.comment === '') return { ok:true, text:markdown };
    const wrapped = editor.wrapMarkdownAsComment?.(markdown, placement.indent || '');
    if (!wrapped?.ok) return wrapped || { ok:false, error:'Comment wrapping failed.' };
    return { ok:true, text:`\n${wrapped.text}`, replaceFrom:placement.from, replaceTo:placement.to };
  }

  function hostAttachmentDialog(cache, doc, file, cursor, {clipboard = false} = {}) {
    if (!cache.editor?.view || !cursor?.revision || !file || file.size < 1 || file.size > 10 * 1024 * 1024) {
      context()?.window?.setStatus('A current Host document and a file up to 10 MiB are required.', true); return false;
    }
    const targetRef=String(doc.resource?.locator?.opaqueRef || doc.resourceRef || '');
    const targetKey=canonicalEditorResourceKey(doc.resource?.key || doc.resourceKey || {}, 'host');
    if (!targetRef || !targetKey) { context()?.window?.setStatus('The Host document is unavailable.', true); return false; }
    const originalScope=currentScope(), ownerContext=context(), origin=capturePickerOrigin(), originalWorkspace=String(state.workspace || 'default'), originalPolicy=state.filesPolicyGeneration;
    let active=true;
    const current=()=>active && context() === ownerContext && currentScope() === originalScope && pickerOriginCurrent(origin) && attachmentCursorCurrent(cache,doc,cursor)
      && String(state.workspace || 'default') === originalWorkspace && state.filesPolicyGeneration === originalPolicy
      && String(doc.resource?.locator?.opaqueRef || doc.resourceRef || '') === targetRef;
    const upload = file.name ? file : new File([file], clipboard ? 'clipboard' : 'attachment', {type:file.type || 'application/octet-stream'});
    const operationId=`host-attachment-${crypto.randomUUID()}`;
    const caption=h('input',{class:'copal-attachment-caption',type:'text',value:String(upload.name), 'aria-label':'Attachment caption'});
    const progress=h('p',{class:'copal-attachment-progress',role:'status','aria-live':'polite',text:'Ready to attach.'});
    const attach=h('button',{class:'copal-btn primary',text:'Attach'}), cancel=h('button',{class:'copal-btn',text:'Cancel'});
    const dialog=h('dialog',{class:'copal-dialog copal-attachment-dialog'},h('h2',{text:`Attach ${upload.name}`}),
      h('p',{text:`${upload.type || 'application/octet-stream'} · ${upload.size} bytes`}),h('label',{},h('span',{text:'Caption'}),caption),progress,
      h('div',{class:'copal-dialog-actions'},cancel,attach));
    wireDialog(dialog); document.body.append(dialog); dialog.showModal();
    dialog.addEventListener('close',()=>{active=false;dialog.remove();});
    cancel.addEventListener('click',()=>{active=false;dialog.close();});
    let issued=false;
    attach.addEventListener('click',async()=>{
      if (issued || !current()) return;
      attach.disabled=true;
      try {
        const choice=await styledPrompt('Type 1 to use the existing document location, or 2 to choose an authorized project folder.',{title:'Attachment location',defaultValue:'1'});
        if (choice == null) {attach.disabled=false;return;}
        if (!['1','2'].includes(choice.trim())) throw new Error('Choose 1 or 2.');
        let selectedRoot=null;
        if (choice.trim()==='2') {
          selectedRoot=await new Promise(resolve=>{
            const picker=createResourcePicker({client:filesFacadeClient,purpose:'folder',...pickerScope(),originWindow:origin.window,
              getGeneration:()=>Number(state.filesGeneration || state.contextEpoch || 0), getAccountScope:()=>String(state.accountId || ''), getWorkspaceScope:()=>String(state.workspace || ''),
              isOriginCurrent:current, isCompatible:resource=>resource.provider !== 'host' || resource.capabilities?.write !== true || !resource.revision ? 'Choose a writable Host folder with a current revision.' : '',
              onSelect:async resource=>{resolve(resource);return true;},onCancel:()=>resolve(null),onClose:()=>resolve(null)});
            void picker.open();
          });
          if (!selectedRoot) {attach.disabled=false;return;}
        }
        if (!current()) throw new Error('The Editor target changed.');
        const roots=await filesFacadeClient.roots({copalWorkspace:originalWorkspace});
        const generation=Number(roots?.policy_generation);
        if (!current() || !Number.isSafeInteger(generation) || generation < 0 || (originalPolicy != null && Number(originalPolicy) !== generation)) throw new Error('Files access changed.');
        const bytes=await upload.arrayBuffer();
        if (bytes.byteLength !== upload.size) throw new Error('The attachment changed.');
        const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
        if (!current()) throw new Error('The Editor target changed.');
        const mode=/^(?:image|video|audio)\//i.test(upload.type || '') ? 'embed' : 'link';
        const target={kind:'host_document',resource_ref:targetRef,expected_revision:cursor.revision,
          ...(selectedRoot ? {root_ref:selectedRoot.ref,expected_root_revision:selectedRoot.revision} : {})};
        issued=true; caption.disabled=true; progress.textContent='Preparing the attachment…';
        let prepared;
        try { prepared=await filesFacadeClient.prepareAttachmentUpload({operationId,generation,file:upload,target,mode,workspace:originalWorkspace}); }
        catch (error) {
          if (!current()) throw new Error('The Editor target changed; check the original operation.');
          const recovered=await reconcileAttachment(operationId,originalWorkspace,null);
          prepared=validateAttachmentPreparationRecovery(recovered,{operationId,generation,sourceRevision:{kind:'contentDigest',value:digest},targetKey,targetRef,targetRevision:cursor.revision,mode,
            rootRef:selectedRoot?.ref || '',rootRevision:selectedRoot?.revision || null});
        }
        if (!current()) throw new Error('The Editor target changed; the prepared attachment was retained.');
        const source=prepared.source_identity;
        if (source?.kind !== 'client_upload' || source.sha256 !== digest || source.size !== upload.size || source.name !== upload.name || source.mime !== (upload.type || 'application/octet-stream')) throw new Error('The attachment receipt changed.');
        preparedAttachmentInsertion(prepared,{operationId,sourceRevision:{kind:'contentDigest',value:digest},targetKey,targetRef,targetRevision:cursor.revision});
        const insertion={...prepared.insertion,label:caption.value.trim() || upload.name};
        const placed=placeAttachmentMarkdown(cache,doc,cursor,serializeAttachmentInsertion(insertion,{mode}));
        if (!placed.ok || !current()) throw new Error(placed.error || 'The Editor target changed.');
        const transaction=applyDocumentTransaction(doc,text=>{
          if (text !== cache.editor.view.state.doc.toString()) throw new Error('The document changed.');
          return `${text.slice(0,placed.replaceFrom ?? cursor.from)}${placed.text}${text.slice(placed.replaceTo ?? cursor.to)}`;
        },{origin:'files-attachment'});
        if (!['queued','unchanged'].includes(transaction?.outcome)) throw new Error('Attachment insertion was not applied.');
        progress.textContent='Attachment inserted.'; dialog.close(); dialog.remove();
      } catch(error) {
        progress.textContent=issued ? `Attachment outcome requires review. Check operation ${operationId}; do not repeat it automatically.` : String(error?.message || 'Attachment unavailable.');
        if (!issued) attach.disabled=false;
      }
    });
    return true;
  }

  function attachmentDialog(cache, doc, file, cursor, { clipboard = false } = {}) {
    if (String(doc.resource?.key?.provider || doc.resourceKey?.provider || '') === 'host') {
      return hostAttachmentDialog(cache, doc, file, cursor, {clipboard});
    }
    if (!uploadAttachment || !cache.editor?.view || !cursor) return false;
    const caption = h('input', { class:'copal-attachment-caption', type:'text', value:String(file.name || ''), 'aria-label':'Attachment caption' });
    const progress = h('p', { class:'copal-attachment-progress', role:'status', 'aria-live':'polite', text:'Ready to attach.' });
    const usage = h('p', { class:'copal-attachment-usage', role:'status' });
    const attach = h('button', { class:'copal-btn primary', text:'Attach' });
    const retry = h('button', { class:'copal-btn', text:'Retry', hidden:true });
    const dialog = h('dialog', { class:'copal-dialog copal-attachment-dialog' },
      h('h2', { text:`Attach ${file.name || 'file'}` }),
      h('p', { text:`${file.type || 'application/octet-stream'} · ${file.size || 0} bytes` }),
      h('label', {}, h('span', { text:'Caption' }), caption), progress, usage,
      h('div', { class:'copal-dialog-actions' }, h('button', { class:'copal-btn', text:'Cancel', onclick:() => dialog.close() }), retry, attach));
    wireDialog(dialog); document.body.append(dialog); dialog.showModal();
    const achievementAccount = achievementOwner();
    let actionId = `attachment-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const mediaKind = String(file.type || 'application/octet-stream');
    const reference = () => {
      const name = attachmentName(file, doc);
      const label = caption.value.trim() || String(file.name || 'attachment');
      // Inline image syntax for image media; other types stay a plain link.
      const mode = /^(?:image|video|audio)(?:\/|$)/i.test(mediaKind) ? 'embed' : 'link';
      return attachmentReference(name, label, mediaKind, mode);
    };
    const run = async () => {
      const current = cache.editor.view.state.doc.toString() || cache.host?.querySelector('.cm-content')?.textContent || sourceValue(doc);
      const editorLength = cache.editor?.view?.state?.doc?.length;
      if (!attachmentCursorCurrent(cache, doc, cursor) || editorLength !== cursor.length) {
        progress.textContent = 'The captured cursor is stale. Reopen the attachment action and try again.';
        attach.disabled = false; retry.hidden = false; return;
      }
      const inserted = reference();
      const placed = placeAttachmentMarkdown(cache, doc, cursor, inserted);
      if (!placed.ok) {
        progress.textContent = placed.error || 'This format cannot hold an image comment.';
        attach.disabled = false; retry.hidden = false;
        return;
      }
      const insertAt = placed.replaceFrom ?? cursor.from;
      const insertEnd = placed.replaceTo ?? cursor.to;
      const insertedText = placed.text ?? inserted;
      const content = `${current.slice(0, insertAt)}${insertedText}${current.slice(insertEnd)}`;
      attach.disabled = true; retry.hidden = true; caption.disabled = true;
      progress.textContent = 'Uploading attachment and saving the reference…';
      let prepared = null;
      let result = null;
      let lockedEditor = null;
      try {
        prepared = await uploadAttachment({ actionId, documentId:doc.id, name:attachmentName(file, doc), mime:file.type || 'application/octet-stream', bytes:file, content, sourceText:current, base:doc.head, caption:caption.value.trim() });
        if (!attachmentCursorCurrent(cache, doc, cursor)) throw new Error('The captured editor state changed; retry the attachment.');
        const lifecycle = prepared?.preparation;
        if (commitAttachment && lifecycle?.asset_id && lifecycle?.asset_name && lifecycle?.source_text_hash) {
          lockedEditor = cache.editor?.view?.dom?.querySelector?.('[contenteditable]') || cache.editor?.view?.dom;
          if (lockedEditor) { lockedEditor.dataset.copalAttachmentLocked = 'true'; lockedEditor.style.pointerEvents = 'none'; lockedEditor.setAttribute('contenteditable', 'false'); }
          result = await commitAttachment({ actionId, documentId:doc.id, content, base:doc.head, sourceTextHash:lifecycle.source_text_hash, assetId:lifecycle.asset_id, assetName:lifecycle.asset_name });
        } else {
          // Older embedders may expose only the upload endpoint. They cannot
          // safely prove the prepared asset/target tuple, so fail closed
          // instead of inserting locally and preserving the old race.
          throw new Error('Attachment lifecycle commit is unavailable; reopen this Editor and retry.');
        }
        if (!cache.editor?.view?.dom.isConnected) throw new Error('The Editor leaf closed before the attachment completed. Retry from the document.');
        // The drop/paste target is intentionally the captured primary range.
        // CodeMirror maps every other cursor through the same change and keeps
        // those ranges alive while the upload/save receipt completes.
        if (clipboard && /^image\//.test(mediaKind)) await recordPresentation('clipboard.image.inserted', {
          prepared:true, inserted:true, assetId:lifecycle.asset_id, documentId:doc.id, mediaLocation:lifecycle.asset_name,
        }, { accountId:achievementAccount, workspaceId:state.workspace, kind:'R', occurrenceId:actionId });
        if (cache.editor.replaceRange) cache.editor.replaceRange(insertAt, insertEnd, insertedText);
        else cache.editor.view.dispatch({ changes:{ from:insertAt, to:insertEnd, insert:insertedText }, userEvent:'input' });
        progress.textContent = `Attached ${file.name || 'file'} · ${result.receipt?.outcome || result.outcome || 'saved'}`;
        const usageResult = await api(`/attachments/usage?name=${encodeURIComponent(attachmentName(file, doc))}`);
        usage.textContent = `${usageResult.count} document usage${usageResult.count === 1 ? '' : 's'}`;
        retry.hidden = true; attach.hidden = true;
      } catch (error) {
        if (prepared?.preparation && abortAttachment) {
          try { await abortAttachment(actionId); } catch (_) { /* typed status/reaper owns eventual cleanup */ }
        }
        progress.textContent = `Attachment failed: ${error?.message || 'unknown error'}`;
        retry.hidden = false; attach.disabled = false; caption.disabled = false;
      } finally {
        if (lockedEditor) { lockedEditor.style.pointerEvents = ''; lockedEditor.removeAttribute('data-copal-attachment-locked'); lockedEditor.setAttribute('contenteditable', 'true'); }
      }
    };
    attach.addEventListener('click', () => void run());
    retry.addEventListener('click', () => { void run(); });
    return true;
  }

  function chooseAttachment(cache, doc, event = null) {
    const input = h('input', { type:'file', hidden:true, accept:'*/*' });
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.remove();
      if (file) attachmentDialog(cache, doc, file, attachmentCursor(cache, event));
    });
    document.body.append(input); input.click();
  }

  function currentFilesTransferContext() {
    const getter = globalThis.__openClankFilesTransferContext;
    if (typeof getter !== 'function') return { ok:false, reason:'Files transfer authority is unavailable; retry from the Files window.' };
    let value;
    try { value = getter(); } catch (_) { return { ok:false, reason:'Files transfer authority could not be read; retry.' }; }
    const commandId = String(value?.commandId || value?.gestureId || value?.operationId || '').trim();
    const generation = value?.generation ?? value?.filesGeneration;
    const policyGeneration = value?.policyGeneration ?? value?.filesPolicyGeneration;
    const selectionEpoch = value?.selectionEpoch ?? value?.filesSelectionEpoch ?? value?.filesEpoch;
    const owner = value?.owner || value?.filesOwner || value?.scope?.owner;
    const workspace = value?.workspace || value?.filesWorkspace || value?.scope?.workspace;
    const pane = value?.pane || value?.filesPane || value?.scope?.pane;
    const provider = value?.provider || value?.scope?.provider;
    const allowedKeys = new Set(['commandId', 'generation', 'policyGeneration', 'selectionEpoch', 'owner', 'workspace', 'pane', 'provider', 'parent', 'scopeKey', 'selectedKeys', 'sourceCapabilities', 'allowCopy', 'allowMove']);
    const selectedKeys = value?.selectedKeys;
    const sourceCapabilities = value?.sourceCapabilities;
    const capabilityKeys = sourceCapabilities && typeof sourceCapabilities === 'object' ? Object.keys(sourceCapabilities) : [];
    const validCapabilityMap = sourceCapabilities && typeof sourceCapabilities === 'object' && !Array.isArray(sourceCapabilities)
      && Object.isFrozen(sourceCapabilities)
      && capabilityKeys.every(key => {
        const capability = sourceCapabilities[key];
        return Object.isFrozen(capability) && capability && typeof capability === 'object' && !Array.isArray(capability)
          && Object.keys(capability).every(name => ['read', 'open', 'download', 'export'].includes(name))
          && ['read', 'open', 'download', 'export'].every(name => typeof capability[name] === 'boolean');
      });
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.isFrozen(value)
      || [...Object.keys(value)].some(key => !allowedKeys.has(key))
      || !Number.isSafeInteger(generation) || !Number.isSafeInteger(policyGeneration)
      || !Number.isSafeInteger(selectionEpoch) || !String(owner || '').trim()
      || !String(workspace || '').trim() || !String(pane || '').trim() || !String(provider || '').trim() || !commandId
      || commandId.length > 128 || /[\u0000-\u001f\u007f]/u.test(commandId)
      || !String(value?.parent || '').trim() || !String(value?.scopeKey || '').trim()
      || !Object.isFrozen(selectedKeys) || !Array.isArray(selectedKeys) || !selectedKeys.length
      || selectedKeys.some(key => typeof key !== 'string' || !key.trim()) || new Set(selectedKeys).size !== selectedKeys.length
      || !validCapabilityMap || capabilityKeys.some(key => !selectedKeys.includes(key))
      || selectedKeys.some(key => !capabilityKeys.includes(key))
      || typeof value?.allowCopy !== 'boolean' || typeof value?.allowMove !== 'boolean') {
      return { ok:false, reason:'Files transfer authority is incomplete; retry from the Files window.' };
    }
    return { ok:true, value:Object.freeze({ ...value, commandId, generation:Number(generation), policyGeneration:Number(policyGeneration), selectionEpoch:Number(selectionEpoch), owner:String(owner), workspace:String(workspace), pane:String(pane), provider:String(provider), sourceCapabilities }) };
  }

  function validateEditorTransfer(raw, { targetRef = '', targetKey = '', sourceKind = 'file' } = {}) {
    const payload = parseInternalDragPayload(raw);
    if (!payload) return { ok:false, reason:'This Files drop is invalid or expired.' };
    const live = currentFilesTransferContext();
    if (!live.ok) return live;
    const current = live.value;
    const generation = Number(current.generation);
    const policyGeneration = Number(current.policyGeneration);
    const selectionEpoch = Number(current.selectionEpoch);
    const owner = String(current.owner);
    const workspace = String(current.workspace);
    if (payload.owner !== owner) return { ok:false, reason:'This Files drop belongs to another account.' };
    if (payload.generation !== generation || payload.policy_generation !== policyGeneration || payload.selection_epoch !== selectionEpoch || payload.workspace !== workspace || payload.pane !== String(current.pane) || payload.provider !== String(current.provider)) {
      return { ok:false, reason:'Files access or selection changed; choose the resource again.' };
    }
    if (payload.parent_ref !== String(current.parent)
      || scopeKey({ owner:payload.owner, workspace:payload.workspace, provider:payload.provider, parentRef:payload.parent_ref, query:payload.query, column:payload.column }) !== String(current.scopeKey)
      || payload.sources.length !== current.selectedKeys.length
      || payload.sources.some((source, index) => String(source.resource_key) !== String(current.selectedKeys[index]))) {
      return { ok:false, reason:'The Files selection changed; choose the resource again.' };
    }
    if (payload.kind === 'move') return { ok:false, reason:'Move drops cannot be inserted into an Editor document; use Copy or Attach.' };
    if (!payload.sources.length || payload.sources.some(source => !source.resource_ref || !source.resource_key)) return { ok:false, reason:'This Files drop has no authorized resource.' };
    const selectedKeys = Array.isArray(current.selectedKeys) ? current.selectedKeys.map(String) : null;
    if (!selectedKeys || payload.sources.some(source => !selectedKeys.includes(String(source.resource_key)))) return { ok:false, reason:'The Files selection changed; choose the resource again.' };
    const sourceCapabilities = current.sourceCapabilities && typeof current.sourceCapabilities === 'object' ? current.sourceCapabilities : null;
    if (!sourceCapabilities || payload.sources.some(source => {
      const capability = sourceCapabilities[String(source.resource_key)];
      return !capability || (capability.read !== true && capability.open !== true && capability.download !== true);
    })) return { ok:false, reason:'This Files resource cannot be attached from the current authorization.' };
    if (sourceKind === 'file' && payload.sources.some(source => source.resource_ref === targetRef || source.resource_key === targetKey)) return { ok:false, reason:'A resource cannot be opened into itself.' };
    const checked = validateDropTarget(payload, { resource_ref:targetRef, resource_key:targetKey }, {
      generation, policyGeneration, selectionEpoch, owner, pane:String(current.pane), provider:String(current.provider), allowCopy:current.allowCopy === true, allowMove:false,
    });
    return checked.ok ? { ok:true, payload, context:current } : checked;
  }

  async function openFilesResourceDrop(source, handoff = null) {
    const checked = currentFilesTransferContext();
    if (!checked.ok) throw new Error(checked.reason);
    if (handoff && (handoff.commandId !== checked.value.commandId
      || handoff.generation !== checked.value.generation
      || handoff.policyGeneration !== checked.value.policyGeneration
      || handoff.selectionEpoch !== checked.value.selectionEpoch
      || handoff.owner !== checked.value.owner
      || handoff.pane !== checked.value.pane
      || handoff.provider !== checked.value.provider
      || handoff.workspace !== checked.value.workspace)) {
      throw new Error('The Files selection changed; choose the resource again.');
    }
    const scope = currentScope();
    const controller = new AbortController();
    const stat = await filesFacadeClient.stat(source.resource_ref, { signal:controller.signal });
    const afterStat = currentFilesTransferContext();
    if (scope !== currentScope()) throw new Error('The active account or workspace changed; retry the drop.');
    if (!afterStat.ok || (handoff && afterStat.value.commandId !== handoff.commandId)) throw new Error('The Files selection changed; choose the resource again.');
    const authorized = normalizeAuthorizedResource(stat?.resource || stat, { purpose:'file', ...pickerScope() });
    if (authorized.kind === 'folder' || authorized.capabilities.open !== true) throw new Error('This Files resource cannot be opened in Editor.');
    return resourceOpener({ resourceRef:authorized.ref, name:authorized.name, signal:controller.signal });
  }

  function preparedAttachmentInsertion(result, { operationId, sourceRevision, targetKey, targetRef, targetRevision }) {
    if (!result || typeof result.operation_id !== 'string' || result.operation_id !== String(operationId || '') || typeof result.preparation_receipt_id !== 'string' || !result.preparation_receipt_id.trim()) throw new Error('Attachment preparation receipt is missing.');
    if (JSON.stringify(result.source_revision) !== JSON.stringify(sourceRevision)) throw new Error('Attachment source revision changed; retry the drop.');
    const identity = result.target_identity;
    const resultKey = identity?.resource_key || identity?.resourceKey || identity?.key
      || (identity?.provider && (identity?.resourceId || identity?.resource_id) ? identity : null);
    const comparableResultKey = resultKey && typeof resultKey === 'object'
      ? canonicalEditorResourceKey(resultKey, identity?.provider) : String(resultKey || '');
    const resultRef = String(identity?.resource_ref || identity?.resourceRef || '').trim();
    if (!['copal_document', 'host_document'].includes(String(identity?.kind || ''))) throw new Error('Attachment target identity changed; retry the drop.');
    if ((targetRef && resultRef !== String(targetRef)) || (comparableResultKey && targetKey && comparableResultKey !== String(targetKey)) || (!resultRef && !comparableResultKey)) throw new Error('Attachment target identity changed; retry the drop.');
    if (JSON.stringify(result.target_revision) !== JSON.stringify(targetRevision)) throw new Error('Attachment target revision changed; retry the drop.');
    const history = result.history;
    const receipt = history?.receipt || history;
    const terminal = String(receipt?.outcome || '').toLowerCase();
    const status = String(history?.status || '').toLowerCase();
    const phase = String(history?.phase || '').toLowerCase();
    const actionId = String(receipt?.action_id || receipt?.receipt_id || '').trim();
    const completed = ['applied', 'committed', 'unchanged'].includes(terminal)
      || (status === 'complete' && (!phase || phase === 'complete'));
    if (!history || typeof history !== 'object' || !actionId || !completed) throw new Error('Attachment action receipt is unavailable; nothing was inserted.');
    return serializeAttachmentInsertion(result.insertion, { mode:'link' });
  }

  async function reconcileAttachment(operationId, workspace, signal) {
    // Generic Files operation receipts contain transfer item status and are
    // never preparation descriptors. Recovery uses only S01's typed endpoint,
    // with the original Copal workspace bound into the request.
    const reconcile = filesFacadeClient.attachmentPreparationReceipt;
    if (typeof reconcile !== 'function') return null;
    try { return await reconcile.call(filesFacadeClient, operationId, { workspace, signal }); } catch (_) { return null; }
  }

  function wireAttachmentInput(cache, doc) {
    if (!cache.host || cache.attachmentInputWired) return;
    cache.attachmentInputWired = true;
    cache.host.addEventListener('paste', (event) => {
      const file = [...(event.clipboardData?.files || [])][0];
      if (!file) return;
      event.preventDefault(); event.stopPropagation();
      attachmentDialog(cache, doc, file, attachmentCursor(cache), { clipboard:true });
    });
    const hasInternalType = (event) => [...(event.dataTransfer?.types || [])].includes(FILES_TRANSFER_MIME);
    cache.host.addEventListener('dragover', (event) => {
      const internal = hasInternalType(event);
      if (internal) {
        event.preventDefault();
        const checked = validateEditorTransfer(event.dataTransfer?.getData?.(FILES_TRANSFER_MIME), { targetRef:doc.resource?.locator?.opaqueRef || doc.resourceRef, targetKey:canonicalEditorResourceKey(doc.resource?.key || doc.resourceKey || {}, doc.resource?.key?.provider || 'copal') });
        if (checked.ok) { event.dataTransfer.dropEffect = 'copy'; }
        else event.dataTransfer.dropEffect = 'none';
        return;
      }
      if ([...(event.dataTransfer?.files || [])].length) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }
    });
    cache.host.addEventListener('drop', (event) => {
      const internalRaw = event.dataTransfer?.getData?.(FILES_TRANSFER_MIME);
      if (internalRaw || hasInternalType(event)) {
        event.preventDefault(); event.stopPropagation();
        const targetRef = doc.resource?.locator?.opaqueRef || doc.resourceRef;
        const targetKey = canonicalEditorResourceKey(doc.resource?.key || doc.resourceKey || {}, doc.resource?.key?.provider || 'copal');
        const checked = validateEditorTransfer(internalRaw, { targetRef, targetKey });
        const source = checked.ok && checked.payload.sources.length === 1 ? checked.payload.sources[0] : null;
        const cursor = attachmentCursor(cache, event);
        if (!checked.ok || !source || !targetRef || !cursor || typeof filesFacadeClient.prepareAttachment !== 'function') {
          context()?.window?.setStatus(checked.reason || 'This resource drop is unsupported here; use Attach file or retry.', true); return;
        }
        const scope = currentScope();
        const binding = Object.freeze({
          accountId:checked.context.owner,
          workspace:checked.context.workspace,
          policyGeneration:Number(checked.context.policyGeneration),
          generation:Number(checked.context.generation),
          selectionEpoch:Number(checked.context.selectionEpoch),
          commandId:checked.context.commandId,
          sourceKey:String(source.resource_key),
          sourceRef:String(source.resource_ref),
          sourceItemId:String(source.item_id),
          sourceRevision:source.revision ? JSON.parse(JSON.stringify(source.revision)) : null,
          targetKey:String(targetKey),
          targetRef:String(targetRef),
          targetRevision:cursor.revision ? JSON.parse(JSON.stringify(cursor.revision)) : null,
          mode:'link',
        });
        const operationId = `editor-attachment-${checked.context.commandId}`;
        const ownerContext = context();
        if (!(ownerContext.attachmentOperations instanceof Map)) ownerContext.attachmentOperations = new Map();
        const attachmentOperations = ownerContext.attachmentOperations;
        // The Files handoff command id is stable for one gesture. Reserve it
        // before any await so repeated drop events cannot start a second
        // preparation or insertion; a later gesture receives a new id.
        if (attachmentOperations.has(operationId)) return;
        attachmentOperations.set(operationId, { state:'pending', binding });
        void (async () => {
          const controller = new AbortController();
          const sourceStat = await filesFacadeClient.stat(source.resource_ref, { signal:controller.signal });
          if (scope !== currentScope()) throw new Error('The Editor account changed; retry the drop.');
          const afterStatContext = currentFilesTransferContext();
          if (!afterStatContext.ok || afterStatContext.value.commandId !== binding.commandId
            || afterStatContext.value.owner !== binding.accountId || afterStatContext.value.workspace !== binding.workspace
            || afterStatContext.value.policyGeneration !== binding.policyGeneration
            || afterStatContext.value.selectionEpoch !== binding.selectionEpoch) throw new Error('The Files selection changed; retry the drop.');
          const authorizedSource = normalizeAuthorizedResource(sourceStat?.resource || sourceStat, { purpose:'file', ...pickerScope() });
          if (authorizedSource.kind === 'folder' || !['read', 'download', 'open', 'copy'].some(capability => authorizedSource.capabilities[capability] === true)) throw new Error('This Files item is unavailable for attachment.');
          if (authorizedSource.ref !== String(source.resource_ref) || authorizedSource.resourceKey !== String(source.resource_key)
            || (source.revision && JSON.stringify(authorizedSource.revision) !== JSON.stringify(source.revision))) {
            throw new Error('The Files source changed; retry the drop.');
          }
          const sourceRevision = source.revision || authorizedSource.revision;
          const targetProvider = String(doc.resource?.key?.provider || doc.resourceKey?.provider || 'copal');
          if (!['host','copal'].includes(targetProvider)) throw new Error('This document cannot accept Files attachments.');
          let selectedRoot = null;
          if (targetProvider === 'host') {
            const rootChoice = await styledPrompt('Type 1 to use the existing document location, or 2 to choose an authorized project folder.', {title:'Attachment location', defaultValue:'1'});
            if (rootChoice == null) throw new Error('Attachment cancelled.');
            if (!['1','2'].includes(rootChoice.trim())) throw new Error('Choose 1 or 2.');
            if (rootChoice.trim() === '2') {
              const origin = capturePickerOrigin();
              selectedRoot = await new Promise(resolve => {
                const picker = createResourcePicker({client:filesFacadeClient, purpose:'folder', ...pickerScope(), originWindow:origin.window,
                  getGeneration:() => Number(state.filesGeneration || state.contextEpoch || 0),
                  getAccountScope:() => String(state.accountId || ''), getWorkspaceScope:() => String(state.workspace || ''),
                  isOriginCurrent:() => pickerOriginCurrent(origin) && scope === currentScope() && attachmentCursorCurrent(cache, doc, cursor),
                  isCompatible:resource => resource.provider !== 'host' || resource.capabilities?.write !== true || !resource.revision ? 'Choose a writable Host folder with a current revision.' : '',
                  onSelect:async resource => { resolve(resource); return true; }, onCancel:() => resolve(null), onClose:() => resolve(null)});
                void picker.open();
              });
              if (!selectedRoot) throw new Error('Attachment cancelled.');
            }
          }
          if (scope !== currentScope() || !attachmentCursorCurrent(cache, doc, cursor)) throw new Error('The Editor target changed; retry the attachment.');
          let result;
          try {
            result = await filesFacadeClient.prepareAttachment({
              operationId, generation:checked.context.generation,
              source:{ resourceRef:authorizedSource.ref, ...(sourceRevision ? { expectedRevision:sourceRevision } : {}) },
              target:{ kind:targetProvider === 'host' ? 'host_document' : 'copal_document', resource_ref:targetRef, expected_revision:cursor.revision,
                ...(selectedRoot ? {root_ref:selectedRoot.ref, expected_root_revision:selectedRoot.revision} : {}) }, mode:'link', workspace:checked.context.workspace,
            }, { signal:controller.signal });
          } catch (error) {
            if (!attachmentPreparationMayHaveCommitted(error)) throw error;
            const recovered = await reconcileAttachment(operationId, checked.context.workspace, controller.signal);
            result = validateAttachmentPreparationRecovery(recovered, {
              operationId, generation:binding.generation,
              sourceKey:binding.sourceKey, sourceRef:binding.sourceRef, sourceItemId:binding.sourceItemId,
              sourceRevision, targetKey:binding.targetKey, targetRef:binding.targetRef,
              targetRevision:binding.targetRevision, mode:binding.mode,
              rootRef:selectedRoot?.ref || '', rootRevision:selectedRoot?.revision || null,
              accountId:binding.accountId, workspace:binding.workspace, policyGeneration:binding.policyGeneration,
            });
          }
          if (selectedRoot && (result.target_identity?.root_ref !== selectedRoot.ref || result.target_identity?.root_revision?.kind !== selectedRoot.revision?.kind || result.target_identity?.root_revision?.value !== selectedRoot.revision?.value)) throw new Error('The attachment root changed.');
          if (scope !== currentScope()) throw new Error('The Editor account changed; retry the drop.');
          const live = validateEditorTransfer(checked.payload, { targetRef, targetKey, sourceKind:'file' });
          if (!live.ok || live.context.commandId !== binding.commandId || live.context.owner !== binding.accountId
            || live.context.workspace !== binding.workspace || live.context.policyGeneration !== binding.policyGeneration
            || live.context.selectionEpoch !== binding.selectionEpoch) throw new Error(live.reason || 'The Files selection changed; retry the drop.');
          if (!attachmentCursorCurrent(cache, doc, cursor)) throw new Error('The captured editor range changed; retry the drop.');
          const insertion = preparedAttachmentInsertion(result, { operationId, sourceRevision, targetKey, targetRef, targetRevision:cursor.revision });
          if (!attachmentCursorCurrent(cache, doc, cursor)) throw new Error('The captured editor range changed; retry the drop.');
          const transaction = applyDocumentTransaction(doc, sourceText => {
            if (sourceText !== cache.editor.view.state.doc.toString()) throw new Error('The captured editor content changed; retry the drop.');
            return `${sourceText.slice(0, cursor.from)}${insertion}${sourceText.slice(cursor.to)}`;
          }, { origin:'files-attachment' });
          if (!['queued', 'unchanged'].includes(transaction?.outcome)) throw new Error(transaction?.message || 'Attachment insertion was not applied.');
          attachmentOperations.set(operationId, { state:'completed', transactionId:transaction.transactionId || operationId });
          context()?.window?.setStatus('Attachment inserted.');
        })().catch(error => {
          attachmentOperations.set(operationId, { state:'failed', reason:error?.message || 'Attachment preparation failed' });
          context()?.window?.setStatus(error?.message || 'Attachment preparation failed; retry.', true);
        });
        return;
      }
      const file = [...(event.dataTransfer?.files || [])][0];
      if (!file) return;
      event.preventDefault(); event.stopPropagation();
      attachmentDialog(cache, doc, file, attachmentCursor(cache, event));
    });
  }

  function ensureEditor(cache, leaf, doc, workspace) {
    if (!cache.editorWrap) {
      cache.editorWrap = h('div', { class:'copal-note-editing-surface' });
      cache.host = h('div', { class:'copal-codemirror-host' });
      cache.preview = h('article', { class:'copal-note-live-preview' });
      registerReadingContextMenu(cache.preview, cache);
      cache.editorWrap.append(cache.host, cache.preview);
    }
    if (!cache.editor) {
      const editorSource = sourceValue(doc);
      const frontmatter = parseFrontmatter(editorSource);
      const defaultCursor = frontmatter.valid && frontmatter.present ? Math.min(editorSource.length, frontmatter.end + 1) : 0;
      const editorSelection = boundedEditorSelection(leaf.selection, editorSource.length) || { anchor:defaultCursor, head:defaultCursor };
      const editorFactory = doc.sourceKind === 'host' ? createSourceEditor : createMarkdownEditor;
      const hostPath = String(doc.name || doc.path || '');
      const hostLanguage = doc.sourceKind === 'host' ? languageForPath(hostPath) : 'Markdown';
      const hostDialect = doc.sourceKind === 'host' ? languageDialectForPath(hostPath) : '';
      cache.editor = editorFactory({
        parent:cache.host, doc:editorSource, label:`Edit ${doc.name}`, selection:editorSelection,
        historyOwner:{ undo:() => undoDocument(doc.id), redo:() => undoDocument(doc.id, true), state:() => context()?.noteBuffers?.get(doc.id)?.state() || { canUndo:false, canRedo:false } },
        getLocalRevision:() => sourceEditBuffer(doc)?.localRevision || 0,
        registerPendingSourceEdit:edit => registerPendingSourceEdit(doc, edit),
        getPendingSourceEdit:id => context()?.noteBuffers?.get(doc.id)?.pendingEdits.get(String(id)) || null,
        getPendingSourceEdits:() => [...(context()?.noteBuffers?.get(doc.id)?.pendingEdits.values() || [])],
        removePendingSourceEdit:id => removePendingSourceEdit(doc, id),
        applySourceTransaction:(transform, options = {}) => applyDocumentTransaction(doc, transform, options),
        onNotice:message => context()?.window?.setStatus(message, true),
        scrollTop:leaf.scrollTop,
        mode:doc.sourceKind === 'host' && doc.kind !== 'markdown' ? 'source' : leaf.mode === 'live' && workspace.settings.previewLayout === 'inline' ? 'live' : 'source',
        lineNumbers:workspace.settings.lineNumbers, readableLineWidth:workspace.settings.readableLineWidth,
        language:hostLanguage,
        languageOverride:cache.languageMode && cache.languageMode !== 'auto' ? cache.languageMode : undefined,
        languageDialect:hostDialect,
        languagePath:hostPath,
        richComments:true,
        // The live CodeMirror surface must use the same resolver and origin
        // semantics as the rendered Notes/Wiki view. Tests and alternate
        // hosts may still inject a specialized preview callback.
        renderPreview: renderPreview
          ? (source) => wireRichCommentTables(renderPreview(source, doc), source, doc, cache)
          : (source) => wireRichCommentTables(renderMarkdown(source, new Set([doc.id]), doc), source, doc, cache),
        renderComment:(body, editBody) => wireRichCommentTables(renderComment ? renderComment(body, doc) : renderMarkdown(body, new Set([doc.id]), doc), body, doc, cache, editBody),
        onSeeSource:(range) => {
          cache.editor?.revealCommentSource?.(range.from, range.to);
          context()?.window?.setStatus('Showing comment source.');
        },
        onSelection:(selection, update) => { if (update?.selectionSet && !update?.docChanged) { const buffer = context()?.noteBuffers?.get(doc.id); if (buffer) buffer.lastHistoryTime = 0; } leaf.selection = selection; cache.selectionGeneration = Number(cache.selectionGeneration || 0) + 1; cache.cursorLine = selection.line; persist(false, EDITOR_IDLE_MS); updateLeafStatus(cache); },
        onScroll:(scrollTop) => { leaf.scrollTop = scrollTop; persist(false, EDITOR_IDLE_MS); },
        onSyntaxStatus:() => updateLeafStatus(cache),
        onChange:(value, update, edit) => { cache.htmlVisualPanel?.invalidate(); const liveDoc = workspaceDocuments().find(item => item.id === doc.id) || doc; doc.text = value; liveDoc.text = value; queueSave(liveDoc, value, { origin:edit?.origin || 'transaction', history:true }); if (leaf.rawSource) publishRawBaseDefinition(liveDoc, value); syncDocumentEditors(doc.id, value, cache.editor, update?.changes); updatePreview(cache, liveDoc, value); updateLeafStatus(cache); },
        onCommand:(command) => {
          if (command === 'save') void saveDraft(doc.id);
          else if (command === 'quick-open') showChooser();
          else if (command === 'palette') showCommands();
          else if (command === 'search') showSearch();
        },
      });
      state.noteEditors.add(cache.editor);
      registerEditorContextMenu(cache);
      wireAttachmentInput(cache, doc);
      context().noteMetrics.editorConstructions += 1;
    } else if (!context().noteDrafts.has(doc.id)) cache.editor.setValue(String(doc.text || ''));
    cache.editor.setMode(doc.sourceKind === 'host' && doc.kind !== 'markdown' ? 'source' : leaf.mode === 'live' && workspace.settings.previewLayout === 'inline' ? 'live' : 'source');
    cache.editor.setLineNumbers(workspace.settings.lineNumbers);
    cache.editor.setReadableLineWidth(workspace.settings.readableLineWidth);
    return cache.editorWrap;
  }

  function ownInlinePreview(cache, root, doc, source) {
    const owner = context(), scope = currentScope(owner), leafId = cache.leaf?.id;
    const sourceGeneration = workbenchLocalRevision(owner,doc.id), filesGeneration = state.filesGeneration;
    const originResource = doc.resource, originHead = doc.head;
    const sourceCurrent = () => context() === owner && currentScope(owner) === scope && owner?.noteLeafViews?.get(leafId) === cache
      && cache.doc === doc && doc.resource === originResource && doc.head === originHead && state.filesGeneration === filesGeneration
      && workbenchLocalRevision(owner,doc.id) === sourceGeneration && sourceValue(doc) === source;
    const hydration = mountInlinePreviewHydration(root, {isCurrent:() => sourceCurrent() && root.isConnected});
    let unsubscribeBuffer = null, done = false;
    const dispose = () => { if (done) return; done = true; unsubscribeBuffer?.(); unsubscribeCreation(); hydration.dispose(); };
    const attach = buffer => { unsubscribeBuffer?.(); unsubscribeBuffer = buffer?.subscribe?.(() => { if (!sourceCurrent()) dispose(); }) || null; };
    const unsubscribeCreation = subscribeToDocumentBuffer(doc.id,attach);
    attach(owner?.noteBuffers?.get(doc.id));
    return Object.freeze({dispose});
  }

  function updatePreview(cache, doc, value = sourceValue(doc)) {
    if (!cache.preview || cache.preview.hidden) return;
    if (cache.previewValue !== value) { cache.inlinePreview?.dispose(); cache.inlinePreview = null; }
    cache.previewPending = { doc, value };
    if (cache.previewFrame != null) return;
    cache.previewFrame = requestAnimationFrame(() => {
      cache.previewFrame = null;
      const pending = cache.previewPending; cache.previewPending = null;
      if (!pending || !cache.preview?.isConnected || cache.preview.hidden) return;
      if (cache.previewValue === pending.value) return;
      cache.inlinePreview?.dispose(); cache.inlinePreview = null;
      cache.preview.replaceChildren(renderMarkdown(pending.value, new Set([pending.doc.id]), pending.doc));
      cache.previewValue = pending.value;
      cache.inlinePreview = ownInlinePreview(cache,cache.preview,pending.doc,pending.value);
      applyCompletedVisibility(cache.preview);
      wireInteractiveTables(cache.preview, pending.value, pending.doc, cache);
    });
  }

  function tableEditable(doc) {
    return !(doc?.readOnly === true || doc?.builtin === true);
  }

  function wireRichCommentTables(root, commentSource, doc, cache, editBody) {
    if (!root || typeof root.querySelectorAll !== 'function') return root;
    // Table offsets belong to the stripped body, never the wrapper-bearing source.
    wireInteractiveTables(root, String(commentSource || ''), doc, cache, {
      editable: tableEditable(doc) && typeof editBody === 'function',
      liveText: () => String(commentSource || ''),
      onBodyEdit: editBody,
    });
    return root;
  }

  function collectTableBlocks(source) {
    // Table blocks include an optional leading `clank-table` metadata comment.
    const sourceLines = String(source || '').split('\n');
    const sourceTables = [];
    let i = 0;
    while (i < sourceLines.length) {
      const trimmed = sourceLines[i].trim();
      if (trimmed.includes('<!-- clank-table')) {
        // Consume the metadata comment (single- or multi-line).
        let j = i;
        if (!trimmed.includes('-->')) {
          j = i + 1;
          while (j < sourceLines.length && !sourceLines[j].includes('-->')) j++;
        }
        const commentEnd = j;
        let k = j + 1;
        while (k < sourceLines.length && !sourceLines[k].trim()) k++;
        if (k < sourceLines.length && sourceLines[k].includes('|') && k + 1 < sourceLines.length) {
          const sepLine = sourceLines[k + 1] || '';
          if (/^\|?\s*:?-{3,}/.test(sepLine.trim())) {
            const blockStart = i;
            const block = sourceLines.slice(blockStart, k + 1);
            let m = k + 2;
            while (m < sourceLines.length && sourceLines[m].includes('|') && sourceLines[m].trim()) {
              block.push(sourceLines[m]);
              m++;
            }
            sourceTables.push({ text: block.join('\n'), startLine: blockStart });
            i = m;
            continue;
          }
        }
        i = commentEnd + 1;
        continue;
      }
      if (sourceLines[i].includes('|') && sourceLines[i].trim() && i + 1 < sourceLines.length) {
        // Check if next line is a separator
        const sepLine = sourceLines[i + 1] || '';
        if (/^\|?\s*:?-{3,}/.test(sepLine.trim())) {
          const block = [sourceLines[i], sourceLines[i + 1]];
          let j = i + 2;
          while (j < sourceLines.length && sourceLines[j].includes('|') && sourceLines[j].trim()) {
            block.push(sourceLines[j]);
            j++;
          }
          sourceTables.push({ text: block.join('\n'), startLine: i });
          i = j;
          continue;
        }
      }
      i++;
    }
    return sourceTables;
  }

  function wireInteractiveTables(container, source, doc, cache = null, options = {}) {
    // Find all table blocks in the source (including adjacent metadata).
    const sourceTables = collectTableBlocks(source);
    const editable = options.editable ?? tableEditable(doc);
    const resolveBaseOffset = typeof options.baseOffset === 'function'
      ? options.baseOffset
      : () => options.baseOffset || 0;
    const liveText = options.liveText || (() => sourceValue(doc));
    // Replace static tables with interactive widgets
    const staticTables = container.querySelectorAll('.copal-markdown-table');
    let tableIdx = 0;
    for (const st of staticTables) {
      const src = sourceTables[tableIdx];
      tableIdx++;
      if (!src) continue;
      const model = parseTable(src.text, src.startLine);
      if (!model.valid) {
        // Malformed: wrap with warning, keep raw source
        const wrapper = document.createElement('div');
        wrapper.className = 'copal-table-malformed';
        wrapper.textContent = src.text;
        st.replaceWith(wrapper);
        continue;
      }
      const capturedHeader = model.rows[0]?.sourceText || '';
      const onEdit = (edit) => {
        // Protected docs allow selection/source inspection but no mutation.
        if (!tableEditable(doc)) {
          context()?.window?.setStatus('This document is read-only. Table structure and cells cannot be changed.', true);
          return;
        }
        // A stale/background editor selection must not mutate the wrong text.
        if (cache?.docId && cache.docId !== doc.id) {
          context()?.window?.setStatus('This table belongs to a background document. Activate it to edit.', true);
          return;
        }
        const live = String(liveText() || '');
        const liveLines = live.split('\n');
        const liveBlock = liveLines.slice(model.blockRange.from, model.blockRange.to + 1).join('\n');
        const liveModel = parseTable(liveBlock, model.blockRange.from);
        if (!liveModel.valid || (liveModel.rows[0]?.sourceText || '') !== capturedHeader) {
          context()?.window?.setStatus('This table changed in the source. The preview will refresh before editing.', true);
          updatePreview(cache, doc);
          return;
        }
        const result = applyTableEdit(live, liveModel, edit);
        if (result.changes.length) {
          if (typeof options.onBodyEdit === 'function') {options.onBodyEdit(result.newText);return;}
          // One logical operation = one change transaction = one undo step.
          // Rich-comment tables are relative to the comment body; offset them
          // into the document so wrappers/native envelopes stay valid.
          const base = resolveBaseOffset();
          const changes = result.changes.map((change) => ({
            from: change.from + base,
            to: change.to + base,
            insert: change.insert,
          }));
          // Try CodeMirror dispatch for atomic undo, fall back to setValue
          if (cache?.editor?.view?.dispatch) {
            cache.editor.view.dispatch({ changes });
          } else if (cache?.editor?.dispatch) {
            cache.editor.dispatch({ changes });
          } else if (cache?.editor?.setValue) {
            cache.editor.setValue(result.newText);
          }
        }
      };
      const widget = createTableWidget(model, onEdit, {
        editable,
        onStatus: (message, isError) => {
          if (message) context()?.window?.setStatus(message, !!isError);
        },
      });
      st.replaceWith(widget);
    }
  }

  function applyCompletedVisibility(container) {
    if (!container) return;
    const workspace = ensureWorkspace();
    if (workspace?.settings?.completedVisibility !== 'hide') return;
    const tasks = container.querySelectorAll('.copal-markdown-task');
    let hidden = 0;
    for (const task of tasks) {
      const checkbox = task.querySelector('input[type="checkbox"]');
      if (checkbox?.checked) { task.hidden = true; hidden += 1; }
    }
    if (hidden) {
      const status = context()?.window?.root?.querySelector('.copal-notes-workspace');
      if (status) status.setAttribute('aria-label', `${hidden} completed task${hidden === 1 ? '' : 's'} hidden`);
    }
  }

  let editorFactoriesLoading;
  function editorsReady(cache) {
    if (createMarkdownEditor) return true;
    cache.body.textContent = 'Loading editor…';
    if (!editorFactoriesLoading) {
      editorFactoriesLoading = import('./codemirror.js').then(factories => {
        createMarkdownEditor = factories.createMarkdownEditor;
        createSourceEditor = factories.createSourceEditor;
      }).finally(() => { editorFactoriesLoading = null; });
    }
    if (!cache.waitingForEditor) {
      const owner = context(), scope = currentScope(owner);
      const current = () => context() === owner && currentScope(owner) === scope
        && owner?.noteLeafViews?.get(cache.leaf.id) === cache;
      cache.waitingForEditor = true;
      editorFactoriesLoading.then(() => {
        if (current()) { owner.noteShellCache = null; render(); }
      }).catch(() => {
        if (current()) cache.body.replaceChildren(h('button', { type:'button', text:'Retry loading editor', onclick:() => {
          if (current()) { owner.noteShellCache = null; render(); }
        } }));
      }).finally(() => { cache.waitingForEditor = false; });
    }
    return false;
  }

  function updateMarkdownLeaf(cache, leaf, doc, workspace) {
    cache.root.dataset.mode = leaf.mode;
    cache.root.dataset.previewLayout = workspace.settings.previewLayout;
    if (leaf.mode === 'reading') {
      cache.inlinePreview?.dispose(); cache.inlinePreview = null;
      if (!cache.reading) {
        cache.reading = h('article', { class:'copal-note-reading', tabindex:'0', 'aria-label':'Article' });
        registerReadingContextMenu(cache.reading, cache);
      }
      cache.reading.style.height = '100%';
      const readingSource = sourceValue(doc);
      cache.inlineReading?.dispose(); cache.inlineReading = null;
      cache.reading.replaceChildren(renderMarkdown(readingSource, new Set([doc.id]), doc));
      cache.inlineReading = ownInlinePreview(cache,cache.reading,doc,readingSource);
      applyCompletedVisibility(cache.reading);
      // Reading view exposes the same table operations as live preview.
      wireInteractiveTables(cache.reading, sourceValue(doc), doc, cache);
      cache.body.replaceChildren(cache.reading);
      return;
    }
    if (!editorsReady(cache)) return;
    const editorWrap = ensureEditor(cache, leaf, doc, workspace);
    cache.inlineReading?.dispose(); cache.inlineReading = null;
    const sideBySide = leaf.mode === 'live' && workspace.settings.previewLayout === 'side-by-side';
    if (!sideBySide) { cache.inlinePreview?.dispose(); cache.inlinePreview = null; cache.previewValue = null; }
    editorWrap.classList.toggle('side-by-side', sideBySide);
    cache.preview.hidden = !sideBySide;
    if (sideBySide) updatePreview(cache, doc);
    cache.body.replaceChildren(editorWrap);
  }

  function updateSourceLeaf(cache, leaf, doc, workspace) {
    if (!editorsReady(cache)) return;
    const editorWrap = ensureEditor(cache, { ...leaf, mode:'source' }, doc, workspace);
    editorWrap.classList.remove('side-by-side'); cache.preview.hidden = true;
    cache.body.replaceChildren(editorWrap);
  }

  function updateCanvasLeaf(cache, doc) {
    const parsed = parseCanvasDocument(sourceValue(doc));
    const surface = h('div', { class:'copal-canvas-view' });
    if (!parsed.valid) surface.append(h('div', { class:'copal-empty' }, h('h2', { text:'Canvas needs repair' }), h('p', { text:parsed.error }), h('p', { text:'Use Note actions → View raw source to repair it without losing data.' })));
    else if (!parsed.nodes.length) surface.append(h('div', { class:'copal-empty', text:'This Canvas contains no nodes.' }));
    else {
      const minX = Math.min(...parsed.nodes.map((node) => node.x)); const minY = Math.min(...parsed.nodes.map((node) => node.y));
      const maxX = Math.max(...parsed.nodes.map((node) => node.x + node.width)); const maxY = Math.max(...parsed.nodes.map((node) => node.y + node.height));
      const board = h('div', { class:'copal-canvas-board', style:`width:${Math.max(700, maxX - minX + 160)}px;height:${Math.max(480, maxY - minY + 160)}px` });
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'copal-canvas-edges');
      const byId = new Map(parsed.nodes.map((node) => [node.id, node]));
      for (const edge of parsed.edges) {
        const from = byId.get(edge.from); const to = byId.get(edge.to); if (!from || !to) continue;
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', String(from.x - minX + 80 + from.width / 2)); line.setAttribute('y1', String(from.y - minY + 80 + from.height / 2));
        line.setAttribute('x2', String(to.x - minX + 80 + to.width / 2)); line.setAttribute('y2', String(to.y - minY + 80 + to.height / 2));
        svg.append(line);
      }
      board.append(svg);
      for (const node of parsed.nodes) board.append(h('article', { class:'copal-canvas-node', style:`left:${node.x - minX + 80}px;top:${node.y - minY + 80}px;width:${node.width}px;min-height:${node.height}px` }, h('small', { text:node.type }), h('p', { text:node.label })));
      surface.append(board);
    }
    cache.body.replaceChildren(surface);
  }

  function updateBaseLeaf(cache, doc) {
    if (!baseAdapter && loadBaseAdapter) {
      if (!cache.pendingBaseAdapter) {
        const owner = context(), leafId = cache.leaf.id;
        const current = () => context() === owner && owner?.window.visible && !owner.window.body.hidden
          && owner.noteLeafViews?.get(leafId) === cache && !cache.suspended && cache.body.isConnected
          && cache.doc && cache.leaf.view === 'base' && !cache.leaf.rawSource;
        cache.pendingBaseAdapter = loadBaseAdapter().then(adapter => {
          baseAdapter = adapter;
          if (current()) updateBaseLeaf(cache, cache.doc);
        }).catch(error => {
          if (current()) owner.window.setStatus(error.message, true);
        }).finally(() => { cache.pendingBaseAdapter = null; });
      }
      return;
    }
    if (baseAdapter) {
      const resourceKey = doc.resource?.key || doc.resourceKey || { provider:'copal', accountId:String(state.accountId || ''), workspaceId:String(state.workspace || ''), resourceId:String(doc.id) };
      const current = context(); current.baseDefinitionStores ||= new Map();
      const definitionStoreKey = JSON.stringify(resourceKey);
      let definitionStore = current.baseDefinitionStores.get(definitionStoreKey);
      if (!definitionStore) {
        const listeners = new Set();
        definitionStore = { value:state.baseDefinition || {}, revision:null, authoritativeLocal:null, listeners, subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, set(value, revision = null) { this.value = value; if (revision != null) this.revision = revision; this.authoritativeLocal = null; for (const listener of [...listeners]) listener(value, revision); }, publishLocal(value, revision, scope) { this.value = value; this.revision = revision; this.authoritativeLocal = { definition:value, revision, scope, source:'raw-editor' }; for (const listener of [...listeners]) listener(value, revision); } };
        current.baseDefinitionStores.set(definitionStoreKey, definitionStore);
      }
      if (!cache.sheetController || JSON.stringify(cache.sheetResourceKey) !== JSON.stringify(resourceKey)) {
      cache.sheetCleanup?.();
      cache.sheetBufferUnsubscribe?.(); cache.sheetBufferUnsubscribe = null; cache.sheetBuffer = null;
      if (cache.sheetBufferRefreshTimer) { clearTimeout(cache.sheetBufferRefreshTimer); cache.sheetBufferRefreshTimer = null; }
      const draft = context()?.noteDrafts?.get(doc.id);
      const resourceBuffer = context()?.noteBuffers?.get(doc.id);
      cache.sheetController = createSheetController({
          resourceKey, scope:bufferScope(context()), definition:definitionStore.value || state.baseDefinition || {}, definitionStore, definitionRevision:resourceBuffer?.state?.().dirty ? resourceBuffer.localRevision : draft?.localRevision || null, schema:doc.propertySchema || {},
          query:(request) => baseAdapter.query(doc, request),
          onCellEdit:(request) => baseAdapter.cellEdit?.(doc, request) || { outcome:'unavailable' },
          onDefinitionCommand:(request) => baseAdapter.command?.(doc, request) || { outcome:'unavailable' },
        });
        cache.sheetResourceKey = resourceKey;
        cache.sheetCleanup = mountSheet(cache.body, cache.sheetController, {
          schema:doc.propertySchema || {},
          canWriteCell:row => baseAdapter.canWriteCell?.(row) !== false,
          canChangeViews:!doc.readOnly,
          onToolbar:(action) => baseAdapter.toolbar?.(doc, action, cache.sheetController),
          onOverflow:(sheetState) => baseAdapter.overflow?.(doc, cache.sheetController, sheetState, cache.leaf?.id),
          onColumnMenu:(column) => baseAdapter.columnMenu?.(doc, column, cache.sheetController),
          onColumnResize:(column, width, sheetState) => baseAdapter.columnResize?.(doc, column, width, cache.sheetController, sheetState),
          onColumnReorder:(fromProperty, toProperty, sheetState, payloadScope) => baseAdapter.columnReorder?.(doc, fromProperty, toProperty, cache.sheetController, sheetState, payloadScope),
          onViewCommand:(command, view) => baseAdapter.viewCommand?.(doc, command, view, cache.sheetController),
          onOpenSource:openBaseSource,
          onClear:(cells) => baseAdapter.clear?.(doc, cells, cache.sheetController),
          onPaste:(preview) => baseAdapter.paste?.(doc, preview, cache.sheetController),
          onCopy:(text) => baseAdapter.copy?.(doc, text),
          onValidationError:(error) => context()?.window?.setStatus(error.message, true),
        });
        void cache.sheetController.refresh('mount');
      }
      const attachSheetBuffer = (resourceBuffer) => {
        if (!resourceBuffer || cache.sheetBuffer === resourceBuffer) return;
        cache.sheetBufferUnsubscribe?.();
        cache.sheetBuffer = resourceBuffer;
        cache.sheetBufferUnsubscribe = resourceBuffer.subscribe(() => {
          if (!cache.sheetController || cache.sheetBufferRefreshTimer) return;
          cache.sheetBufferRefreshTimer = setTimeout(() => { cache.sheetBufferRefreshTimer = null; void cache.sheetController.refresh('shared-buffer'); }, 0);
        });
      };
      if (cache.sheetBufferCreationDocId !== doc.id) {
        cache.sheetBufferCreationUnsubscribe?.();
        cache.sheetBufferCreationDocId = doc.id;
        cache.sheetBufferCreationUnsubscribe = subscribeToDocumentBuffer(doc.id, attachSheetBuffer);
      }
      attachSheetBuffer(context()?.noteBuffers?.get(doc.id));
      return;
    }
    // The canonical Base Editor renderer owns query, view configuration,
    // inline cell editing, summaries, and paging. The leaf keeps the selected
    // Base identity while reusing that component so legacy /bases links do
    // not fall back to a generic document editor.
    if (renderBaseEditor) { renderBaseEditor(doc, cache.body); return; }
    const token = (cache.queryToken || 0) + 1; cache.queryToken = token;
    cache.basePage ||= 1; cache.basePageSize ||= 100; cache.baseQuery ||= '';
    const queryInput = h('input', { class:'copal-base-query', type:'search', value:cache.baseQuery, placeholder:'Filter rows…', 'aria-label':'Filter Base rows' });
    const pageSize = h('select', { class:'copal-base-page-size', 'aria-label':'Base page size' });
    for (const size of [25, 50, 100, 200, 500]) pageSize.append(h('option', { value:String(size), text:`${size}/page`, selected:size === cache.basePageSize }));
    const host = h('div', { class:'copal-base-leaf' }, h('div', { class:'copal-empty', text:'Querying live Redb Base…' }));
    const refresh = () => { cache.baseQuery = queryInput.value.trim(); cache.basePage = 1; updateBaseLeaf(cache, doc); };
    queryInput.addEventListener('input', () => { clearTimeout(cache.baseQueryTimer); cache.baseQueryTimer = setTimeout(refresh, 180); });
    pageSize.addEventListener('change', () => { cache.basePageSize = Number(pageSize.value); cache.basePage = 1; updateBaseLeaf(cache, doc); });
    cache.body.replaceChildren(host);
    api(`/bases/${encodeURIComponent(doc.id)}/query?page=${cache.basePage}&page_size=${cache.basePageSize}&query=${encodeURIComponent(cache.baseQuery)}`).then((result) => {
      if (cache.queryToken !== token) return;
      const toolbar = h('div', { class:'copal-base-leaf-toolbar' }, h('strong', { text:result.view?.name || doc.name }), h('span', { text:`${result.total} live result${result.total === 1 ? '' : 's'}` }), queryInput, pageSize);
      if (!result.rows?.length) { host.replaceChildren(toolbar, h('div', { class:'copal-empty', text:'This live query returned no rows.' })); return; }
      const table = h('table', { class:'copal-table copal-base-table' });
      table.append(h('thead', {}, h('tr', {}, result.view.columns.map((column) => h('th', { text:column.label }))))) ;
      const body = h('tbody');
      for (const row of result.rows) body.append(h('tr', {}, result.view.columns.map((column) => h('td', {}, h('button', { class:'copal-base-cell', text:formatBaseCell(row.values?.[column.property]), onclick:() => open(row.documentId) })))));
      table.append(body);
      const pagination = h('nav', { class:'copal-base-pagination', 'aria-label':'Base result pages' },
        h('button', { class:'copal-btn', text:'Previous', disabled:result.page <= 1, onclick:() => { cache.basePage = Math.max(1, result.page - 1); updateBaseLeaf(cache, doc); } }),
        h('span', { text:`Page ${result.page} of ${result.pages}` }),
        h('button', { class:'copal-btn', text:'Next', disabled:result.page >= result.pages, onclick:() => { cache.basePage = Math.min(result.pages, result.page + 1); updateBaseLeaf(cache, doc); } }));
      host.replaceChildren(toolbar, h('div', { class:'copal-base-table-wrap' }, table), pagination);
    }).catch((error) => {
      if (cache.queryToken === token) host.replaceChildren(h('div', { class:'copal-empty' }, h('h2', { text:'Base query failed' }), h('p', { text:error.message }), h('p', { text:'Use Note actions → View raw source to repair the definition.' })));
    });
  }

  function updateAssetLeaf(cache, doc, view) {
    const url = `${state.api}/api/copal/assets/${encodeURIComponent(doc.id)}?workspace=${encodeURIComponent(state.workspace)}`;
    const host = h('div', { class:`copal-asset-view ${view}` });
    if (view === 'image') {
      host.append(h('img', { src:url, alt:doc.name, 'data-copal-image-preview':'', tabindex:'0' }));
      registerReadingContextMenu(host, cache);
    }
    else if (view === 'audio') host.append(h('audio', { src:url, controls:true, 'aria-label':doc.name }));
    else if (view === 'video') host.append(h('video', { src:url, controls:true, 'aria-label':doc.name }));
    else if (view === 'pdf') host.append(h('iframe', { src:url, title:doc.name }));
    else host.append(h('div', { class:'copal-empty' }, h('p', { text:`No inline viewer for ${doc.name}.` }), h('a', { class:'copal-btn', href:url, download:doc.name, text:'Download attachment' })));
    cache.body.replaceChildren(host);
  }

  function captureLanguageTarget(cache) {
    const current = context(), workspace = current?.noteWorkspace;
    if (!workspace) return null;
    const leaf = findWorkspaceLeaf(workspace, cache.leaf?.id);
    const group = leaf && groupForLeaf(workspace, leaf.id);
    if (!cache.root.isConnected || current?.noteLeafViews?.get(leaf?.id) !== cache || group?.activeLeafId !== leaf?.id) return null;
    // Status belongs to this exact visible leaf, even in an inactive split.
    // Activate its existing model without remounting a focused native selector.
    if (workspace.activeLeafId !== leaf.id) {
      activateWorkspaceLeaf(workspace, group.id, leaf.id);
      current.noteActivationSequence = Number(current.noteActivationSequence || 0) + 1;
      syncSelectionToModel(workspace); bindKeys(workspace, cache.doc); persistActiveContext(); persist(true);
      current.window.root.querySelectorAll('.copal-note-group').forEach(node => node.classList.toggle('active-group', node.dataset.groupId === group.id));
    }
    const target = captureNotesWorkbench();
    return target.editor === cache.editor && target.leafId === leaf.id ? target : null;
  }

  async function chooseLanguage(cache, id, target) {
    if (!target || target.editor !== cache.editor || !notesWorkbenchCurrent(target)) {
      context()?.window?.setStatus('The language target changed. Reopen its language selector.', true);
      updateLeafStatus(cache); return;
    }
    if (id !== 'auto' && !SELECTABLE_LANGUAGES.some(entry => entry.id === id)) {
      target.current.window?.setStatus('Choose a listed language mode or Auto.', true); updateLeafStatus(cache); return;
    }
    const generation = cache.languageChoiceGeneration = Number(cache.languageChoiceGeneration || 0) + 1;
    // Ephemeral presentation lives in the existing open-document view caches.
    // It is never part of the persisted layout, draft envelope or database.
    const peers = [...target.current.noteLeafViews.values()].filter(view => view.docId === target.docId);
    const jobs = [];
    try {
      for (const peer of peers) {
        peer.languageMode = id;
        if (typeof peer.editor?.setLanguage === 'function') jobs.push(peer.editor.setLanguage(id));
      }
      const results = await Promise.allSettled(jobs);
      if (cache.languageChoiceGeneration !== generation || !notesWorkbenchCurrent(target)) return;
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      const syntax = cache.editor.getSyntaxStatus?.();
      target.current.window?.setStatus(syntax?.message || 'Language mode updated.');
      updateLeafStatus(cache);
    } catch (error) {
      if (cache.languageChoiceGeneration === generation && notesWorkbenchCurrent(target)) {
        target.current.window?.setStatus(error?.message || 'Language mode could not be changed.', true);
        updateLeafStatus(cache);
      }
    }
  }

  function languageStatusControl(cache, editor, status, language) {
    const selectable = typeof editor?.setLanguage === 'function';
    if (!cache.languageControl || (cache.languageControl.tagName === 'SELECT') !== selectable) {
      cache.languageControl = selectable
        ? h('select', { class:'copal-status-language', 'aria-label':`Language mode for ${cache.doc.name}` },
          h('option', { value:'auto', text:'Auto (detect)' }),
          ...SELECTABLE_LANGUAGES.map(entry => h('option', { value:entry.id, text:entry.modeName || entry.displayName })))
        : h('span', { class:'copal-status-language' });
      if (selectable) {
        const remember = () => { cache.languageTarget = captureLanguageTarget(cache); };
        cache.languageControl.addEventListener('pointerdown', remember);
        cache.languageControl.addEventListener('focus', remember);
        cache.languageControl.addEventListener('change', () => {
          const id = cache.languageControl.value, target = cache.languageTarget || captureLanguageTarget(cache);
          cache.languageTarget = null; void chooseLanguage(cache, id, target);
        });
      }
      cache.statusDetails ||= h('div', { class:'copal-status-details' });
      cache.status.replaceChildren(cache.languageControl, cache.statusDetails);
    }
    if (selectable) {
      const mode = status?.language?.mode === 'override' ? status.language.override : 'auto';
      cache.languageControl.options[0].textContent = mode === 'auto' ? `Auto · ${language}` : 'Auto (detect)';
      cache.languageControl.value = mode;
      cache.languageControl.title = `${language} · ${mode === 'auto' ? 'automatic detection' : 'open buffer override'}`;
    } else { cache.languageControl.textContent = language; cache.languageControl.title = 'Detected language'; }
  }

  function updateLeafStatus(cache) {
    if (!cache?.status || !cache.doc) return;
    const owner=context(), buffer = owner?.noteBuffers?.get(cache.docId);
    const hostNotice=owner?.noteHostNotices?.get(cache.docId);
    const recoveryError = buffer?.state().recoveryError;
    const editor = cache.doc.readOnly || cache.leaf?.mode === 'reading' ? null : cache.editor;
    const status = editor?.getStatus?.();
    const syntax = status?.syntax || editor?.getSyntaxStatus?.();
    const selection = editor?.view?.state.selection;
    const primary = selection?.main;
    const line = primary ? editor.view.state.doc.lineAt(primary.head) : null;
    const count = selection?.ranges.length || 0;
    const dirty = Boolean(buffer?.state?.().dirty || context()?.noteDrafts?.has(cache.docId));
    const journalConflict = buffer?.journalRecovery && buffer.state().status === 'conflict' && buffer.conflict?.remote;
    const saving = cache.saveState === 'saving' || buffer?.running;
    const saveLabel = cache.doc.readOnly ? 'Read only' : journalConflict ? 'Conflict' : saving ? 'Saving…' : buffer?.uncertainSave ? 'Save outcome unknown' : buffer?.pendingEdits?.size ? 'Staged comment edit' : cache.saveState === 'conflict' ? 'Conflict'
      : cache.saveState === 'error' ? 'Save failed' : dirty ? 'Unsaved' : 'Saved';
    const language = status?.language?.name || status?.language?.id
      || SELECTABLE_LANGUAGES.find(entry => entry.id === cache.languageMode)?.displayName
      || (isHostDocument(cache.doc) ? languageForPath(cache.doc.name) : ['note', 'markdown', 'wiki'].includes(cache.view) ? 'Markdown' : cache.view);
    const syntaxLabel = syntax ? ({ ready:'Syntax ready', loading:'Syntax loading…', pending:'Syntax loading…', degraded:'Syntax unavailable', error:'Syntax unavailable', failed:'Syntax unavailable', plain:'Plain text', unsupported:'Plain text' })[syntax.state] || `Syntax: ${syntax.state}` : null;
    languageStatusControl(cache, editor, status, language);
    cache.statusDetails.replaceChildren(
      ...(line ? [h('span', { class:'copal-status-position', text:`Ln ${line.number}, Col ${primary.head - line.from + 1}` })] : []),
      ...(count ? [h('span', { class:'copal-status-cursors', text:`${count} cursor${count === 1 ? '' : 's'}`, title:`${count} selection range${count === 1 ? '' : 's'}` })] : []),
      h('span', { class:`copal-save-state ${dirty ? 'unsaved' : cache.saveState}`, text:saveLabel }),
      ...(buffer?.journalRecovery && buffer.recovered ? [h('span', { text:'Recovered draft' })] : []),
      ...(recoveryError ? [h('span', { class:'copal-save-state error', text:dirty ? 'Recovery unavailable' : 'Recovery cleanup failed', title:`${dirty ? 'Save before closing; restart recovery is unavailable.' : 'Saved; old recovery draft could not be cleared.'} ${String(recoveryError.message || recoveryError)}` })] : []),
      ...(journalConflict && showDocumentConflict ? [commandButton('Compare saved version', () => {
        const remote = journalConflict.envelope ? { ...journalConflict.envelope, head:journalConflict.revision?.value } : journalConflict;
        showDocumentConflict({ ...cache.doc, head:buffer.handle.revision.value }, String(buffer.envelope.text ?? ''), remote, presentationId);
      })] : buffer?.uncertainSave && !saving ? [commandButton(cache.doc.sharedText ? 'Check original status' : 'Retry previous Save', () => void retryDocumentSave(cache.docId))] : []),
      ...(hostNotice?.state === 'refreshed' ? [
        h('span',{text:hostNotice.range ? `Updated from disk · lines ${hostNotice.range.firstLine}–${hostNotice.range.lastLine}` : 'Disk revision updated'}),
        ...(hostNotice.range ? [commandButton('Jump to change',()=>focusSourceLine(cache.docId,hostNotice.range.firstLine))] : []),
      ] : hostNotice?.state === 'conflict' ? [
        h('span',{text:hostNotice.currentUnavailable ? 'Original file unavailable · edits kept' : 'Changed on disk · edits kept',title:`Disk revision ${hostNotice.revision.value}`}),
        commandButton('Compare with disk',()=>showHostFileComparison(owner,cache.doc,hostNotice)),
      ] : hostNotice ? [h('span',{text:hostNotice.state === 'watch-unavailable' ? 'Live updates unavailable' : 'Original file unavailable'})] : []),
      ...(hostNotice && hostNotice.state !== 'refreshed' ? [commandButton('Refresh from disk',()=>owner.noteHostFileWatch?.manual(cache.docId))] : []),
      ...(buffer?.historyNotice ? [h('span', { text:'Undo history limit reached', title:buffer.historyNotice })] : []),
      ...(syntaxLabel ? [h('span', { class:'copal-syntax-status', text:syntaxLabel, title:syntax.message }), ...(syntax.retryable ? [h('button', { type:'button', class:'copal-btn', text:'Retry syntax', onclick:() => editor?.retrySyntax?.() })] : [])] : []));
  }

  function showFindReplace(editor, { isContextCurrent = () => true } = {}) {
    const dialog = h('dialog', { class:'copal-dialog copal-find-replace' }, h('h2', { text:'Find and replace' }));
    const find = h('input', { type:'text', placeholder:'Find', 'aria-label':'Find' });
    const replacement = h('input', { type:'text', placeholder:'Replace', 'aria-label':'Replace' });
    const feedback = h('span', { role:'status' });
    const valid = () => {
      if (isContextCurrent()) return true;
      feedback.textContent = 'The captured Editor target changed. Reopen Find and replace.';
      return false;
    };
    dialog.append(find, replacement, h('div', { class:'copal-dialog-actions' },
      commandButton('Find next', () => { if (!valid()) return; feedback.textContent = editor.find(find.value) ? '' : 'No match'; }),
      commandButton('Replace', () => { if (!valid()) return; feedback.textContent = editor.replace(find.value, replacement.value) ? 'Replaced' : 'No match'; }),
      commandButton('Replace all', () => { if (!valid()) return; feedback.textContent = `${editor.replace(find.value, replacement.value, true)} replaced`; }),
      commandButton('Close', () => dialog.close())), feedback);
    wireDialog(dialog); document.body.append(dialog); dialog.showModal(); find.focus();
  }

  function propertyInput(entry, type) {
    if (type === 'checkbox') { const input = h('input', { type:'checkbox' }); input.checked = entry.value === true; return input; }
    if (type === 'list' || type === 'tags') return h('input', { type:'text', value:Array.isArray(entry.value) ? entry.value.join(', ') : String(entry.value || '') });
    if (type === 'object') return h('input', { type:'text', value:JSON.stringify(entry.value || {}) });
    return h('input', { type:type === 'datetime' ? 'datetime-local' : type, value:entry.value == null ? '' : String(entry.value) });
  }

  // Inline properties card for the editor footer — compact, editable, WYSIWYG-integrated
  function buildInlineProps(doc) {
    const pane = h('div', { class:'copal-inline-props' });
    const native = doc.kind === 'note' || doc.kind === 'wiki';
    const entries = native
      ? Object.entries(doc.properties || {})
      : (() => { const p = parseFrontmatter(sourceValue(doc)); return p.valid ? p.entries.map((e) => [e.key, e.value]) : []; })();
    if (!entries.length && doc.readOnly) {
      pane.append(h('span', { class:'copal-inline-props-empty', text:'No properties' }));
      return pane;
    }
    const commitNative = (pairs) => {
      doc.properties = Object.fromEntries(pairs);
      doc.frontmatter = doc.properties;
      queueSave(doc, sourceValue(doc));
      render();
    };
    // Render each property as an inline chip
    for (const [key, value] of entries) {
      const display = value == null ? '' : Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value);
      const chip = h('span', { class:'copal-inline-props-chip', tabindex:'0' },
        h('strong', { text:key }),
        h('span', { text:display || '—' }));
      if (!doc.readOnly) {
        chip.addEventListener('dblclick', async () => {
          const target = captureNotesWorkbench();
          if (target.docId !== doc.id) return;
          const newVal = await styledPrompt(`Edit ${key}.`, { title: 'Edit property', defaultValue: display, confirmText: 'Save', maxLength: 512 });
          if (newVal === null) return;
          if (!notesWorkbenchCurrent(target)) { context()?.window?.setStatus('The captured property target changed. Reopen the property editor.', true); return; }
          if (native) {
            try { const currentValue = doc.properties?.[key]; const type = currentValue && typeof currentValue === 'object' && !Array.isArray(currentValue) ? 'object' : propertyType(currentValue, key); commitNative(Object.entries(doc.properties || {}).map(([k, v]) => [k, k === key ? coercePropertyValue(newVal, type) : v])); } catch (e) { context().window.setStatus(e.message, true); }
          } else {
            try { applyDocumentSource(doc, setFrontmatterProperty(sourceValue(doc), key, newVal)); render(); } catch (e) { context().window.setStatus(e.message, true); }
          }
        });
        const removeBtn = h('button', { class:'copal-inline-props-remove', text:'×', title:`Remove ${key}`, 'aria-label':`Remove ${key}`, onclick:() => {
          if (native) commitNative(Object.entries(doc.properties || {}).filter(([k]) => k !== key));
          else { applyDocumentSource(doc, removeFrontmatterProperty(sourceValue(doc), key)); render(); }
        } });
        chip.append(removeBtn);
      }
      pane.append(chip);
    }
    // Add property form
    if (!doc.readOnly) {
      const addBtn = h('button', { class:'copal-inline-props-add', text:'＋', title:'Add property', 'aria-label':'Add property' });
      addBtn.addEventListener('click', async () => {
        const target = captureNotesWorkbench();
        if (target.docId !== doc.id) return;
        const key = await styledPrompt('Property name', { title: 'Add property', confirmText: 'Next', maxLength: 96 });
        if (!key?.trim()) return;
        const val = await styledPrompt('Property value', { title: `Add ${key.trim()}`, confirmText: 'Add', maxLength: 1024 });
        if (val === null) return;
        if (!notesWorkbenchCurrent(target)) { context()?.window?.setStatus('The captured property target changed. Reopen Add property.', true); return; }
        if (native) {
          try { commitNative([...Object.entries(doc.properties || {}), [key.trim(), val]]); } catch (e) { context().window.setStatus(e.message, true); }
        } else {
          try { applyDocumentSource(doc, setFrontmatterProperty(sourceValue(doc), key.trim(), val)); render(); } catch (e) { context().window.setStatus(e.message, true); }
        }
      });
      pane.append(addBtn);
    }
    return pane;
  }

  function propertiesPane(doc) {
    const pane = h('div', { class:'copal-properties-pane' });
    const native = doc.kind === 'note' || doc.kind === 'wiki';
    const parsed = native
      ? { valid:true, entries:Object.entries(doc.properties || {}).map(([key, value]) => ({ key, value })) }
      : parseFrontmatter(sourceValue(doc));
    if (!parsed.valid) return h('div', { class:'copal-inspector-error' }, h('strong', { text:'Properties unavailable' }), h('p', { text:parsed.error }), h('p', { text:'Source is preserved. Repair the opening/closing --- markers in Source mode.' }));
    if (doc.readOnly) {
      pane.append(h('p', { class:'copal-empty-inline', text:'Built-in shared knowledge · read only' }));
      for (const entry of parsed.entries) pane.append(h('div', { class:'copal-property-editor' },
        h('strong', { text:entry.key }), h('span', { text:typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value) })));
      return pane;
    }
    const commitNative = (pairs) => {
      const keys = pairs.map(([key]) => key);
      if (keys.some((key) => !/^[A-Za-z0-9_.-]+$/.test(key))) throw new Error('Property names may contain letters, numbers, dots, dashes, and underscores.');
      if (new Set(keys).size !== keys.length) throw new Error('Property names must be unique.');
      doc.properties = Object.fromEntries(pairs);
      doc.frontmatter = doc.properties;
      queueSave(doc, sourceValue(doc));
      render();
    };
    for (const entry of parsed.entries) {
      const type = native && entry.value && typeof entry.value === 'object' && !Array.isArray(entry.value) ? 'object' : propertyType(entry.value, entry.key);
      const keyInput = h('input', { class:'copal-property-key', value:entry.key, 'aria-label':`Property name ${entry.key}` });
      keyInput.addEventListener('change', () => {
        try {
          if (native) commitNative(Object.entries(doc.properties || {}).map(([key, value]) => [key === entry.key ? keyInput.value.trim() : key, value]));
          else { applyDocumentSource(doc, renameFrontmatterProperty(sourceValue(doc), entry.key, keyInput.value.trim())); render(); }
        }
        catch (error) { keyInput.value = entry.key; context().window.setStatus(error.message, true); }
      });
      const row = h('div', { class:'copal-property-editor' }, keyInput);
      if (type === 'source') {
        row.append(h('span', { text:'Complex value—edit in Source mode.' }));
      } else {
        const select = h('select', { 'aria-label':`Type for ${entry.key}` }, PROPERTY_TYPES.map((item) => h('option', { value:item, text:item })));
        select.value = type;
        let input = propertyInput(entry, type);
        const commit = () => {
          try {
            const nextType = select.value;
            const value = nextType === 'checkbox' ? input.checked : input.value;
            if (native) commitNative(Object.entries(doc.properties || {}).map(([key, current]) => [key, key === entry.key ? coercePropertyValue(value, nextType) : current]));
            else { const content = setFrontmatterProperty(sourceValue(doc), entry.key, value, nextType); applyDocumentSource(doc, content); render(); }
          } catch (error) {
            context().window.setStatus(error.message, true);
          }
        };
        input.setAttribute('aria-label', `Value for ${entry.key}`); input.addEventListener('change', commit);
        select.addEventListener('change', commit);
        row.append(select, input);
      }
      const move = (direction) => {
        if (!native) { applyDocumentSource(doc, moveFrontmatterProperty(sourceValue(doc), entry.key, direction)); render(); return; }
        const pairs = Object.entries(doc.properties || {}); const index = pairs.findIndex(([key]) => key === entry.key); const target = index + direction;
        if (index < 0 || target < 0 || target >= pairs.length) return;
        [pairs[index], pairs[target]] = [pairs[target], pairs[index]]; commitNative(pairs);
      };
      row.append(commandButton('↑', () => move(-1), { title:`Move ${entry.key} up`, 'aria-label':`Move ${entry.key} up` }));
      row.append(commandButton('↓', () => move(1), { title:`Move ${entry.key} down`, 'aria-label':`Move ${entry.key} down` }));
      row.append(commandButton('×', () => {
        if (native) commitNative(Object.entries(doc.properties || {}).filter(([key]) => key !== entry.key));
        else { const content = removeFrontmatterProperty(sourceValue(doc), entry.key); applyDocumentSource(doc, content); render(); }
      }, { title:`Remove ${entry.key}`, 'aria-label':`Remove ${entry.key}` }));
      pane.append(row);
    }
    const add = h('form', { class:'copal-property-add' });
    const key = h('input', { placeholder:'property', 'aria-label':'New property name' });
    const value = h('input', { placeholder:'value', 'aria-label':'New property value' });
    const type = h('select', { 'aria-label':'New property type' }, PROPERTY_TYPES.map((item) => h('option', { value:item, text:item })));
    add.append(key, type, value, commandButton('Add', () => {}, { type:'submit' }));
    add.addEventListener('submit', async (event) => {
      event.preventDefault(); if (!key.value.trim()) return;
      try {
        if (native) commitNative([...Object.entries(doc.properties || {}), [key.value.trim(), coercePropertyValue(value.value, type.value)]]);
        else { const content = setFrontmatterProperty(sourceValue(doc), key.value.trim(), value.value, type.value); applyDocumentSource(doc, content); render(); }
      } catch (error) { context().window.setStatus(error.message, true); }
    });
    pane.append(add);
    if (!parsed.entries.length) pane.prepend(h('p', { class:'copal-empty-inline', text:'No properties yet.' }));
    return pane;
  }

  /** Collapsible Wiki article chrome: links/backlinks and native Details. */
  function wikiArticleChrome(doc) {
    const chrome = h('details', { class:'copal-wiki-article-chrome' });
    chrome.append(h('summary', { text:'Article links and details' }));
    const outgoing = (doc.links || []).map((target) => ({ kind:'link', target }));
    const relations = doc.kind === 'note' || doc.kind === 'wiki' || doc.kind === 'wiki'
      ? (doc.relations || []).filter((relation) => ['link', 'embed'].includes(relation.kind))
      : outgoing;
    const links = h('div', { class:'copal-wiki-article-links' });
    links.append(h('strong', { text:'Links ' }));
    const seen = new Set();
    for (const relation of relations) {
      const targetName = relation.target || relation.targetDocumentId || '';
      if (!targetName || seen.has(targetName)) continue;
      seen.add(targetName);
      const target = state.docs.find((candidate) => candidate.id === relation.targetDocumentId) || resolveDocumentLink(state.docs, relation.target);
      links.append(h('button', {
        class:'copal-chip',
        text:`→ ${relation.target}`,
        disabled:!target,
        onclick:() => { if (target) open(target.id, { intent:'current' }); },
      }));
    }
    const incoming = linkedMentions(state.docs, doc);
    for (const mention of incoming) {
      links.append(h('button', {
        class:'copal-chip',
        text:`← ${displayName(mention.doc)}`,
        onclick:() => {
          const leaf = open(mention.doc.id, { intent:'current' });
          if (mention.line) requestAnimationFrame(() => context().noteLeafViews.get(leaf?.id)?.editor?.focusLine(mention.line));
        },
      }));
    }
    if (!seen.size && !incoming.length) links.append(h('span', { text:'None' }));
    chrome.append(links);
    const details = h('div', { class:'copal-wiki-article-details' });
    const props = doc.properties && typeof doc.properties === 'object' ? doc.properties : {};
    const propEntries = Object.entries(props);
    if (propEntries.length) {
      const fields = h('div', { class:'copal-meme-fields' });
      for (const [key, value] of propEntries) {
        const display = Array.isArray(value) ? value.join(', ') : String(value ?? '');
        fields.append(h('span', { class:'copal-chip', text:`${key}: ${display}` }));
      }
      details.append(fields);
    } else {
      details.append(h('p', { class:'copal-empty-inline', text:'No native properties.' }));
    }
    if (isOfficialDocument(doc)) details.append(h('p', { class:'copal-empty-inline', text:'Built-in article · read-only' }));
    chrome.append(details);
    return chrome;
  }

  /** Preserved-source recovery for malformed/future/legacy Wiki records. */
  function wikiRecoveryPanel(doc) {
    const legacyMarkdown = doc.recoveryState === 'legacy-import';
    const title = legacyMarkdown
      ? 'Imported Markdown needs explicit workspace conversion'
      : doc.recoveryState === 'unsupported-future'
        ? `This article uses unsupported Wiki schema version ${doc.sourceSchemaVersion || 'newer'}`
        : 'This article is preserved but cannot be decoded';
    const panel = h('div', { class:'copal-document-error copal-wiki-recovery', role:'alert' },
      h('h2', { text:title }),
      h('p', { text:String(doc.note_error || 'The stored record cannot be projected.') }),
      h('p', { text:doc.rawPreserved ? 'Its original bytes are preserved. Download the source and use the explicit workspace conversion tools before editing.' : 'Reload or restore a valid version before editing.' }),
      h('div', { class:'copal-dialog-actions' },
        doc.rawPreserved ? h('button', {
          class:'copal-btn',
          text:doc.recoveryState === 'unsupported-future' ? 'Download original' : 'Download preserved source',
          onclick:() => { window.location.href = `${state.api}/api/copal/documents/${encodeURIComponent(doc.id)}/download?workspace=${encodeURIComponent(state.workspace)}`; },
        }) : null,
      ));
    return panel;
  }

  function linksPane(doc) {
    const pane = h('div', { class:'copal-links-pane' });
    if (needsFullIndex()) {
      const status = h('p', {role:'status', text:'Loading documents…'});
      pane.append(status);
      void loadFullIndex().then(loaded => {
        if (loaded && pane.isConnected) pane.replaceWith(linksPane(doc));
      }).catch(error => {
        if (pane.isConnected) status.textContent = error.message;
      });
      return pane;
    }
    const filter = h('input', { class:'copal-links-filter', type:'search', placeholder:'Filter links…', 'aria-label':'Filter linked views' });
    const sort = h('select', { class:'copal-links-sort', 'aria-label':'Sort linked views' }, h('option', { value:'name', text:'Name' }), h('option', { value:'path', text:'Path' }));
    pane.append(h('div', { class:'copal-links-controls' }, filter, sort));
    const section = (title) => { const root = h('section', {}, h('h3', { text:title })); pane.append(root); return root; };
    const outgoing = section('Outgoing links');
    const relations = doc.kind === 'note' || doc.kind === 'wiki'
      ? (doc.relations || []).filter((relation) => ['link', 'embed'].includes(relation.kind))
      : (doc.links || []).map((target) => ({ kind:'link', target }));
    for (const relation of [...relations].sort((a, b) => a.target.localeCompare(b.target))) {
      const target = state.docs.find((candidate) => candidate.id === relation.targetDocumentId) || resolveDocumentLink(state.docs, relation.target);
      const label = relation.kind === 'embed' ? `Embed · ${relation.target}` : relation.target;
      outgoing.append(h('button', { class:'copal-doc-row copal-link-result', 'data-sort-name':target ? displayName(target) : relation.target, 'data-sort-path':target?.name || relation.target, disabled:!target, onclick:() => target && open(target.id) }, h('strong', { text:target ? label : `${label} · unresolved` }), target ? h('small', { text:target.name }) : null));
    }
    if (!relations.length) outgoing.append(h('p', { class:'copal-empty-inline', text:'No outgoing links.' }));
    const backlinks = section('Linked mentions');
    const incoming = linkedMentions(state.docs, doc);
    for (const mention of incoming) backlinks.append(h('button', { class:'copal-doc-row copal-link-result', 'data-sort-name':displayName(mention.doc), 'data-sort-path':mention.doc.name, onclick:() => {
      const leaf = open(mention.doc.id); if (mention.line) requestAnimationFrame(() => context().noteLeafViews.get(leaf?.id)?.editor?.focusLine(mention.line));
    } }, h('strong', { text:mention.doc.name }), h('small', { text:mention.snippet })));
    if (!incoming.length) backlinks.append(h('p', { class:'copal-empty-inline', text:'No linked mentions.' }));
    const unlinked = section('Unlinked mentions');
    for (const mention of unlinkedMentions(state.docs, doc)) unlinked.append(h('button', { class:'copal-mention-row copal-link-result', 'data-sort-name':displayName(mention.doc), 'data-sort-path':mention.doc.name, onclick:() => open(mention.doc.id) }, h('strong', { text:mention.doc.name }), h('span', { text:mention.snippet })));
    if (unlinked.children.length === 1) unlinked.append(h('p', { class:'copal-empty-inline', text:'No unlinked mentions.' }));
    const refresh = () => {
      const query = filter.value.trim().toLowerCase();
      for (const result of pane.querySelectorAll('.copal-link-result')) result.hidden = !!query && !result.textContent.toLowerCase().includes(query);
      for (const root of pane.querySelectorAll('section')) {
        const rows = [...root.querySelectorAll('.copal-link-result')].sort((a, b) => String(a.dataset[sort.value === 'path' ? 'sortPath' : 'sortName']).localeCompare(String(b.dataset[sort.value === 'path' ? 'sortPath' : 'sortName'])));
        root.append(...rows);
      }
    };
    filter.addEventListener('input', refresh); sort.addEventListener('change', refresh);
    return pane;
  }

  function focusOutline(leaf, entry) {
    const cache = context().noteLeafViews.get(leaf.id);
    if (officialTranslationId(cache?.doc) && leaf.mode !== 'source') {
      cache.body.querySelector(`[data-line="${entry.line}"]`)?.scrollIntoView({ block:'center' });
      return;
    }
    if (leaf.mode === 'reading') {
      cache?.reading?.querySelector(`[data-line="${entry.line}"]`)?.scrollIntoView({ block:'center' });
      return;
    }
    cache?.editor?.focusLine(entry.line);
  }

  function focusSourceRange(docId, range, isCurrent) {
    const workspace = ensureWorkspace();
    const leaf = activeLeaf(workspace);
    if (!leaf || leaf.docId !== docId) return;
    const current = context();
    const focusOwner = document.activeElement;
    requestAnimationFrame(async () => {
      if (current !== context() || activeLeaf(workspace)?.id !== leaf.id || !isCurrent()) return;
      if (editorFactoriesLoading) await editorFactoriesLoading.catch(() => {});
      const editor = current.noteLeafViews.get(leaf.id)?.editor;
      if (editor?.getSyntaxStatus?.().state === 'loading') await editor.languageReady;
      if (current !== context() || activeLeaf(workspace)?.id !== leaf.id || !isCurrent()
          || current.noteLeafViews.get(leaf.id)?.editor !== editor
          || (document.activeElement !== focusOwner && document.activeElement !== document.body
              && document.activeElement !== editor?.view?.contentDOM)) return;
      const view = editor?.view;
      if (!view?.dom?.isConnected || range.to > view.state.doc.length) return;
      editor.focus();
      view.dispatch({selection:{anchor:range.from,head:range.to},scrollIntoView:true});
    });
  }

  function focusSourceLine(docId, line, isCurrent = () => true) {
    const workspace = ensureWorkspace();
    const leaf = activeLeaf(workspace);
    if (!leaf || leaf.docId !== docId) return false;
    const current = context();
    requestAnimationFrame(() => {
      if (current === context() && activeLeaf(workspace)?.id === leaf.id && isCurrent()) focusOutline(leaf, { line });
    });
    return true;
  }

  function outlinePane(doc, workspace) {
    const pane = h('div', { class:'copal-outline-pane' });
    const entries = outlineEntries(sourceValue(doc));
    const leaf = workspaceLeaves(workspace).find((item) => item.docId === doc.id) || activeLeaf(workspace);
    const currentEntry = (entry, source) => {
      const current = outlineEntries(source);
      return current.find((item) => item.line === entry.line && item.text === entry.text)
        || current.filter((item) => item.level === entry.level && item.text === entry.text).sort((a, b) => Math.abs(a.line - entry.line) - Math.abs(b.line - entry.line))[0]
        || null;
    };
    const move = (entry, direction) => {
      const source = sourceValue(doc); const actual = currentEntry(entry, source); if (!actual) return;
      const content = moveHeadingSection(source, actual.line, direction);
      if (content === source) return;
      applyDocumentSource(doc, content); render();
    };
    const moveTo = (entry, target) => {
      const source = sourceValue(doc); const actual = currentEntry(entry, source); const actualTarget = currentEntry(target, source);
      if (!actual || !actualTarget) return;
      const content = moveHeadingSectionTo(source, actual.line, actualTarget.line);
      if (content === source) return;
      applyDocumentSource(doc, content); render();
    };
    for (const entry of entries) {
      const row = h('div', { class:'copal-outline-entry', draggable:'true', style:`--depth:${entry.level}`, 'data-line':entry.line },
        h('button', { class:'copal-outline-row', text:entry.text, onclick:() => focusOutline(leaf, entry) }),
        commandButton('↑', () => move(entry, -1), { 'aria-label':`Move ${entry.text} up` }),
        commandButton('↓', () => move(entry, 1), { 'aria-label':`Move ${entry.text} down` }));
      row.addEventListener('dragstart', (event) => event.dataTransfer.setData('text/x-copal-heading-line', String(entry.line)));
      row.addEventListener('dragover', (event) => event.preventDefault());
      row.addEventListener('drop', (event) => { event.preventDefault(); const from = Number(event.dataTransfer.getData('text/x-copal-heading-line')); const source = entries.find((item) => item.line === from); if (source && source.line !== entry.line) moveTo(source, entry); });
      pane.append(row);
    }
    if (!entries.length) pane.append(h('p', { class:'copal-empty-inline', text:'No headings.' }));
    return pane;
  }

  function recentDocuments(workspace, docs) {
    const ids = new Set(workspace.recent);
    const byId = new Map();
    for (const doc of docs) {
      if (ids.has(doc.id) && !doc.virtual && !isChatResource(doc) && !OPERATIONAL_KINDS.has(doc.kind)) byId.set(doc.id, doc);
      if (ids.size === byId.size) break;
    }
    return [...ids].map(id => byId.get(id)).filter(Boolean);
  }

  function appendRecentDocuments(body, workspace) {
    const recent = recentDocuments(workspace, state.docs);
    body.append(h('header', {}, h('strong', { text:'Recent documents' })));
    for (const doc of recent) body.append(h('button', { class:'copal-doc-row', 'data-note-tree-key':`document:${doc.id}`, text:doc.name, onclick:() => open(doc.id) }));
    if (!recent.length) body.append(h('p', { class:'copal-empty-inline', text:'No recent documents.' }));
  }

  function documentTags(doc) {
    const indexedTags = Array.isArray(doc.tags) ? doc.tags : [];
    const tags = [...new Set(indexedTags.map(tag => String(tag).trim().replace(/^#/, '')).filter(Boolean))];
    const body = tags.length
      ? h('div', { class:'copal-inline-props' }, ...tags.map(tag => h('span', { class:'copal-inline-props-chip', text:`#${tag}` })))
      : h('p', { class:'copal-empty-inline', text:'No tags.' });
    return h('section', { 'aria-label':'Document tags' }, h('h3', { text:'Tags' }), body);
  }

  function rightSidebar(workspace, shellState) {
    const doc = inspectorDoc(workspace);
    const aside = h('aside', { id:`copal-${presentationId}-right-sidebar`, class:'copal-notes-sidebar' });
    aside.style.setProperty('--copal-pane-width', `${workspace.right.width}px`);
    const tabs = h('div', { class:'copal-inspector-tabs', role:'tablist' });
    const panelIds = workspacePanelsForSide(workspace, 'right');
    for (const key of panelIds) {
      const def = NOTES_PANELS[key];
      if (!def) continue;
      tabs.append(h('button', { class:workspace.right.tab === key ? 'active' : '', role:'tab', 'aria-selected':String(workspace.right.tab === key), text:def.label, 'data-panel-id':key, onclick:() => { workspace.right.tab = key; persist(true); render(); } }));
    }
    addRovingFocus(tabs, panelIds, (id) => { workspace.right.tab = id; persist(true); render(); });
    const pin = commandButton(workspace.right.pinnedDocId ? 'Unpin' : 'Pin', () => { workspace.right.pinnedDocId = workspace.right.pinnedDocId ? null : activeLeaf(workspace)?.docId || null; persist(true); render(); }, { 'aria-pressed':String(!!workspace.right.pinnedDocId) });
    const body = h('div', { class:'copal-inspector-body', role:'region', 'aria-label':NOTES_PANELS[workspace.right.tab]?.label, 'data-note-panel':workspace.right.tab });
    if (workspace.right.tab === 'recent') appendRecentDocuments(body, workspace);
    else if (!doc) body.append(h('p', { class:'copal-empty-inline', text:'No active document.' }));
    else if (doc.virtual) body.append(h('p', { class:'copal-empty-inline', text:'Timeline is a canonical database view. Select a note to inspect properties, links, or outline.' }));
    else if (workspace.right.tab === 'properties') {
      if (presentationId === 'notes') body.append(documentTags(doc));
      body.append(propertiesPane(doc));
    }
    else if (workspace.right.tab === 'links') body.append(linksPane(doc));
    else if (workspace.right.tab === 'outline') body.append(outlinePane(doc, workspace));
    aside.append(h('header', { class:'copal-shell-side-header right' }, tabs, pin,
      ...(shellState.compact ? [] : [shellState.controls.right])), body, resizeHandle('right', workspace));
    return aside;
  }

  function showExplorer(forceOpen = false) {
    const current = context();
    const workspace = ensureWorkspace();
    if (!current || !workspace) return;
    if (manualWorkspace(workspace,current)) {
      if (shellViewport().narrow) current.noteDrawer = forceOpen || current.noteDrawer !== 'left' ? 'left' : null;
      else current.noteManualExplorerOpen = forceOpen || current.noteManualExplorerOpen === false;
      render();
      return;
    }
    const visible = shellViewport().narrow ? current.noteDrawer === 'left' : current.noteImageExplorer?.left ?? workspace.left.open;
    const selected = workspace.left.tab === 'files';
    workspace.left.tab = 'files';
    if (!visible || (selected && !forceOpen)) toggleSidebar('left');
    else { persist(true); render(); }
  }

  function ribbon(workspace, visible) {
    const icons = {files:'folder', search:'search', recent:'clock', properties:'settings', links:'link', outline:'list'};
    const panels = workspacePanelsForSide(workspace,'left').filter(id => !mountEditorActivity || id !== 'files');
    const activatePanel = (id, collapse = false) => {
      if (collapse && visible && workspace.left.tab === id) toggleSidebar('left');
      else {
        const current = context();
        workspace.left.tab = id;
        if (shellViewport().narrow) current.noteDrawer = 'left';
        else if (current.noteImageExplorer) current.noteImageExplorer.left = true;
        else workspace.left.open = true;
        persist(true); render();
      }
      context()?.window.body.querySelector(`[data-rail-panel="${id}"]`)?.focus({preventScroll:true});
    };
    const tabs = h('div',{role:'tablist','aria-label':'Editor sidebar panels','aria-orientation':'vertical'});
    for (const id of panels) {
      const label = NOTES_PANELS[id].label;
      const selected = workspace.left.tab === id;
      tabs.append(iconCommandButton(icons[id], () => activatePanel(id,true), {type:'button',role:'tab',
        class:selected && visible ? 'active' : '', 'data-rail-panel':id, title:label,'aria-label':label,
        'aria-controls':`copal-${presentationId}-left-sidebar`, 'aria-selected':String(selected && visible),tabindex:selected || (!panels.includes(workspace.left.tab) && id === panels[0]) ? '0' : '-1'}));
    }
    addRovingFocus(tabs,panels,id => activatePanel(id));
    const shortcuts = workspace.settings.ribbon ? h('div',{class:'copal-ribbon-shortcuts'},
      ...(!manualWorkspace(workspace) ? [iconCommandButton('file-plus', () => createNew(),{title:editorNewPageLabel(workspace),'aria-label':editorNewPageLabel(workspace)})] : []),
      iconCommandButton('timeline', () => open(TIMELINE_DOCUMENT.id),{title:'Open Timeline','aria-label':'Open Timeline'}),
      iconCommandButton('terminal',showCommands,{title:'Command palette','aria-label':'Command palette'})) : null;
    if (!mountEditorActivity) return h('nav', {class:'copal-notes-ribbon','aria-label':'Editor navigation'},tabs,shortcuts);
    const contents = document.createDocumentFragment();
    contents.append(tabs);
    if (shortcuts) contents.append(shortcuts);
    return contents;
  }

  function syncLeafVisibility(current, leaves) {
    const visible = new Set(leaves.map(leaf => leaf.id));
    for (const image of current.noteImages?.values() || []) {
      for (const view of image.views.values()) view.runtime?.setVisible(visible.has(view.leafId));
    }
    for (const [id, cache] of current.noteLeafViews || []) {
      if (visible.has(id) || cache.suspended) continue;
      cache.suspended = true;
      cache.graphicalMedia?.dispose(); cache.graphicalMedia = null;
      disposeMediaLeaf(cache);
      if (cache.readingFrame != null) cancelAnimationFrame(cache.readingFrame);
      cache.readingFrame = null; cache.readingPending = null;

      disposeSheet(cache);
      // The buffer owns text, pending saves and undo. The leaf retains selection
      // and scroll; only the view and its DOM observers are released here.
      disposeRawEditor(cache);
      cache.previewValue = null;
    }
  }

  function suspendHiddenLeaves() {
    const current = context();
    if (!current) return;
    syncLeafVisibility(current, []);
    current.noteHostFileWatch?.dispose(); current.noteHostFileWatch = null;
    current.noteShellCache = null;
  }

  function render() {
    const current = context();
    if (!current?.window.visible || current.window.body?.hidden) return;
    const started = performance.now();
    activateNotes?.();
    const workspace = ensureWorkspace();
    if (!current || !workspace || !current.window.body) return;
    ensureWorkbenchProvider(current);
    trackDocumentNavigation(current, workspace);
    const docs = documents();
    const workspaceDocs = workspaceDocuments();
    const viewport = shellViewport();
    const groups = workspaceGroups(workspace);
    const singlePane = viewport.narrow && groups.length > 1
      ? groupForLeaf(workspace, workspace.activeLeafId) || groups[0] : null;
    const visibleLeaves = (singlePane ? [singlePane] : groups)
      .map(group => group.tabs.find(tab => tab.id === group.activeLeafId)).filter(Boolean);
    syncLeafVisibility(current, visibleLeaves);
    syncHostFileWatch(current,workspace,workspaceDocs,visibleLeaves);
    const leaf = activeLeaf(workspace);
    const doc = leaf ? workspaceDocs.find((item) => item.id === leaf.docId) || null : null;
    if (editorConsumer) clearLegacyManualBinding(workspace,doc);
    bindExplorerForDocument(current,workspace,leaf,doc);
    const binding=explorerBinding(workspace);
    const journalListing = binding === 'binder' ? journalPage(workspace) : null;
    const viewKey=workspace.left.folderWorkspaceRoot?.resourceKey || 'places';
    if (current.noteFilesExplorer && (binding==='copal' || binding==='binder' || current.noteFilesExplorer.viewKey!==viewKey)) {
      current.noteFilesExplorer.dispose();
      current.noteFilesExplorer=null;
    }
    if (!leaf) current.noteExplorerBindAttempt=null;
    syncFocusedImage(current,workspace);
    current.selected = doc?.id || null;
    state.selected = current.selected;
    persistActiveContext();
    bindKeys(workspace, doc);
    // Page, language and breakpoint listeners of the mounted shell: one owner,
    // released by destroy() and suspendScope().
    if (!current.noteShellScope) {
      const shellScope = current.noteShellScope = createDisposer();
      shellScope.listen(document, 'openclank:languagechange', event => {
        if (state.view !== presentationId || context() !== current || !current.noteWorkspace || !current.window.body.isConnected) return;
        const openIds = new Set(workspaceLeaves(current.noteWorkspace).map(item => item.docId));
        if (state.docs.some(item => openIds.has(item.id) && officialTranslationId(item))) render();
        const left = current.noteWorkspace.left, binder = left.binderContext;
        if (binder?.descriptor?.id !== 'default-journal' || !openIds.has(binder.homeDocumentId)) return;
        const language = event.detail?.locale;
        const applicable = () => context() === current && left.binderContext === binder
          && window.openClankI18n?.locale === language && canRefreshJournal(binder.homeDocumentId);
        // Serialize switches: an earlier request cannot finish after the newest one.
        current.journalLanguageSync = Promise.resolve(current.journalLanguageSync).then(async () => {
          if (!applicable()) return;
          const result = await filesFacadeClient.resolveBinder(binder.descriptor.id, binder.catalogRevision, binder.descriptor, {openHome:true});
          if (applicable() && result.homeDocumentId === binder.homeDocumentId) {
            await refreshJournalHead(result.homeDocumentId, result.homeHead);
          }
        }).catch(error => current.window?.setStatus(error.message, true));
      });
      shellScope.listen(window, 'pagehide', () => { persist(true); persistRecovery(); });
      shellScope.listen(window, 'beforeunload', event => {
        persistRecovery();
        const needsWarning = buffer => !buffer?.journalRecovery || Boolean(buffer.recoveryError);
        if ([...(current.noteImages?.values() || [])].some(image => image.session.isDirty()) ||
            [...(current.noteDrafts?.keys() || [])].some(id => needsWarning(current.noteBuffers?.get(id))) ||
            [...(current.noteBuffers?.values() || [])].some(buffer => buffer.state().dirty && needsWarning(buffer))) {
          event.preventDefault();
          event.returnValue = '';
        }
      });
      let layout = shellViewport();
      const resizeLayout = () => {
        if (!current.window.visible || current.window.body.hidden || !current.window.body.clientWidth) return;
        const next = shellViewport();
        if (layout.narrow === next.narrow && layout.compact === next.compact) return;
        layout = next;
        current.noteDrawer = null;
        render();
      };
      if (typeof ResizeObserver === 'function') {
        shellScope.observe(new ResizeObserver(resizeLayout)).observe(current.window.body);
        // Appending a tab and collapsing the pane both change how many tabs
        // fit. Keep the active tab's close button inside its scroll region.
        current.noteTabResize = shellScope.observe(new ResizeObserver(entries => {
          for (const {target:strip} of entries) {
            const button=strip.querySelector('.copal-note-tab.active .copal-note-tab-close');
            if (!button || !strip.clientWidth || strip.scrollWidth <= strip.clientWidth) continue;
            const bounds=strip.getBoundingClientRect(), tab=button.parentElement.getBoundingClientRect();
            const edge=tab.width>bounds.width ? button.getBoundingClientRect() : tab;
            if (edge.right>bounds.right) strip.scrollLeft+=edge.right-bounds.right;
            else if (edge.left<bounds.left) strip.scrollLeft+=edge.left-bounds.left;
          }
        }));
      }
      for (const value of [NOTES_NARROW_QUERY, NOTES_COMPACT_QUERY]) {
        shellScope.listen(window.matchMedia(value), 'change', resizeLayout);
      }
    }

    syncImageExplorer(current, leaf);
    current.noteDrawer ||= null;
    if (!viewport.compact) current.noteDrawer = null;
    if (!viewport.narrow && current.noteDrawer === 'left') current.noteDrawer = null;
    if (current.noteDrawer && !current.noteDrawerRelease) {
      current.noteDrawerRelease = registerMenuDismiss(() => {
        current.noteDrawerRelease = null;
        dismissDrawer(current);
      });
    } else if (!current.noteDrawer && current.noteDrawerRelease) {
      current.noteDrawerRelease();
      current.noteDrawerRelease = null;
    }
    // A large explorer is expensive to reconstruct. Keep the complete shell
    // attached for no-op renders; workspace, document-array identity, and the
    // local source revision make the cache invalid whenever visible state can
    // have changed. This preserves focus and live editor nodes while avoiding
    // repeated 5k-entry DOM construction during warm interaction cycles.
    const renderCacheKey = JSON.stringify([
      currentScope(current),
      serializeNotesWorkspace(workspace),
      current.selected,
      current.noteDrawer || null,
      binding,
      current.noteManualExplorerOpen !== false,
      current.noteImageExplorer?.left ?? null,
      current.noteImageExplorer?.right ?? null,
      viewport.narrow,
      viewport.compact,
      current.noteRenderVersion || 0,
      state.documentsLoaded,
      journalListing && [journalListing.key, journalListing.loading, journalListing.error?.message, journalListing.cursor, journalListing.snapshot, journalListing.docs.length],
      window.openClankI18n?.locale || 'en',
      // Authorization/listing readiness lives outside the persisted layout.
      // Its transitions must replace stale rendered controls even when the
      // renewed ref and rows happen to be identical to the saved page.
      current.noteResourceRootReady === true,
      current.noteResourceLoading === true,
      current.noteResourceRootError || '',
      current.noteResourceRootValidationEpoch || 0,
      current.noteResourceRequestEpoch || 0,
    ]);
    const cached = current.noteShellCache;
    if (cached && cached.key === renderCacheKey && cached.docs === state.docs && cached.shell?.isConnected) {
      current.noteMetrics.renders += 1;
      current.noteMetrics.lastRenderMs = performance.now() - started;
      cached.shell.dataset.renderMs = current.noteMetrics.lastRenderMs.toFixed(2);
      void syncFilesTabs(current, workspace);
      afterRender?.(cached.shell, leaf);
      return;
    }
    // Building the next shell moves live leaf nodes into a detached tree.
    // Capture the editing target *before* that move causes the browser to blur.
    const previousFocus = current.window.body.contains(document.activeElement) ? document.activeElement : null;
    current.notePanelPositions = capturePanelPositions(current.window.body, current.notePanelPositions);
    const controls = ensureShellControls();
    for (const button of Object.values(controls)) {
      for (const animation of button.getAnimations()) animation.cancel();
      button.style.pointerEvents = '';
    }
    const before = Object.fromEntries(Object.entries(controls).map(([side, button]) => [side, button.isConnected ? button.getBoundingClientRect() : null]));
    const focusedSide = document.activeElement === controls.right ? 'right' : null;
    const filesActive = ['files', 'graph', 'wiki'].includes(editorTabView(leaf));
    const leftVisible = editorConsumer && leftSidebarVisible(workspace,current,viewport,sidebarKind(leaf));
    const rightVisible = !filesActive && (viewport.compact ? current.noteDrawer === 'right' : (current.noteImageExplorer?.right ?? workspace.right.open));
    const controlGroupId = groupForLeaf(workspace, workspace.activeLeafId)?.id || workspaceGroups(workspace)[0]?.id || null;
    const shellState = { ...viewport, controls, controlGroupId, rightVisible };
    syncShellControl(controls.right, rightVisible, !viewport.compact && rightVisible ? 'sidebar' : 'tabs');

    const shell = h('div', {
      class:`copal-notes-workspace${leftVisible ? '' : ' left-closed'}${rightVisible ? '' : ' right-closed'}${workspace.settings.ribbon ? ' ribbon-open' : ''}${viewport.narrow ? ' narrow' : viewport.compact ? ' compact' : ''}`,
      style:`--copal-right-width:${workspace.right.width}px`,
      'data-preview-layout':workspace.settings.previewLayout,
      'data-editor-constructions':current.noteMetrics.editorConstructions,
      'data-drawer':current.noteDrawer || 'none',
    });
    const activity = editorConsumer ? ribbon(workspace,leftVisible) : null;
    if (activity && !mountEditorActivity) shell.append(activity);
    if (leftVisible) shell.append(createViewSidebar(workspace,leaf));
    const main = h('main', { class:'copal-notes-main' });
    if (singlePane) {
      const picker = h('select', { class:'orb-pane-picker', 'aria-label':window.openClankI18n?.t?.('Switch pane') || 'Switch pane' });
      groups.forEach((group, index) => {
        const tab = group.tabs.find(item => item.id === group.activeLeafId);
        const doc = workspaceDocs.find(item => item.id === tab?.docId);
        const label = {files:'Files', text:'Text', wiki:'Wiki', graph:'Graph', image:'Images'}[tab?.view] || '';
        const title = doc ? displayName(doc) : (window.openClankI18n?.t?.(label) || label);
        const pane = window.openClankI18n?.key?.('ui.orb.pane.number', [index + 1]) || 'Pane ' + (index + 1);
        picker.append(h('option', { value:group.id, selected:group === singlePane,
          'data-i18n-skip':'', text:[pane, title].filter(Boolean).join(' · ') }));
      });
      picker.addEventListener('change', () => {
        const target = groups.find(group => group.id === picker.value);
        if (!target || !picker.isConnected) return;
        setActive(target.id, target.activeLeafId);
        focusSplitTab(target.activeLeafId);
      });
      main.append(picker);
    }
    main.append(renderNode(singlePane || workspace.root, workspace, workspaceDocs, shellState));
    shell.append(main);
    if (rightVisible) shell.append(rightSidebar(workspace, shellState));
    if (current.noteDrawer) shell.append(h('button', { class:'copal-shell-scrim', type:'button', 'aria-label':'Close Editor sidebar', onclick:() => dismissDrawer(current) }));

    const validLeaves = new Set(workspaceLeaves(workspace).map((item) => item.id));
    for (const leafId of [...current.noteLeafViews.keys()]) if (!validLeaves.has(leafId)) disposeLeaf(leafId);
    current.noteFilesTabs?.retain(new Set(workspaceLeaves(workspace).filter(item => item.view === 'files').map(item => item.id)));
    current.window.body.querySelectorAll('.copal-sidebar-resize').forEach(handle => handle._copalResizeCleanup?.());
    if (mountEditorActivity) {
      const previousPanel = previousFocus?.closest?.('[data-rail-panel]')?.dataset.railPanel;
      mountEditorActivity(activity, leftVisible && workspace.left.tab === 'files' && explorerBinding(workspace) === 'binder');
      const previousShell = current.window.body.querySelector(':scope > .copal-notes-workspace');
      if (previousShell) previousShell.replaceWith(shell);
      else current.window.body.append(shell);
      if (previousPanel) current.window.body.querySelector(`[data-rail-panel="${previousPanel}"]`)?.focus({ preventScroll:true });
    } else current.window.body.replaceChildren(shell);
    current.noteTabResize?.disconnect();
    for (const strip of shell.querySelectorAll('.copal-note-tab-scroll')) current.noteTabResize?.observe(strip);
    void syncFilesTabs(current, workspace);
    restorePanelPositions(current.window.body, current.notePanelPositions);
    const previousGroup = previousFocus?.closest?.('[data-group-id]');
    if (previousFocus?.isConnected && (!previousGroup || previousGroup.classList.contains('active-group'))) {
      const editorHost = previousFocus.closest?.('.cm-editor');
      const editorCache = editorHost
        ? [...current.noteLeafViews.values()].find((cache) => cache.editor && cache.root.contains(editorHost))
        : null;
      // A reattached CodeMirror surface must be refocused through the view so
      // its input binding (EditContext) re-attaches; a raw element focus on an
      // already-active node is a no-op and leaves typing dead until blur.
      if (editorCache) { previousFocus.blur?.(); editorCache.editor.focus(); }
      else previousFocus.focus({ preventScroll:true });
    }
    finishShellControlMove(controls, before, focusedSide);
    afterRender?.(shell, leaf);
    current.noteShellCache = { key:renderCacheKey, docs:state.docs, shell };
    current.noteMetrics.renders += 1;
    current.noteMetrics.lastRenderMs = performance.now() - started;
    shell.dataset.renderMs = current.noteMetrics.lastRenderMs.toFixed(2);
    shell.dataset.editorConstructions = String(current.noteMetrics.editorConstructions);
    const paneIds = [...shell.querySelectorAll('.copal-note-leaf')].filter(el => el.getClientRects().length)
      .map(el => findWorkspaceLeaf(workspace, el.dataset.leafId)?.docId).filter(Boolean);
    if (new Set(paneIds).size >= 2) acknowledgeVisible(shell, 'editor.split.presented', { mounted:true, documentIds:paneIds }, { workspaceId:state.workspace });
    if (doc && isOfficialDocument(doc) && String(doc.properties?.docId || '') !== FORMATTING_DEMO_DOC_ID) {
      acknowledgeVisible(shell, 'official.doc.opened', { resourceId:doc.id, provisionedResource:true }, { workspaceId:state.workspace });
    }
    persist();
  }

  function loadSaved(current, saved) {
    current.noteSaved = saved && typeof saved === 'object' ? saved : {};
  }

  function getNotesPanels() {
    const workspace = ensureWorkspace();
    return Object.entries(NOTES_PANELS).map(([id, def]) => ({ id, label:def.label, allowedSides:[...def.allowedSides], side:workspace?.panels?.[id]?.side || def.defaultSide, order:workspace?.panels?.[id]?.order ?? def.defaultOrder, hidden:workspace?.panels?.[id]?.hidden === true }));
  }

  function updateNotesPanel(id, patch = {}) {
    const workspace = ensureWorkspace();
    const def = NOTES_PANELS[id];
    if (!workspace || !def || !workspace.panels?.[id]) throw new Error('Unknown Editor panel');
    const current = workspace.panels[id];
    if (patch.side && !def.allowedSides.includes(patch.side)) throw new Error('Panel side is not allowed');
    if (patch.side && patch.side !== current.side) {
      const destination = Object.entries(workspace.panels).filter(([key, item]) => key !== id && item.side === patch.side).map(([, item]) => item.order);
      current.side = patch.side; current.order = destination.length ? Math.max(...destination) + 1 : 0;
    }
    if (typeof patch.hidden === 'boolean') current.hidden = patch.hidden;
    if (!current.hidden && (patch.move === 'up' || patch.move === 'down')) {
      const peers = Object.entries(workspace.panels).filter(([key, item]) => key !== id && item.side === current.side && !item.hidden && !['files', 'search'].includes(key)).sort(([, a], [, b]) => a.order - b.order);
      const index = peers.findIndex(([key]) => key === id);
      const ordered = [...peers, [id, current]].sort(([, a], [, b]) => a.order - b.order);
      const own = ordered.findIndex(([key]) => key === id);
      const target = patch.move === 'up' ? own - 1 : own + 1;
      if (target >= 0 && target < ordered.length) [ordered[own][1].order, ordered[target][1].order] = [ordered[target][1].order, ordered[own][1].order];
    }
    // One normalization/persist/render pass. Locked panels remain left and
    // visible; active tabs fall back when their panel was hidden/moved.
    for (const [key, item] of Object.entries(workspace.panels)) if (['files', 'search'].includes(key)) { item.side = 'left'; item.hidden = false; }
    for (const side of ['left', 'right']) Object.entries(workspace.panels).filter(([, item]) => item.side === side).sort(([, a], [, b]) => a.order - b.order).forEach(([, item], index) => { item.order = index; });
    const leftVisible = workspacePanelsForSide(workspace, 'left'); const rightVisible = workspacePanelsForSide(workspace, 'right');
    if (!leftVisible.includes(workspace.left.tab)) workspace.left.tab = leftVisible[0] || null;
    if (!rightVisible.includes(workspace.right.tab)) workspace.right.tab = rightVisible[0] || null;
    persist(true); render();
    return getNotesPanels();
  }

  function workbenchLocalRevision(current, docId) {
    return current?.noteBuffers?.get(docId)?.localRevision
      ?? current?.noteDrafts?.get(docId)?.localRevision
      ?? current?.noteRevisionCounters?.get(docId) ?? 0;
  }

  function captureNotesWorkbench() {
    const current = context();
    const workspace = ensureWorkspace();
    const leaf = activeLeaf(workspace);
    const group = leaf && groupForLeaf(workspace, leaf.id);
    const doc = activeDoc(workspace);
    const cache = current?.noteLeafViews?.get(leaf?.id);
    const editor = cache?.editor?.view?.dom?.isConnected && leaf?.mode !== 'reading' ? cache.editor : null;
    const selection = editor?.view.state.selection;
    return Object.freeze({
      current, workspace, scope:currentScope(current), generation:Number(state.filesGeneration || state.contextEpoch || 0), image:current?.noteImages?.get(doc?.id) || null, imageRuntime:current?.noteImages?.get(doc?.id)?.views?.get(leaf?.image?.viewId)?.runtime || null, imageViewId:leaf?.image?.viewId || null,
      leafId:leaf?.id || null, groupId:group?.id || null, docId:doc?.id || null, doc,
      name:doc?.name || '', head:String(doc?.head || doc?.resource?.revision?.value || ''),
      readOnly:Boolean(doc?.readOnly || doc?.builtin || doc?.virtual || doc?.note_error || doc?.rawPreserved),
      pinned:leaf?.pinned === true, mode:leaf?.mode || '', view:leaf?.view || '',
      folder:editorCreationFolder(workspace, current), anchor:workspace?.left?.folderWorkspaceRoot || null,
      folderEpoch:current?.noteResourceRequestEpoch || 0,
      buffer:current?.noteBuffers?.get(doc?.id) || null, localRevision:workbenchLocalRevision(current, doc?.id),
      editor, documentIdentity:editor?.view.state.doc || null,
      workbookView:cache?.workbookView || null, workbookSelection:cache?.workbookView?.getSelection?.() || null,
      slideView:cache?.slideView || null, slideSelection:cache?.slideView?.getSelection?.() || null,
      ranges:selection ? selection.ranges.map(range => ({ anchor:range.anchor, head:range.head })) : [],
      mainIndex:selection?.mainIndex || 0, status:editor ? getEditorStatus() : null,
    });
  }

  function notesWorkbenchCurrent(target, { allowEditing = false, allowSaved = false, allowFolderRefresh = false, generation = target?.generation } = {}) {
    const current = context();
    const workspace = current?.noteWorkspace;
    const leaf = activeLeaf(workspace);
    const doc = leaf ? workspaceDocuments().find(item => item.id === leaf.docId) || null : null;
    if (!target || !current?.window?.visible || !current.window.root?.isConnected || current !== target.current || workspace !== target.workspace || target.scope !== currentScope(current)
      || generation !== Number(state.filesGeneration || state.contextEpoch || 0)
      || (leaf?.id || null) !== target.leafId || (doc?.id || null) !== target.docId
      || (leaf && groupForLeaf(workspace, leaf.id)?.id || null) !== target.groupId
      || (leaf?.pinned === true) !== target.pinned || (leaf?.mode || '') !== target.mode || (leaf?.view || '') !== target.view
      || (doc?.name || '') !== target.name
      || Boolean(doc?.readOnly || doc?.builtin || doc?.virtual || doc?.note_error || doc?.rawPreserved) !== target.readOnly
      || !allowFolderRefresh && (editorCreationFolder(workspace, current) !== target.folder || workspace?.left?.folderWorkspaceRoot !== target.anchor
        || (current?.noteResourceRequestEpoch || 0) !== target.folderEpoch)) return false;
    if (!allowEditing && workbenchLocalRevision(current, target.docId) !== target.localRevision) return false;
    if ((current.noteImages?.get(target.docId) || null) !== target.image) return false;
    if ((target.image?.views?.get(target.imageViewId)?.runtime || null) !== target.imageRuntime) return false;
    if (!allowEditing && !allowSaved && (String(doc?.head || doc?.resource?.revision?.value || '') !== target.head
      || (current.noteBuffers?.get(target.docId) || null) !== target.buffer)) return false;
    if (target.editor) {
      if (current.noteLeafViews?.get(target.leafId)?.editor !== target.editor || !target.editor.view.dom.isConnected) return false;
      if (!allowEditing) {
        const selection = target.editor.view.state.selection;
        if (target.editor.view.state.doc !== target.documentIdentity || selection.mainIndex !== target.mainIndex
          || selection.ranges.length !== target.ranges.length
          || !selection.ranges.every((range, index) => range.anchor === target.ranges[index].anchor && range.head === target.ranges[index].head)) return false;
      }
    }
    return true;
  }

  // A captured target is only an address to the existing transaction owner;
  // it is not a source or write grant and cannot be reconstructed by callers.
  const summaryDocumentTargets = new WeakMap();
  function captureSummaryDocumentTarget() {
    const target = captureNotesWorkbench(), doc = target.doc;
    const resource = doc?.resource, key = resource?.key || doc?.resourceKey;
    const scope = bufferScope(target.current);
    if (!doc || target.readOnly || !['note','markdown'].includes(doc.kind)
        || !key || !scope?.accountId || document.body?.dataset?.accountId !== scope.accountId
        || resource?.capabilities?.edit === false
        || (doc.sharedText && (doc.sharedText.format !== 'text' || !doc.sharedText.adapter || doc.sharedText.isCurrent?.() !== true))
        || !notesWorkbenchCurrent(target)) return null;
    const source = sourceValue(doc), localRevision = workbenchLocalRevision(target.current, doc.id);
    const handle = Object.freeze({name:String(doc.name || 'Document')});
    summaryDocumentTargets.set(handle, {target, doc, resource, key:JSON.stringify(key), scope, source, localRevision});
    return handle;
  }

  function insertSummaryDocumentSection(handle, {section, marker} = {}) {
    const captured = handle && summaryDocumentTargets.get(handle);
    if (!captured || typeof section !== 'string' || !section || typeof marker !== 'string' || !marker
        || section.length > 1048576 || !section.isWellFormed()
        || !/^<!-- openclank-summary-section:v1:[0-9a-f]{64} -->$/.test(marker)
        || !section.startsWith(marker + '\n') || section.indexOf(marker) !== section.lastIndexOf(marker))
      return {outcome:'failed',message:'Summary insertion unavailable.'};
    const {target, doc, resource, key, scope, source, localRevision} = captured;
    const liveKey = doc.resource?.key || doc.resourceKey;
    if (!notesWorkbenchCurrent(target) || target.readOnly || doc.resource !== resource
        || JSON.stringify(liveKey) !== key || !sameSaveScope(bufferScope(target.current), scope)
        || document.body?.dataset?.accountId !== scope.accountId || !['note','markdown'].includes(doc.kind)
        || doc.resource?.capabilities?.edit === false
        || (doc.sharedText && (doc.sharedText.format !== 'text' || !doc.sharedText.adapter || doc.sharedText.isCurrent?.() !== true))
        || workbenchLocalRevision(target.current,doc.id) !== localRevision || sourceValue(doc) !== source || source.includes(marker))
      return {outcome:'failed',message:'The document changed or the summary is already present.'};
    const separator = !source || source.endsWith('\n\n') ? '' : source.endsWith('\n') ? '\n' : '\n\n';
    const result = applyDocumentTransaction(doc, text => text + separator + section,
      {origin:'code-summary-section',expectedSource:source,expectedLocalRevision:localRevision});
    if (result.outcome === 'queued' || result.outcome === 'unchanged') summaryDocumentTargets.delete(handle);
    return result;
  }

  // Append-only wiki write. Same drift guards as insertSummaryDocumentSection;
  // never removes or replaces existing text. {preview:true} only classifies.
  function insertWikiPages(handle, {indexMarkdown, pages, preview = false} = {}) {
    const captured = handle && summaryDocumentTargets.get(handle);
    if (!captured || typeof indexMarkdown !== 'string' || !Array.isArray(pages))
      return {outcome:'failed',message:'Wiki insertion unavailable.'};
    const {target, doc, resource, key, scope, source, localRevision} = captured;
    const liveKey = doc.resource?.key || doc.resourceKey;
    if (!notesWorkbenchCurrent(target) || target.readOnly || doc.resource !== resource
        || JSON.stringify(liveKey) !== key || !sameSaveScope(bufferScope(target.current), scope)
        || document.body?.dataset?.accountId !== scope.accountId || !['note','markdown'].includes(doc.kind)
        || doc.resource?.capabilities?.edit === false
        || (doc.sharedText && (doc.sharedText.format !== 'text' || !doc.sharedText.adapter || doc.sharedText.isCurrent?.() !== true))
        || workbenchLocalRevision(target.current,doc.id) !== localRevision || sourceValue(doc) !== source)
      return {outcome:'failed',message:'The document changed. Preview again.'};
    if (preview) return {outcome:'preview', revision:localRevision, ...classifyWikiPages(source, {indexMarkdown, pages})};
    const plan = planWikiAppend(source, {indexMarkdown, pages});
    if (plan.outcome === 'failed') return plan;
    const {appended, skipped, stale, bytes} = plan;
    if (plan.outcome === 'unchanged') { summaryDocumentTargets.delete(handle); return {outcome:'unchanged', appended, skipped, stale, bytes}; }
    const result = applyDocumentTransaction(doc, text => text + plan.text,
      {origin:'code-wiki-pages',expectedSource:source,expectedLocalRevision:localRevision});
    if (result.outcome === 'queued' || result.outcome === 'unchanged') summaryDocumentTargets.delete(handle);
    return {outcome:result.outcome, message:result.message, appended, skipped, stale, bytes};
  }

  function bindDeliverableContext(node, selection, leaf, doc, valid) {
    registerAdapter(node, {
      ownsObjectCommands:true, editingCommands:false,
      capture() {
        const base = captureNotesWorkbench();
        if (!valid() || base.leafId !== leaf.id || base.doc !== doc) return null;
        const hitCurrent = () => valid() && node.isConnected && notesWorkbenchCurrent(base);
        const field = doc.kind === 'slides' ? 'slideSelection' : 'workbookSelection';
        const target = {...base, [field]:selection, hitCurrent};
        const allowed = new Set([doc.kind === 'slides' ? 'editor.slide-pdf' : 'editor.workbook-pdf']);
        if (window.sessionModule?.getCurrentSessionId?.()) allowed.add('editor.resource-feedback');
        if (doc.kind === 'workbook' || selection.objectType === 'text') allowed.add('editor.shared-feedback');
        const commands = notesWorkbenchCommands(target).filter(item => allowed.has(item.id) && !item.disabledReason);
        return {hitCurrent, commands};
      },
      isCurrent:({adapterContext}) => adapterContext.hitCurrent(),
      commands:({adapterContext}) => adapterContext.commands.map(({id,label}) => ({id,label})),
      execute:(id, {adapterContext}) => adapterContext.hitCurrent() && adapterContext.commands.find(item => item.id === id)?.run(),
    });
  }

  function notesWorkbenchCommands(target) {
    const { workspace, doc, editor, current } = target;
    const hasDoc = doc && !doc.virtual;
    const missing = hasDoc ? '' : 'Open an Editor document first.';
    const editable = missing || (target.readOnly ? 'This document is read-only.' : '');
    const textView = ['note', 'markdown', 'wiki'].includes(target.view);
    const modeReason = editable || (!textView ? 'This document uses a typed view.' : '');
    const dirty = Boolean(current.noteDrafts?.has(target.docId) || target.buffer?.state?.().dirty);
    const creationReason = editorCreationReason(workspace, current);
    const manualReason = manualWorkspace(workspace,current) ? creationReason : '';
    const assertTarget = (options) => { if (!notesWorkbenchCurrent(target, options)) throw new Error('The captured Editor target changed. Reopen the command.'); };
    const commands = [];
    const add = (id, label, menu, run, disabledReason = '') => commands.push({ id:`editor.${id}`, label, menu, disabledReason,
      run:() => { assertTarget(); return run(); } });
    if (doc?.sharedText && ['commenter','editor'].includes(doc.sharedText.role)) add('shared-feedback', 'Shared feedback…', 'Tools', async () => {
      assertTarget();
      const shared=doc.sharedText, revision=doc.resource?.revision;
      if (dirty || !revision || shared.isCurrent?.() !== true) throw Error('Save or reopen the current shared revision first.');
      let anchor={kind:'whole'};
      const workbookSelection=target.workbookSelection, workbookView=target.workbookView;
      const slideSelection=target.slideSelection, slideView=target.slideView;
      const sharedCurrent=()=>{
        if (!notesWorkbenchCurrent(target) || shared.isCurrent?.()!==true || doc.sharedText!==shared) return false;
        if (target.hitCurrent) return target.hitCurrent();
        if (anchor.kind==='slide') {
          const live=current.noteLeafViews?.get(target.leafId)?.slideView, selected=live?.getSelection?.();
          return live===slideView && selected?.generation===slideSelection.generation && selected?.slideId===slideSelection.slideId && selected?.objectId===slideSelection.objectId;
        }
        if (anchor.kind!=='cell') return true;
        const live=current.noteLeafViews?.get(target.leafId)?.workbookView, selected=live?.getSelection?.();
        return live===workbookView && selected?.generation===workbookSelection.generation && selected?.sheetId===workbookSelection.sheetId && selected?.cellId===workbookSelection.cellId && selected?.rangeId===workbookSelection.rangeId && selected?.startCellId===workbookSelection.startCellId && selected?.endCellId===workbookSelection.endCellId;
      };
      if (shared.format==='workbook' && workbookSelection && workbookView) {
        const workbookID=String(doc.resource?.key?.resourceId || '');
        if(!workbookID || !workbookSelection.sheetId || !(workbookSelection.cellId || workbookSelection.rangeId))throw Error('The selected cell or range is unavailable.');
        anchor={kind:'cell',workbookID,sheetID:workbookSelection.sheetId,range:{startCellID:workbookSelection.startCellId || workbookSelection.cellId,endCellID:workbookSelection.endCellId || workbookSelection.cellId}};
        if(!sharedCurrent())throw Error('The selected cell changed.');
      }
      if (shared.format==='slides' && slideSelection && slideView) {
        const deck=parseSlideDeck(sourceValue(doc)), slide=deck.slides.find(item=>item.id===slideSelection.slideId), object=slide?.objects.find(item=>item.id===slideSelection.objectId);
        if(object?.type==='text') {
          anchor={kind:'slide',deckID:deck.id,slideID:slide.id,objectID:object.id};
          if(!sharedCurrent())throw Error('The selected slide object changed.');
        }
      }
      if (shared.format==='text' && editor?.view) {
        const selection=editor.view.state.selection.main, text=editor.view.state.doc.toString();
        if (selection.from !== selection.to) {
          const encoder=new TextEncoder(), start=encoder.encode(text.slice(0,selection.from)).length, selected=encoder.encode(text.slice(selection.from,selection.to));
          if (selected.length>8192) throw Error('Select at most 8 KiB of text.');
          const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',selected)), b=>b.toString(16).padStart(2,'0')).join('');
          assertTarget(); anchor={kind:'text',start,end:start+selected.length,sha256:digest};
        }
      }
      const {openSharedFeedback}=await import('../editor/sharedFeedback.js');
      assertTarget();
      return openSharedFeedback({publicationID:shared.publicationID,expectedRevision:{...revision},anchor,canComment:true,
        isCurrent:sharedCurrent});
    }, dirty ? 'Save this shared revision before adding feedback.' : '');
    if ((doc?.kind === 'workbook' || doc?.kind === 'slides') && !['workbook','slides'].includes(doc.sharedText?.format)) add('apply-current-theme', 'Apply current theme', 'Tools', () => {
      assertTarget();
      const appearance = captureDeliverableAppearance();
      if (!appearance) throw new Error('The current account appearance is not ready.');
      const source = sourceValue(doc), workbook = doc.kind === 'workbook';
      const result = applyDocumentTransaction(doc, text => {
        const value = workbook ? parseWorkbook(text) : parseSlideDeck(text);
        value.appearance = appearance;
        return workbook ? serializeWorkbook(value) : serializeSlideDeck(value);
      }, {origin:'apply-current-theme', expectedSource:source, expectedLocalRevision:target.localRevision});
      if (result.outcome === 'failed') throw new Error(result.message || 'Appearance could not be applied.');
      current.window?.setStatus(result.outcome === 'unchanged' ? 'Appearance is already current.' : 'Current theme applied; save this file to keep the revision.', false);
      return result;
    }, editable);
    const resource = doc?.resource, resourceRef = resource?.locator?.opaqueRef;
    const feedbackReason = !resourceRef || !resource?.revision || resource.key?.provider !== 'host' ? 'Open a saved Host Files resource first.'
      : dirty ? 'Save this file before targeting its saved revision.' : '';
    if (/\.(?:html|svg)$/i.test(String(doc?.name || ''))) add('design-handoff', 'Design handoff to an actor…', 'File', async () => {
      assertTarget();
      const appearance=captureDeliverableAppearance(); if(!appearance)throw Error('The current appearance is not ready.');
      const chat=String(window.sessionModule?.getCurrentSessionId?.() || ''), format=String(doc.name).toLowerCase().endsWith('.svg')?'svg':'html';
      const capturedSource=sourceValue(doc), capturedHead=String(doc.head || resource?.revision?.value || '');
      const valid=()=>notesWorkbenchCurrent(target,{allowEditing:true}) && workbenchLocalRevision(current,target.docId)===target.localRevision && (current.noteBuffers?.get(target.docId) || null)===target.buffer && String(doc.head || resource?.revision?.value || '')===capturedHead && sourceValue(doc)===capturedSource && String(window.sessionModule?.getCurrentSessionId?.() || '')===chat && doc.resource===resource && resource?.locator?.opaqueRef===resourceRef && !current.noteDrafts?.has(target.docId) && !current.noteBuffers?.get(target.docId)?.state?.().dirty;
      if(!chat || !valid())throw Error('Open the original task and saved source first.');
      const response=await fetch(`/api/orchestration/${encodeURIComponent(chat)}`,{credentials:'same-origin',cache:'no-store'});
      const overview=await response.json();if(!valid() || !response.ok || !Array.isArray(overview.actors) || typeof overview.engineSessionId!=='string')throw Error('Running actors are unavailable.');
      const actors=overview.actors.filter(actor=>actor?.status==='running' && typeof actor.actorID==='string' && typeof actor.sessionID==='string' && actor.hostContext?.chatID===chat && (actor.sessionID===overview.engineSessionId || (actor.sessionBinding?.kind==='peer_child' && actor.sessionBinding.parentSessionId===overview.engineSessionId))).slice(0,100).map(actor=>({actorID:actor.actorID,sessionID:actor.sessionID,rootSessionID:overview.engineSessionId}));
      if(!actors.length)throw Error('No running actor is available.');
      const captureScope=actor=>captureFeedbackScope(chat,valid,fetch,actor);
      const chooseAsset=()=>new Promise(resolve=>{
        const origin=capturePickerOrigin(); current.noteResourcePicker?.destroy();let picker;
        picker=createResourcePicker({client:filesFacadeClient,purpose:'snapshot-file',...pickerScope(),originWindow:origin.window,initialDirectory:current.noteWorkspace?.left?.resourceRoot || null,
          getGeneration:()=>Number(state.filesGeneration || state.contextEpoch || 0),getAccountScope:()=>String(state.accountId || ''),getWorkspaceScope:()=>String(state.workspace || ''),
          isOriginCurrent:()=>pickerOriginCurrent(origin)&&valid(),isCompatible:item=>item.provider==='host'&&item.revision?.kind==='hostFingerprint'?'':'Choose a revision-bound Host asset.',
          onSelect:item=>{if(!valid())throw Error('The source changed.');resolve({name:item.name,resourceRef:item.ref,expectedRevision:{...item.revision}});current.noteResourcePicker=null;return true;},
          onCancel:()=>{if(current.noteResourcePicker===picker)current.noteResourcePicker=null;resolve(null);},rootLabel:'Design asset'});
        current.noteResourcePicker=picker;void picker.open();
      });
      const chooseDestination=()=>new Promise(resolve=>{
        const origin=capturePickerOrigin();current.noteResourcePicker?.destroy();let picker;
        picker=createResourcePicker({client:filesFacadeClient,purpose:'folder',...pickerScope(),originWindow:origin.window,initialDirectory:current.noteWorkspace?.left?.resourceRoot || null,
          getGeneration:()=>Number(state.filesGeneration || state.contextEpoch || 0),getAccountScope:()=>String(state.accountId || ''),getWorkspaceScope:()=>String(state.workspace || ''),
          isOriginCurrent:()=>pickerOriginCurrent(origin)&&valid(),isCompatible:item=>item.provider==='host'&&item.capabilities?.write===true?'':'Choose a writable Host folder.',
          onSelect:async item=>{const response=await filesFacadeClient.stat(item.ref);if(!valid() || !pickerOriginCurrent(origin))throw Error('The source or task changed.');const row=response?.resource || response;if(row?.revision?.kind!=='hostDirectoryRevision')throw Error('Folder revision unavailable.');resolve({name:item.name,resourceRef:item.ref,expectedRevision:{...row.revision}});current.noteResourcePicker=null;return true;},
          onCancel:()=>{if(current.noteResourcePicker===picker)current.noteResourcePicker=null;resolve(null);},rootLabel:'Output folder'});current.noteResourcePicker=picker;void picker.open();
      });
      const readAppearance=async asset=>{
        if(!valid())throw Error('The source or task changed.');
        const response=await fetch(filesFacadeClient.contentUrl(asset.resourceRef,{purpose:'download',expectedRevision:asset.expectedRevision}),{credentials:'same-origin'});
        if(!response.ok || !response.body || !valid())throw Error('Saved appearance is unavailable.');
        const reader=response.body.getReader(),parts=[];let size=0;
        try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>16384)throw Error('Saved appearance exceeds 16 KiB.');parts.push(value);}}
        catch(error) {await reader.cancel().catch(()=>{});throw error;}
        finally {reader.releaseLock();}
        if(!valid())throw Error('The source or task changed.');
        const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
        return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      };
      const {openDesignHandoff} = await import('../editor/designHandoff.js');
      if (!valid()) throw new Error('The source or task changed.');
      openDesignHandoff({source:doc.name,format,appearance,actors,captureScope,isCurrent:valid,chooseAsset,chooseDestination,readAppearance,onUse:(designContext,witness)=>{
        if(!valid())throw Error('The source or task changed.');
        const detail={chat,target:{resourceRef,expectedRevision:resource.revision,anchor:{kind:'whole'},scope:witness,designContext},label:'Design handoff · source revision will be verified',isCurrent:valid,accepted:false};
        document.dispatchEvent(new CustomEvent('openclank:design-feedback-target',{detail}));
        if(!detail.accepted)throw Error('Open the original task feedback panel and finish its existing draft first.');
      }});
    }, feedbackReason || editable);
    const resourceFeedback = async (selection = null) => {
      assertTarget();
      const chat = String(window.sessionModule?.getCurrentSessionId?.() || '');
      if (!chat) throw new Error('Open the original chat first.');
      const workbookSelection = target.workbookSelection, workbookView = target.workbookView;
      const slideSelection = target.slideSelection, slideView = target.slideView;
      const deckId = doc.kind === 'slides' && slideView && slideSelection?.objectId ? parseSlideDeck(sourceValue(doc)).id : null;
      const stillCurrent = () => {
        if (!notesWorkbenchCurrent(target) || String(window.sessionModule?.getCurrentSessionId?.() || '') !== chat
            || doc.resource !== resource || resource.locator?.opaqueRef !== resourceRef
            || current.noteDrafts?.has(target.docId) || current.noteBuffers?.get(target.docId)?.state?.().dirty) return false;
        if (target.hitCurrent) return target.hitCurrent();
        if (doc.kind === 'workbook' && workbookSelection && workbookView) {
          const live = current.noteLeafViews?.get(target.leafId)?.workbookView, selected = live?.getSelection?.();
          return live === workbookView && selected?.generation === workbookSelection.generation
            && selected?.sheetId === workbookSelection.sheetId && selected?.cellId === workbookSelection.cellId
            && selected?.rangeId === workbookSelection.rangeId && selected?.startCellId === workbookSelection.startCellId && selected?.endCellId === workbookSelection.endCellId;
        }
        if (deckId) {
          const live = current.noteLeafViews?.get(target.leafId)?.slideView, selected = live?.getSelection?.();
          return live === slideView && Number.isSafeInteger(slideSelection.generation)
            && selected?.generation === slideSelection.generation && selected?.slideId === slideSelection.slideId
            && selected?.objectId === slideSelection.objectId;
        }
        return true;
      };
      // Capture the task execution before any selection hashing or UI handoff.
      const scope = await captureFeedbackScope(chat, stillCurrent, fetch, selection);
      let anchor = {kind:'whole'}, label = 'Whole file';
      if (doc.kind === 'workbook' && workbookSelection && workbookView) {
        anchor = {kind:'cell', workbookID:resource.key.resourceId, sheetID:workbookSelection.sheetId,
          range:{startCellID:workbookSelection.startCellId || workbookSelection.cellId, endCellID:workbookSelection.endCellId || workbookSelection.cellId}};
        label = workbookSelection.rangeId ? `Workbook range ${workbookSelection.rangeId}: ${anchor.range.startCellID} – ${anchor.range.endCellID} · verify on save` : 'Workbook cell · verify on save';
      } else if (deckId) {
        const deck=parseSlideDeck(sourceValue(doc)), object=deck.slides.find(item=>item.id===slideSelection.slideId)?.objects.find(item=>item.id===slideSelection.objectId);
        if (!object || !window.confirm(`Use ${object.type} object ${slideSelection.objectId} on slide ${slideSelection.slideId} for feedback? Cancel to choose another object.`)) return false;
        anchor = {kind:'slide', deckID:deckId, slideID:slideSelection.slideId, objectID:slideSelection.objectId};
        label = `Slide ${object.type} object ${slideSelection.slideId} / ${slideSelection.objectId} · verify on save`;
      } else if (editor && target.ranges.length === 1 && target.ranges[0].anchor !== target.ranges[0].head) {
        const text = editor.getValue?.(), meta = doc.sourceMetadata || resource.metadata || {};
        if (typeof text === 'string' && String(meta.encoding || '').toLowerCase() === 'utf-8'
            && Number(meta.bomBytes || 0) === 0 && meta.newline === '\n' && !text.includes('\r')) {
          const {feedbackSelection} = await import('../planFeedback.js');
          const selection = await feedbackSelection(text, target.ranges[0]);
          if (selection) { anchor = {kind:'text', ...selection}; label = 'Selected text · verify on save'; }
        } else label = 'Whole file · selection encoding cannot be verified';
      }
      if (!stillCurrent()) throw new Error('The Editor target changed; choose it again.');
      const detail = {chat, target:{resourceRef, expectedRevision:resource.revision, anchor, scope}, label, isCurrent:stillCurrent, accepted:false};
      document.dispatchEvent(new CustomEvent('openclank:resource-feedback-target', {detail}));
      if (!detail.accepted) throw new Error('Open the original chat feedback panel first.');
      return true;
    };
    add('resource-feedback', 'Feedback on file or selection…', 'File', () => resourceFeedback(), feedbackReason);
    add('resource-feedback-actor', 'Feedback to an actor…', 'File', async () => {
      assertTarget(); const chat=String(window.sessionModule?.getCurrentSessionId?.() || '');
      const valid=()=>notesWorkbenchCurrent(target) && String(window.sessionModule?.getCurrentSessionId?.() || '')===chat && doc.resource===resource && resource?.locator?.opaqueRef===resourceRef && !current.noteDrafts?.has(target.docId) && !current.noteBuffers?.get(target.docId)?.state?.().dirty;
      if(!chat || !valid())throw Error('Open the original chat and saved source first.');
      const {chooseFeedbackActor}=await import('../editor/feedbackScope.js');const selection=await chooseFeedbackActor(chat,valid);
      if(selection && valid())return resourceFeedback(selection);
      return false;
    }, feedbackReason);
    if (doc && /\.tex$/i.test(String(doc.name || ''))) {
      const latexAttempts = current.noteLatexAttempts ||= new Map();
      const attempt = latexAttempts.get(target.docId) || {}; latexAttempts.set(target.docId,attempt);
      const originalScope = () => notesWorkbenchCurrent(target) && doc.resource === resource
        && bufferScope(current)?.accountId === attempt.accountId && resource?.key?.resourceId === attempt.resourceId;
      const show = value => { if (currentScope(current) === target.scope) current.window?.setStatus(value); };
      add('latex-compile', attempt.jobID ? 'Check LaTeX job status' : 'Compile LaTeX (self-contained)…', 'File', async () => {
        assertTarget();
        if (attempt.busy) throw new Error('LaTeX job is already being checked.');
        if (attempt.unknown && !attempt.jobID) throw new Error('LaTeX preparation outcome is unknown. Check Jobs before starting another.');
        attempt.busy = true;
        try {
          if (attempt.jobID) {
            if (!originalScope()) throw new Error('Original LaTeX job scope is unavailable.');
            let result = await filesFacadeClient.mediaAction('status',attempt.jobID);
            if (result?.state === 'collecting' && originalScope()) result = await filesFacadeClient.mediaAction('collect',attempt.jobID);
            if (originalScope()) show(`LaTeX job: ${result?.state || 'unknown'}. Cancellation covers the original compiler child; descendants are unverified.`);
            return result;
          }
          const source = sourceValue(doc), ref = resource?.locator?.opaqueRef, revision = resource?.revision && {...resource.revision};
          const resourceId = resource?.key?.resourceId, accountId = bufferScope(current)?.accountId;
          const sessionID = String(window.sessionModule?.getCurrentSessionId?.() || '');
          const valid = () => notesWorkbenchCurrent(target) && doc.resource === resource && resource?.key?.resourceId === resourceId
            && bufferScope(current)?.accountId === accountId && resource?.locator?.opaqueRef === ref
            && resource?.revision?.kind === revision?.kind && resource?.revision?.value === revision?.value
            && sourceValue(doc) === source && !current.noteDrafts?.has(target.docId) && !current.noteBuffers?.get(target.docId)?.state?.().dirty
            && String(window.sessionModule?.getCurrentSessionId?.() || '') === sessionID;
          if (!ref || !revision || !resourceId || !accountId || !sessionID || !valid()) throw new Error('Save this file and open its original chat before compiling.');
          const ready = await filesFacadeClient.latexReadiness();
          if (!valid()) throw new Error('LaTeX source or account changed.');
          if (!ready?.available) throw new Error('pdflatex is unavailable on this machine.');
          const revealed = await filesFacadeClient.reveal(ref), actual = revealed?.resource, parent = revealed?.parent;
          if (!valid() || actual?.id !== resourceId || actual?.revision?.kind !== revision.kind || actual?.revision?.value !== revision.value
              || !parent?.ref || !parent.capabilities?.includes('write') || !parent.capabilities?.includes('children'))
            throw new Error('The source folder is unavailable for PDF output.');
          const name = `${String(doc.name).replace(/\.tex$/i,'').replace(/[\\/\u0000-\u001f\u007f]/g,'_') || 'document'}.pdf`;
          attempt.accountId=accountId;attempt.resourceId=resourceId;attempt.unknown=true;
          const prepared = await filesFacadeClient.prepareLatex({sessionID,source:{ref,revision},dependencies:[],destinationRef:parent.ref,destinationName:name});
          if (!prepared?.jobID) throw new Error('LaTeX job preparation is unknown; check Jobs.');
          attempt.jobID=prepared.jobID;attempt.unknown=false;
          if (!valid()) throw new Error('LaTeX source changed; the prepared job was not submitted.');
          const result = await filesFacadeClient.runMedia({jobID:prepared.jobID,revision:prepared.revision,parameters:{}});
          if (originalScope()) show(`LaTeX job: ${result?.state || 'unknown'}. Cancellation covers the original compiler child; descendants are unverified.`);
          return result;
        } finally { attempt.busy=false; }
      }, feedbackReason || (dirty ? 'Save this file before compiling.' : ''));
      if (attempt.jobID) add('latex-cancel','Cancel LaTeX job','File',async () => {
        if (!originalScope()) throw new Error('Original LaTeX job scope is unavailable.');
        const result=await filesFacadeClient.mediaAction('cancel',attempt.jobID);
        if (originalScope()) show(`LaTeX job: ${result?.state || 'unknown'}. Only the original compiler child is covered; descendants are unverified.`);
        return result;
      });
    }
    if (doc?.kind === 'workbook') add('workbook-pdf', 'Export PDF to Files…', 'File', async () => {
      assertTarget();
      const source = sourceValue(doc), ref = resource?.locator?.opaqueRef, revision = resource?.revision && {...resource.revision};
      const resourceId = resource?.key?.resourceId, accountId = bufferScope(current)?.accountId;
      const pdfStateMap = current.noteWorkbookPdfAttempts ||= new Map();
      const pdfState = pdfStateMap.get(target.docId) || {}; pdfStateMap.set(target.docId,pdfState);
      const valid = () => notesWorkbenchCurrent(target) && doc.resource === resource && resource?.key?.resourceId === resourceId
        && bufferScope(current)?.accountId === accountId && resource?.locator?.opaqueRef === ref
        && resource?.revision?.kind === revision?.kind && resource?.revision?.value === revision?.value && sourceValue(doc) === source
        && !current.noteDrafts?.has(target.docId) && !current.noteBuffers?.get(target.docId)?.state?.().dirty;
      if (!ref || !revision || !resourceId || !accountId || !valid()) throw new Error('Save the current workbook before exporting.');
      const [files, {runWorkbookPdfFiles}] = await Promise.all([
        import('../files.js'), import('../editor/workbookPdfFiles.js'),
      ]);
      if (!valid()) throw new Error('The workbook source changed; start again.');
      const verifySource = async () => {
        if (!valid()) return false;
        try {
          const response = await filesFacadeClient.stat(ref), actual = response?.resource || response;
          if (!valid() || actual?.id !== resourceId || actual?.revision?.kind !== revision.kind || actual?.revision?.value !== revision.value) return false;
          const opened = await filesFacadeClient.openResource(ref,{expectedRevision:revision}), captured = opened?.payload?.resource;
          return valid() && opened?.resource?.id === resourceId && captured?.key?.resourceId === resourceId
            && captured?.revision?.kind === revision.kind && captured?.revision?.value === revision.value && opened?.payload?.text === source;
        } catch (_) { return false; }
      };
      const result = await runWorkbookPdfFiles({state:pdfState,source,sourceRef:ref,sourceRevision:revision,name:doc.name,isCurrent:valid,verifySource,
        loadRenderer:() => import('../document.js').then(module => module.loadDocumentPdfRenderer()),
        importFile:files.importBrowserReportFile,reconcile:files.reconcileBrowserReportImport});
      const messages = {saved:'PDF saved in Files.',pending:'Files import is pending or unknown. Use Export PDF again to check its original receipt.',
        unknown:'The Files outcome is unknown and no receipt ID is available. Check History before starting another import.',
        rejected:'Files rejected the PDF import.',cancelled:'PDF import cancelled.',unavailable:`PDF unavailable: ${result.reason || 'renderer unavailable'}.`};
      if (currentScope(current) === target.scope) current.window?.setStatus(messages[result.state] || 'PDF export unavailable.',result.state !== 'saved');
      return result;
    }, feedbackReason || (dirty ? 'Save this workbook before exporting.' : ''));
    if (doc?.kind === 'slides') add('slide-pdf', 'Export PDF to Files…', 'File', async () => {
      assertTarget();
      const source = sourceValue(doc), ref = resource?.locator?.opaqueRef, revision = resource?.revision;
      const pdfStateMap = current.noteSlidePdfAttempts ||= new Map();
      const pdfState = pdfStateMap.get(target.docId) || {}; pdfStateMap.set(target.docId, pdfState);
      const valid = () => notesWorkbenchCurrent(target) && doc.resource === resource
        && resource?.locator?.opaqueRef === ref && resource?.revision?.kind === revision?.kind
        && resource?.revision?.value === revision?.value && sourceValue(doc) === source
        && !current.noteDrafts?.has(target.docId) && !current.noteBuffers?.get(target.docId)?.state?.().dirty;
      if (!ref || !revision || !valid()) throw new Error('Save the current slide deck before exporting.');
      const [files, {runSlidePdfFiles}, {acquireSlideAssets}] = await Promise.all([
        import('../files.js'), import('../editor/slidePdfFiles.js'), import('../editor/slideAssets.js'),
      ]);
      if (!valid()) throw new Error('The slide source changed; start again.');
      const accountId = bufferScope(current)?.accountId;
      if (!accountId) throw new Error('The original account is unavailable.');
      const result = await runSlidePdfFiles({state:pdfState,source,sourceRef:ref,sourceRevision:revision,name:doc.name,isCurrent:valid,
        acquireAssets:() => acquireSlideAssets({source,sourceRef:ref,sourceRevision:revision,filesClient:filesFacadeClient,accountId,
          isCurrent:() => valid() && bufferScope(current)?.accountId === accountId}),
        verifyAssets:async () => {
          if (!valid() || bufferScope(current)?.accountId !== accountId) return false;
          try {
            const objects = parseSlideDeck(source).slides.flatMap(slide => slide.objects.filter(object => object.type === 'image' || object.type === 'chart'));
            for (const object of objects) {
              const stat = await filesFacadeClient.stat(object.resourceRef);
              if (!valid() || bufferScope(current)?.accountId !== accountId || stat?.revision?.kind !== object.revision?.kind || stat?.revision?.value !== object.revision?.value) return false;
            }
            const stat = await filesFacadeClient.stat(ref);
            return valid() && bufferScope(current)?.accountId === accountId && stat?.revision?.kind === revision.kind && stat?.revision?.value === revision.value;
          } catch (_) { return false; }
        },
        loadRenderer:() => import('../document.js').then(module => module.loadDocumentPdfRenderer()),
        importFile:files.importBrowserReportFile, reconcile:files.reconcileBrowserReportImport});
      const messages = {saved:'PDF saved in Files.',pending:'Files import is pending or unknown. Use Export PDF again to check its original receipt.',
        unknown:'The Files outcome is unknown and no receipt ID is available. Check History before starting another import.',
        rejected:'Files rejected the PDF import.',cancelled:'PDF import cancelled.',unavailable:`PDF unavailable: ${result.reason || 'renderer unavailable'}.`};
      if (currentScope(current) === target.scope) current.window?.setStatus(messages[result.state] || 'PDF export unavailable.', result.state !== 'saved');
      return result;
    }, feedbackReason || (dirty ? 'Save this slide deck before exporting.' : ''));
    const image = target.image, imageSession = image?.session, imageRuntime = target.imageRuntime;
    const imageReason = imageSession && imageRuntime?.isSceneReady() ? '' : 'This image is still opening or needs recovery.';
    const imageAction = name => { if (!imageRuntime?.command(name)) throw new Error('This image action is unavailable.'); };
    add('new', `${editorNewPageLabel(workspace, target.folder)}…`, 'File',
      () => createNew(null, { isContextCurrent:() => notesWorkbenchCurrent(target, { allowFolderRefresh:target.folder?.provider === 'host' }) }),
      creationReason);
    add('open-file', 'Open file…', 'File', () => openFileFromPicker({ isContextCurrent:() => notesWorkbenchCurrent(target) }));
    add('reopen-closed', 'Reopen closed tab', 'File', reopenClosed,
      workspace.closed.length || Object.keys(workspace.closedImageRecovery || {}).length ? '' : 'There are no closed tabs.');
    if (presentationId === 'notes') {
      add('new-files-tab', 'New Files Tab', 'File', () => openFilesTab({ groupId:target.groupId, newTab:true }));
      add('new-image', 'New image…', 'File', createBlankImageFromEditor, manualReason);
      for (const command of deliverableCreationCommands(current,workspace,()=>notesWorkbenchCurrent(target,{allowEditing:true}))) {
        add(`new-${command.kind}`,command.label,'File',command.run,command.reason);
      }
      add('open-image-draft', 'Open image draft…', 'File', () => openImageDraftCopy(() => notesWorkbenchCurrent(target)));
      add('import-image-project', 'Import image project…', 'File', () => importImageProject(() => notesWorkbenchCurrent(target)), manualReason);
    }
    add('new-folder', target.folder?.provider === 'host' ? 'New folder…' : 'New collection…', 'File', () => createFolder({ isContextCurrent:() => notesWorkbenchCurrent(target) }), creationReason);
    add('template-folder', 'Choose template folder…', 'Tools', () => configureTemplateFolder({ isContextCurrent:() => notesWorkbenchCurrent(target) }));
    add('new-template', 'New from template…', 'File', () => createFromTemplate({ isContextCurrent:() => notesWorkbenchCurrent(target) }), manualReason);
    if (typeof createWikiArticle === 'function') add('new-wiki', 'New Wiki article…', 'File', createWikiArticle, manualReason);
    if (typeof importWikiMemes === 'function') add('import-memes', 'Import native .memes…', 'File', importWikiMemes, manualReason);
    if (typeof exportWikiMemes === 'function') add('export-memes', 'Export native .memes…', 'File', exportWikiMemes);
    add('open-folder', 'Open folder…', 'File', () => openFolderFromPicker({ isContextCurrent:() => notesWorkbenchCurrent(target) }));
    const binding = explorerBinding(workspace);
    add('close-folder', explorerCloseLabel(binding), 'File', () => closeExplorerWorkspace(workspace), binding ? '' : 'No folder workspace is open.');
    if (canSaveTextAs(doc)) add('save-as', 'Save as…', 'File', () => saveTextAs(doc));
    add('save', 'Save file', 'File', async () => { if (imageSession) { await saveImageWithStatus(current,image,target.imageViewId); } else if (!await saveDraft(target.docId)) throw new Error('The file could not be saved. Review its save status.'); },
      imageRuntime?.isPhotoCraft ? imageReason : image ? (imageReason || (!imageSession.capabilities(target.imageViewId).save ? 'This image has no available original; use Save as copy.' : !imageSession.isDirty() && !imageSession.getPersistenceController()?.needsHostSaveDestination && !imageSession.getPersistenceController()?.canSaveRecoveredCopy ? 'The image has no unsaved changes.' : '')) : editable || (!dirty ? 'The file has no unsaved changes.' : ''));
    if (imageRuntime?.isPhotoCraft) {
      add('save-as', 'Save project as…', 'File', () => imageRuntime.exportProject(), imageReason);
    } else if (image) {
      add('image-region-feedback','Feedback on image region…','File',async () => {
        assertTarget(); const chat=String(window.sessionModule?.getCurrentSessionId?.() || ''), region=imageRuntime?.captureFeedbackRegion?.();
        const valid=()=>notesWorkbenchCurrent(target) && String(window.sessionModule?.getCurrentSessionId?.() || '')===chat && imageRuntime?.captureFeedbackRegion?.()?.witness===region?.witness;
        return sendImageRegionFeedback(region,chat,valid);
      },imageReason);
      if (image.applyAttachment) add('apply-attachment','Apply to chat attachment','File',() => image.applyAttachment(),imageReason);
      const attachmentResult=imageRuntime?.attachmentApplyStatus?.();
      if (attachmentResult?.state==='committed') add('attach-derived-image','Attach this result to chat…','File',() => attachDerivedImage(attachmentResult),imageReason);
      const retained=imageRuntime?.retainedResultStatus?.(), result=retained?.records?.find(item=>item.status!=='resolved');
      if (result) {
        const readable=['received','memory_only'].includes(result.status), warning=result.status==='memory_only' ? ' This result is only in memory and will be lost on reload.' : '';
        add('apply-retained-result',result.mask ? 'Recover selection mask as layer' : result.inpaint ? 'Recover generated image as layer' : 'Apply retained result as layer','File',async () => { const message=result.mask ? 'Recover the original selection mask as a separate layer? The current selection will not change.' : result.inpaint ? 'Recover the original generated image as a new layer? Existing masks stay unchanged, and feather adjustments are unavailable for this recovered result.' : result.originChanged ? 'The source has changed since this result was generated. Apply it as a new layer to the current image?' : null; if (message && !await styledConfirm(message,{title:'Apply retained result',confirmText:'Apply',cancelText:'Cancel'})) return; assertTarget(); return imageRuntime.applyRetainedResult(result.id); },imageReason || (!readable ? 'The result is unavailable or its outcome is unknown.' : ''));
        add('keep-retained-result','Keep result in draft','File',async () => { const status=await imageRuntime.keepRetainedResult(); if (!status.durable) throw new Error('The retained result is not saved in a draft.'); current.window?.setStatus(result.status==='memory_only' ? 'Only the descriptor was saved; image bytes will be lost on reload.' : 'Retained result saved in the draft.'); },imageReason);
        add('export-retained-result','Download retained result','File',() => imageRuntime.exportRetainedResult(result.id),imageReason || (!readable ? 'The result bytes are unavailable.' : ''));
        add('discard-retained-result','Discard retained result…','File',async () => { if (!await styledConfirm(`Discard this retained result?${warning}`,{title:'Discard retained result',confirmText:'Discard',cancelText:'Cancel'})) return; assertTarget(); imageRuntime.discardRetainedResult(result.id); },imageReason || (!readable ? 'This outcome requires reconciliation.' : ''));
      }
      if (imageRuntime?.projectOperationStatus?.()) add('check-original-save','Check original save','File',async () => {
        assertTarget();
        let result; try { result=await imageRuntime.observeProjectOperation(); } catch (_) { result={state:'unknown'}; }
        assertTarget();
        current.window?.setStatus(describeOriginalImageSave(result));
      },imageReason);
      add('project-metadata','Project metadata…','File',() => imageAction('project-metadata'),imageReason);
      if (imageSession.getPersistenceController()?.hostOriginal || image.hostOriginal) add('reveal-image-source','Reveal saved original in Files','Go',async () => {
        const files=await import('../files.js'); assertTarget();
        const {resourceRef,revision}=imageSession.getPersistenceController()?.hostOriginal || image.hostOriginal;
        if (!await files.revealResource(resourceRef,{expectedRevision:revision,isCurrent:()=>notesWorkbenchCurrent(target)})) {
          throw new Error('The original saved image is unavailable or changed.');
        }
      });
      add('save-as',imageSession.captureTarget().sourceKey ? 'Save PNG to folder…' : 'Save image as…','File',()=>saveImageWithStatus(current,image,target.imageViewId,true),imageReason);
      add('save-copy','Save layered copy to Files → Gallery…','File',async () => { const result=await imageSession.saveCopy(target.imageViewId); if (result?.status === 'unavailable') throw new Error(result.reason || 'Image Save Copy unavailable.'); return result; },imageReason || (!imageSession.capabilities(target.imageViewId).saveCopy ? 'Image Save Copy is unavailable.' : ''));
      add('retry-copy','Retry saving copy','File',() => imageSession.retrySaveCopy(),imageReason || (!imageSession.capabilities(target.imageViewId).retrySaveCopy ? 'No image copy is awaiting reconciliation.' : ''));
      add('download-image','Download PNG','File',() => imageRuntime.downloadPNG(),imageReason);
      add('share-image','Share standalone PNG…','File',async () => {
        assertTarget();
        const valid=()=>notesWorkbenchCurrent(target,{allowEditing:true,allowSaved:true,allowFolderRefresh:true});
        const draft=image.standaloneShare ||= {name:'image.png',review:null,runtime:null,attempt:null,saved:null,busy:false,preparing:false};
        if (draft.preparing) return;
        const revisionCurrent=()=>valid() && draft.runtime===imageRuntime && !!draft.review
          && imageRuntime.isAttachmentSnapshotCurrent(draft.review.snapshot);
        draft.preparing=true;
        try {
          const {identifyImageShareSnapshot,openStandaloneImageShare}=await import('../editor/standaloneImageShare.js');
          if (!valid()) throw new Error('The original image is unavailable.');
          if (!draft.attempt && !revisionCurrent()) {
            const snapshot=await imageRuntime.captureAttachmentImage();
            const review=await identifyImageShareSnapshot(snapshot);
            if (!valid() || !imageRuntime.isAttachmentSnapshotCurrent(snapshot)) throw new Error('The image changed. Review a fresh PNG.');
            Object.assign(draft,{review,runtime:imageRuntime,saved:null});
          }
          const chooseParent=async isCurrent=>(await chooseWritableHostFolder(current,isCurrent))?.ref || null;
          const capturedReview=draft.review;
          openStandaloneImageShare({draft,client:filesFacadeClient,current:valid,chooseParent,
            revisionCurrent:()=>draft.review===capturedReview && revisionCurrent(),
            status:(message,bad=false)=>current.window?.setStatus(message,bad)});
        } finally {
          draft.preparing=false;
        }
      },imageReason || (!imageRuntime?.capabilities()?.exportProject ? 'No editable image is open.' : ''));
      add('export-image-project','Export layered project…','File',() => imageRuntime.exportProject(),imageReason || (!imageSession.capabilities(target.imageViewId).exportProject ? 'No editable image is open.' : ''));
    }
    const images = [...new Set([...documentContexts()].flatMap(owner => [...(owner.noteImages?.values() || [])].filter(entry => entry.scope === target.scope).map(entry => entry.session)))];
    const textSaveIds = [...new Set([...(current.noteDrafts?.keys() || []), ...[...(current.noteBuffers || [])].filter(([,buffer]) => buffer.state().dirty).map(([id]) => id)])];
    add('save-all','Save all','File',async () => {
      const [imageResults, textResults] = await Promise.all([saveDistinctImageSessions(images), Promise.allSettled(textSaveIds.map(id => saveDraft(id)))]);
      const results = [...imageResults,...textResults];
      if (results.some(item => item.status === 'rejected' || item.value === false || item.value?.status === 'unavailable')) throw new Error('Some documents could not be saved; review their status.');
      persistImageWorkspace(current,target.scope); return results;
    }, images.some(session => session.isDirty()) || textSaveIds.length ? '' : 'There are no unsaved documents.');
    if (closeWikiTab) add('close-tab', 'Close editor tab', 'File', closeWikiTab);
    else add('close-tab', 'Close editor tab', 'File', async () => {
      await requestCloseLeaves([findWorkspaceLeaf(workspace, target.leafId)]);
    }, !target.leafId ? 'There is no active editor tab.' : target.pinned ? 'Unpin this tab before closing it.' : '');
    add('find', 'Find and replace…', 'Edit', () => showFindReplace(editor, { isContextCurrent:() => notesWorkbenchCurrent(target, { allowEditing:true }) }),
      editable || (!editor ? 'Switch to an editable text view first.' : ''));
    add('svg-visual-properties', 'SVG visual Properties', 'View', async () => {
      const {mountVisualSourcePanel} = await import('../editor/visualSourcePanel.js');
      assertTarget();
      const cache = current.noteLeafViews?.get(target.leafId);
      if (!cache?.editorWrap || !target.editor) throw new Error('Open the SVG source in the Editor first.');
      if (cache.visualSourcePanel) { cache.visualSourcePanel.dispose(); cache.visualSourcePanel = null; cache.visualSourceRoot?.remove(); cache.visualSourceRoot = null; return; }
      const root = document.createElement('section'); root.setAttribute('aria-label', 'SVG visual Properties'); cache.editorWrap.append(root); cache.visualSourceRoot = root;
      const originResource = doc.resource, originHead = doc.head, originGeneration = Number(state.filesGeneration || state.contextEpoch || 0);
      const capture = () => ({ source:sourceValue(doc), localRevision:workbenchLocalRevision(current,doc.id), resource:doc.resource, head:doc.head });
      const valid = snap => context() === current && currentScope(current) === target.scope && current.noteLeafViews?.get(target.leafId) === cache && cache.doc === doc && cache.editor === target.editor && cache.editorWrap?.isConnected && doc.resource === originResource && snap.resource === originResource && doc.head === originHead && snap.head === originHead && Number(state.filesGeneration || state.contextEpoch || 0) === originGeneration && workbenchLocalRevision(current,doc.id) === snap.localRevision && sourceValue(doc) === snap.source && !doc.readOnly;
      cache.visualSourcePanel = mountVisualSourcePanel(root, {capture, current:valid, transact:(snap,next) => valid(snap) ? applyDocumentTransaction(doc, () => next, {origin:'svg-properties',expectedSource:snap.source,expectedLocalRevision:snap.localRevision}) : {outcome:'failed',message:'Source or account changed.'}});
    }, editable || (!editor || doc?.sourceKind !== 'host' || !/\.svg$/i.test(doc?.name || '') ? 'Open an editable Host SVG source first.' : ''));
    add('html-source-properties', 'HTML source Properties', 'View', async () => {
      const {mountHtmlVisualPanel} = await import('../editor/htmlVisualPanel.js');
      assertTarget();const cache=current.noteLeafViews?.get(target.leafId);
      if(!cache?.editorWrap || !target.editor || !resourceRef || !resource?.revision)throw Error('Open a revision-bound Host HTML source in Editor first.');
      if(cache.htmlVisualPanel){cache.htmlVisualPanel.dispose();cache.htmlVisualPanel=null;cache.htmlVisualRoot?.remove();cache.htmlVisualRoot=null;return;}
      const root=document.createElement('section');root.setAttribute('aria-label','HTML source Properties');cache.editorWrap.append(root);cache.htmlVisualRoot=root;
      const originResource=doc.resource, originHead=doc.head, originGeneration=Number(state.filesGeneration || state.contextEpoch || 0), originRef=originResource?.locator?.opaqueRef;
      const capture=()=>({source:sourceValue(doc),localRevision:workbenchLocalRevision(current,doc.id),buffer:current.noteBuffers?.get(doc.id) || null,resource:doc.resource,resourceID:String(resource?.key?.resourceId || ''),head:doc.head});
      const valid=snap=>context()===current && currentScope(current)===target.scope && current.noteLeafViews?.get(target.leafId)===cache && activeLeaf(current.noteWorkspace)?.id===target.leafId && cache.doc===doc && cache.editor===target.editor && cache.editorWrap?.isConnected && doc.resource===originResource && snap.resource===originResource && originResource?.locator?.opaqueRef===originRef && doc.head===originHead && snap.head===originHead && Number(state.filesGeneration || state.contextEpoch || 0)===originGeneration && workbenchLocalRevision(current,doc.id)===snap.localRevision && (current.noteBuffers?.get(doc.id) || null)===snap.buffer && sourceValue(doc)===snap.source && !doc.readOnly;
      const saved=async (snap,model)=>{
        if (!valid(snap) || snap.buffer?.state?.().dirty || !snap.resourceID || !resource?.revision || resource.revision.kind!=='hostFingerprint') throw Error('Save this exact source before selecting feedback.');
        const expected=`sha256:${model.sourceSHA256}:${new TextEncoder().encode(snap.source).length}`;
        if(resource.revision.value!==expected)throw Error('The saved source revision changed.');
      };
      cache.htmlVisualPanel=mountHtmlVisualPanel(root,{capture,current:valid,transact:(snap,next)=>valid(snap)?applyDocumentTransaction(doc,()=>next,{origin:'html-source-properties',expectedSource:snap.source,expectedLocalRevision:snap.localRevision}):{outcome:'failed',message:'Source or account changed.'},
        onReveal:async(snap,item,model)=>{await saved(snap,model);if(!valid(snap))throw Error('The saved source changed.');target.editor.setSelection({ranges:[{anchor:item.from,head:item.to}],mainIndex:0});},
        onFeedback:async(snap,anchor,model)=>{await saved(snap,model);const chat=String(window.sessionModule?.getCurrentSessionId?.() || '');const stillCurrent=()=>valid(snap) && !snap.buffer?.state?.().dirty && String(window.sessionModule?.getCurrentSessionId?.() || '')===chat;
          if(!chat || !stillCurrent())throw Error('Open the original chat and saved source first.');const scope=await captureFeedbackScope(chat,stillCurrent,fetch);await saved(snap,model);if(!stillCurrent())throw Error('The source or task changed.');
          const detail={chat,target:{resourceRef,expectedRevision:resource.revision,anchor,scope},label:'Static HTML source element · saved revision',isCurrent:stillCurrent,accepted:false};document.dispatchEvent(new CustomEvent('openclank:resource-feedback-target',{detail}));if(!detail.accepted)throw Error('Open the original chat feedback panel first.');}
      });
    }, editable || (!editor || doc?.sourceKind!=='host' || !resourceRef || !resource?.revision || !/\.html$/i.test(doc?.name || '') ? 'Open an editable revision-bound Host HTML source first.' : ''));
    add('sidebar', 'Toggle Editor sidebar', 'View', () => toggleSidebar('left'));
    add('linked-sidebar', 'Toggle linked sidebar', 'View', () => toggleSidebar('right'));
    for (const [mode, label] of [['source', 'Source mode'], ['live', doc?.kind === 'note' ? 'Editing mode' : 'Live Preview mode'], ['reading', 'Reading mode']]) {
      const reason = mode === 'reading' ? missing || (!textView ? 'This document uses a typed view.' : '')
        : modeReason || (mode === 'source' && doc?.kind === 'note' ? 'Notes use Editing mode.' : '')
        || (mode === 'live' && isHostDocument(doc) && doc?.kind !== 'markdown' ? 'This file uses source mode.' : '');
      add(`mode-${mode}`, label, 'View', () => { setWorkspaceLeafMode(workspace, target.leafId, mode); persist(true); render(); }, reason);
    }
    const documentNavigation = current.noteDocumentNavigation;
    add('document-back', 'Previous document', 'Go', () => documentNavigation.back(), documentNavigation?.canGoBack() ? '' : 'No previous document.');
    add('document-forward', 'Next document', 'Go', () => documentNavigation.forward(), documentNavigation?.canGoForward() ? '' : 'No next document.');
    add('quick-open', 'Quick open…', 'Go', () => showChooser({ choose:(chosen) => { assertTarget(); open(chosen.id); } }));
    add('search', 'Search documents…', 'Go', showSearch);
    const graphResource=graphResourceForDocument(doc);
    add('code-graph',CODE_GRAPH_LABEL,'Go',()=>openEditorCodeGraph(graphResource,{
      generation:target.generation,dirty,current:g=>notesWorkbenchCurrent(target,{generation:g,allowFolderRefresh:true}),
    }),graphDisabledReason(graphResource?[graphResource]:[]));
    add('reveal-files','Reveal in Files','Go',()=>showResourceInFiles(graphResource.resource_ref),graphResource?'':'Only saved Host resources can be revealed in Files.');
    if (!image) add('reload-document', 'Reload saved document', 'File', () => reloadDocument(target.docId), missing);
    if (isOpenHostText(doc)) {
      add('check-file-revision','Refresh from disk','File',()=>current.noteHostFileWatch?.manual(doc.id));
      add('standalone-text-share','Share standalone text…','File',
        ()=>standaloneTextShare(target,()=>notesWorkbenchCurrent(target,{allowEditing:true})),
        doc.hostParentResourceRef || target.folder?.provider === 'host' && target.folder.capabilities?.write === true ? '' : 'Choose a writable Host folder for the private copy.');
    }
    add('undo-document', image ? 'Undo image edit' : 'Undo document edit', 'Edit', () => image ? imageAction('undo') : undoDocument(target.docId), image ? imageReason || (!imageRuntime?.isPhotoCraft && !imageSession.capabilities(target.imageViewId).canUndo ? 'There is no image edit to undo.' : '') : editable || (!target.buffer?.state().canUndo ? 'There is no document edit to undo.' : ''));
    add('redo-document', image ? 'Redo image edit' : 'Redo document edit', 'Edit', () => image ? imageAction('redo') : undoDocument(target.docId, true), image ? imageReason || (!imageRuntime?.isPhotoCraft && !imageSession.capabilities(target.imageViewId).canRedo ? 'There is no image edit to redo.' : '') : editable || (!target.buffer?.state().canRedo ? 'There is no document edit to redo.' : ''));
    add('reload-folder', 'Reload Explorer folder', 'Go', () => current.noteFilesExplorer?.refresh(),
      current.noteFilesExplorer ? '' : 'Open Explorer first.');
    if (!imageRuntime?.isPhotoCraft) add('history', image ? 'Image history…' : 'Document revision history…', image ? 'Edit' : 'Go', () => image ? imageAction('history') : isHostDocument(doc) ? openEditorResourceHistory(doc) : showHistory(doc), image ? imageReason : missing);
    if (image && !imageRuntime?.isPhotoCraft) for (const [id,label,menu] of [
      ['zoom-in','Zoom in','View'],['zoom-out','Zoom out','View'],['zoom-fit','Fit image','View'],['zoom-actual','Actual size','View'],
      ['image-resize','Resize canvas…','Image'],['image-rotate-90','Rotate 90°','Image'],['image-rotate-180','Rotate 180°','Image'],['image-flip-h','Flip horizontal','Image'],['image-flip-v','Flip vertical','Image'],
      ['layer-add','Add layer','Layer'],['layer-merge-down','Merge down','Layer'],['layer-merge-all','Merge all','Layer'],
      ['selection-invert','Invert selection','Selection'],['selection-delete','Delete selected pixels','Selection'],['selection-copy','Copy selection to layer','Selection'],['selection-mask','Selection to mask','Selection'],
      ['filter-blur-gaussian','Gaussian blur…','Filter'],['filter-blur-zoom','Zoom blur…','Filter'],
    ]) add(`image-${id}`,label,menu,() => imageAction(id),imageReason);
    wikiCommands?.(target, add);
    if (editorConsumer) add('customize-explorer','Customize Explorer…','View',customizeExplorer);
    add('switch-document-presentation',presentationId === 'wiki' ? 'Open in Editor' : 'Open in Wiki','View',() => target.docId && openOtherView?.(target.docId, presentationId === 'wiki' ? 'notes' : 'wiki'));
    add('settings', 'Editor settings…', 'Tools', showSettings);
    for (const [direction, orientation] of [['right', 'horizontal'], ['below', 'vertical']]) {
      add('split-' + direction, 'Split editor ' + direction, 'Window',
        () => splitActive(orientation, target.groupId, target.leafId), target.groupId ? '' : 'Open an editor tab group first.');
    }
    return commands;
  }

  function ensureWorkbenchProvider(current = context()) {
    const workbench = window.__openClankWorkbench;
    const host = current?.window?.workbenchHost || current?.window?.root;
    if (!host) return;
    const menuTargetCurrent = target => !current.window.body.hidden && notesWorkbenchCurrent(target);
    installEditorFilesStyles();
    if(!current.noteGraphPolicyAbort){
      current.noteGraphPolicyAbort=new AbortController();
      document.addEventListener('openclank:file-policy-changed',()=>{current.noteGraphPolicyEpoch=(current.noteGraphPolicyEpoch||0)+1;},{signal:current.noteGraphPolicyAbort.signal});
    }
    if (workbench?.registerSurface && !(current.noteWorkbenchHost === host && current.noteWorkbenchDispose)) {
      current.noteWorkbenchDispose?.();
      current.noteWorkbenchHost = host;
      current.noteWorkbenchDispose = workbench.registerSurface(host, {
        kind:'editor', capture:captureNotesWorkbench, isCurrent:menuTargetCurrent, commands:notesWorkbenchCommands,
        editingTarget:(target) => target.editor?.view.contentDOM || null,
        restore:(target) => { if (menuTargetCurrent(target)) target.editor?.focus(); },
      });
    }
    if (current.noteWorkbenchMenu || current.noteWorkbenchMountToken) return;
    const token = current.noteWorkbenchMountToken = {};
    void import('../workbenchMenu.js').then(({ mountWorkbenchMenu }) => {
      if (current !== context() || current.noteWorkbenchMountToken !== token || !host.isConnected || !current.window.visible) {
        if (current.noteWorkbenchMountToken === token) current.noteWorkbenchMountToken = null;
        return;
      }
      // The outer .copal-modal-content sits directly beneath the title, while
      // Notes replaces only window.body. Never mount inside a rebuilt leaf.
      current.noteWorkbenchMenu = mountWorkbenchMenu({ host, container:current.window.content, before:current.window.menuBefore || current.window.body,
        id:current.window.id, kind:'editor', label:presentationId === 'wiki' ? 'Wiki' : 'Editor' });
      current.noteWorkbenchMenu.element.hidden = current.window.body.hidden || (editorConsumer ? ['graph','wiki'].includes(current.window.root.dataset.editorMode) : presentationId === 'wiki' && current.window.root.dataset.editorMode !== 'wiki');
      syncFocusedImage(current,current.noteWorkspace);
      for (const image of current.noteImages?.values() || []) for (const view of image.views?.values() || []) view.runtime?.setSharedCommands(true);
      current.noteWorkbenchMountToken = null;
      ensureWorkbenchProvider(current);
      current.window.body.querySelectorAll('.copal-editor-file-menu').forEach(menu => menu.remove());
    }).catch(error => {
      if (current.noteWorkbenchMountToken === token) current.noteWorkbenchMountToken = null;
      current.window.setStatus(error?.message || 'Editor menu could not be loaded.', true);
    });
  }

  function runCommand(name) {
    const workspace = ensureWorkspace();
    const leaf = activeLeaf(workspace);
    const editor = context()?.noteLeafViews?.get(leaf?.id)?.editor;
    if (editorConsumer && ['new-tab','new-files-tab'].includes(name)) { void openFilesTab({ newTab:true }); return true; }
    if (name === 'save') {
      const doc=activeDoc(workspace), owner=context();
      if (!doc) return false;
      const image=owner?.noteImages?.get(doc.id);
      if (image) void saveImageWithStatus(owner,image,leaf?.image?.viewId).catch(()=>{});
      else void saveDraft(doc.id);
      return true;
    }
    if (name === 'quick-open') { showChooser(); return true; }
    if (name === 'palette') { showCommands(); return true; }
    if (name === 'search') { showSearch(); return true; }
    if (name === 'retry-syntax') { void editor?.retrySyntax?.(); return Boolean(editor); }
    return editor?.runCommand?.(name) || false;
  }

  function getEditorStatus() {
    const leaf = activeLeaf();
    return context()?.noteLeafViews?.get(leaf?.id)?.editor?.getStatus?.() || null;
  }

  // Files uses this single exact-open seam for Open in Editor and Files row
  // actions.  The callback still reopens through Files-v1, preserving one
  // ResourceHandle/buffer identity and current CAS revision.
  if (registerGlobalOpener) globalThis.__openClankOpenResourceHandle = resourceOpener;

  return {
    retainedImageDocuments, receiveDocumentSource, receiveSaveState:(docId, value) => setLeafSaveState(docId, value, false),
    setMode:(mode) => { const doc = activeDoc(); const leaf = activeLeaf(); if (doc && leaf) open(doc.id, { leafId:leaf.id, mode }); },
    ...(presentationId === 'wiki' ? { pinDocument:toggleWikiPin } : {}),
    showDocumentPanel:(panel) => { const workspace = ensureWorkspace(); workspace.right.open = true; workspace.right.tab = panel; persist(true); render(); },
    insertAttachment:(target) => { if (!notesWorkbenchCurrent(target) || target.readOnly) return false; const cache = target.current.noteLeafViews.get(target.leafId); chooseAttachment(cache, target.doc); return true; },
    render, suspendHiddenLeaves, focusOpenImage, open, openResource, showJournal, openJournalHome, syncJournalCatalog, invalidateJournalDocuments, showExplorer, openSharedText, acceptSharedSnapshot, customizeExplorer, destroy, beforeWindowClose, resolveDirtyDocuments, persistRecovery, flushAll, queueSave, queueDocumentSave, suspendScope, loadSaved, showChooser, showCommands, showSearch, showSettings, insertTemplate, createTemplateFromCurrent, createFromTemplate, openDailyNote,
    updateJournalRow:doc => journalDocuments?.updateRow(doc), acceptSavedDocument, getDraftSnapshot, getAuthoritativeSnapshot, applyDocumentTransaction, rotateResourceRef, retrySaveAtRevision, retryDocumentSave, documentRetryState, rebaseDocumentAtRevision, projectDocument, prepareDelete, getSettings, updateSettings, getNotesPanels, updateNotesPanel, focusSourceLine, focusSourceRange, flushDocument:saveDraft,
    getContext:context, openBlankImage, openFilesCanvasHandoff, openRetainedHostImage, openPendingAttachment, openResourceRef:resourceOpener, captureEditorTarget:captureNotesWorkbench, editorTargetCurrent:notesWorkbenchCurrent,
    openFilesTab, openViewTab, syncFilesTabs, filesTabGroup, toggleViewSidebar:() => toggleSidebar('left'),
    closeViewTab:view => {
      const leaf = activeLeaf(ensureWorkspace());
      return editorTabView(leaf) === view ? requestCloseLeaves([leaf]) : false;
    },
    getActiveFilesBrowser:() => context()?.noteFilesTabs?.activeBrowser || null,
    subscribeToDocumentBuffer, invalidateBaseLeaves, runCommand, getEditorStatus, captureSummaryDocumentTarget, insertSummaryDocumentSection, insertWikiPages,
    mergeTemplateProperties,
    toggleLeft:() => toggleSidebar('left'),
    toggleRight:() => toggleSidebar('right'),
  };
}
