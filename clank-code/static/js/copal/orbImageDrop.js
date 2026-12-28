import {
  CANVAS_MAX_IMPORT_BYTES, FILES_CANVAS_IMAGE_MIME, classifyCanvasDrop,
  decodeCanvasImportBlob, sameGestureContext,
} from '../editor/clipboard-and-drop.js';
import { FILES_IMAGES_MIME, FILES_TRANSFER_MIME, parseInternalDragPayload } from '../filesSelectionModel.js';

const translate = key => globalThis.openClankI18n?.t?.(key) ?? key;
const raster = new Set(['image/png','image/jpeg','image/gif','image/webp','image/avif','image/bmp']);
const attachmentZone = '.copal-codemirror-host,[data-timeline-event-id],[data-copal-context-object="treehouse"],[data-orb-attach]';

export async function prepareFile(file, scope) {
  const check = classifyCanvasDrop({files:[file]});
  if (!check.ok || !raster.has(file.type)) throw new Error(check.reason || 'Unsupported image format.');
  await decodeCanvasImportBlob(file, check);
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2,'0')).join('');
  return { name:file.name, initialAttachment:file, initialProvenance:{
    v:1, kind:'pending_file', id:'orb-' + digest, locator:null, digest,
    owner:scope.accountId, workspace:scope.workspace, chatId:null,
  }};
}

// Capture the live selection before dragend clears it. A Files move over
// a pane only opens the source. Folder transfers stay with the Files body.
function captureSources(data, validate) {
  const raw = parseInternalDragPayload(data.getData(FILES_TRANSFER_MIME));
  const checked = raw && validate({...raw,kind:'copy'});
  if (!checked?.ok)
    throw new Error(checked?.reason || 'The Files selection changed. Drag the image again.');
  const sources = checked.payload.sources;
  if (Array.from(data.types).includes(FILES_CANVAS_IMAGE_MIME)) {
    const {payload,reason} = classifyCanvasDrop(data);
    if (!payload || !sameGestureContext(payload.gesture_context, checked.context) ||
        payload.operation_id !== checked.context.commandId || sources.length !== 1 ||
        payload.resource_ref !== sources[0].resource_ref || payload.resource_key !== sources[0].resource_key ||
        payload.revision.kind !== sources[0].revision?.kind || payload.revision.value !== sources[0].revision?.value)
      throw new Error(reason || 'The Files image changed. Drag it again.');
  }
  return checked.payload;
}

export function createOrbImageDrop({capture, validate, stat, openResource, openLocal, report}) {
  async function receive(target, files, data = null) {
    if (!target?.current()) return;
    let failure;
    try {
      const transfer = data && captureSources(data,validate);
      const items = transfer ? transfer.sources : files;
      for (const item of items) {
        if (!target.current()) return;
        try {
          if (data) {
            const row = await stat(item.resource_ref,transfer);
            if (!target.current()) return;
            // Stat refreshes the opaque token. Host listings may omit the
            // fingerprint, so bind the first authorized revision before open.
            if (row.resourceKey !== item.resource_key || !row.revision ||
                (!item.revision && row.provider !== 'host') ||
                (item.revision && (row.revision.kind !== item.revision.kind || row.revision.value !== item.revision.value)) ||
                !row.capabilities.open || !raster.has(row.mime) || row.size > CANVAS_MAX_IMPORT_BYTES)
              throw new Error('This image is unavailable or has changed.');
            await openResource({resourceRef:row.ref, expectedRevision:row.revision, imageGroupId:target.id,
              isCurrent:target.current, validateResponse(response) {
                if (!(response?.target?.app === 'imps' && response.resource?.provider === 'files') &&
                    !(response?.target?.app === 'editor' && response?.payload?.kind === 'host-image' && response.resource?.provider === 'host'))
                  throw new Error('This Files resource is not an image.');
              }});
          } else {
            const options = await prepareFile(item,target.scope);
            if (!target.current()) return;
            await openLocal({...options,groupId:target.id,awaitView:true}).ready;
          }
        } catch (error) {
          // The user closed a pending import. Do not report an error or
          // open the rest of a dropped batch against their close request.
          if (error?.name === 'AbortError') return;
          failure ||= error;
        }
      }
    } catch (error) { failure = error; }
    if (failure && target.current()) report(translate(failure.message),true);
  }

  function pick() {
    const target = capture();
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = [...raster].join(',');
    input.onchange = () => receive(target,Array.from(input.files));
    input.click();
  }

  function bind(group) {
    let hint;
    const clear = () => { hint?.remove(); hint = null; };
    function route(event) {
      const data = event.dataTransfer || event.clipboardData;
      if (!data || event.defaultPrevented) return;
      const types = Array.from(data.types || []);
      const internal = types.includes(FILES_TRANSFER_MIME);
      const paste = event.type === 'paste';
      const inFiles = event.target.closest('[data-files-body]');
      if (event.target.closest(attachmentZone) || types.includes('text/x-copal-note-leaf') ||
          (inFiles && event.target.closest('[data-files-selection-key].directory')) ||
          (internal && (inFiles || (!types.includes(FILES_CANVAS_IMAGE_MIME) && !types.includes(FILES_IMAGES_MIME)))) ||
          (paste && event.target.closest('input,textarea,[contenteditable]'))) return clear();
      const files = Array.from(data.files || []);
      const images = files.some(file => /^image\//i.test(file.type)) ||
        Array.from(data.items || []).some(item => item.kind === 'file' && /^image\//i.test(item.type));
      if (!internal && !images && (paste || inFiles || !types.includes('Files'))) return clear();
      event.preventDefault();
      event.stopImmediatePropagation();
      if (paste || event.type === 'drop') {
        clear();
        void receive(capture(),files,internal ? data : null);
      } else {
        data.dropEffect = 'copy';
        if (!hint) {
          hint = document.createElement('div');
          hint.setAttribute('role','status');
          hint.textContent = translate('Open images in new tabs') + ' · ' + group.getAttribute('aria-label');
          hint.style.cssText = 'position:fixed;pointer-events:none;z-index:1000;padding:8px 12px;border-radius:8px;background:Canvas;color:CanvasText;border:1px solid currentColor';
          group.append(hint);
          const box = group.getBoundingClientRect();
          hint.style.left = (box.left + 8) + 'px';
          hint.style.top = (box.top + 8) + 'px';
        }
      }
    }
    for (const type of ['dragenter','dragover','drop','paste']) group.addEventListener(type,route,true);
    group.addEventListener('dragleave',event => { if (!group.contains(event.relatedTarget)) clear(); },true);
    group.addEventListener('dragend',clear,true);
  }
  return {bind,pick};
}
