// One local PhotoCraft document per image session. Its browsing context must
// survive DOM replacement when the Orb reorders panes or suspends a tab.
import { CANVAS_MAX_IMPORT_BYTES, importFilesImageToCanvas } from './clipboard-and-drop.js';
import { uiMessage as t } from '../util/uiMessage.js';
import { filesFacadeClient } from '../filesFacadeClient.js';

const assets = new URL('../../vendor/photocraft/', import.meta.url);
const template = `<!doctype html><html><head><meta charset="utf-8">
  <base href="${assets.href}">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <style>
    html,body,canvas{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;color:inherit}
    body{background:#212327;color:#fff8e6}
    canvas{display:block;touch-action:none}
    #orb_touch_tools,#orb_panel_navigation{display:none}
    @media(max-width:679px){
      body{position:fixed;inset:0;overflow:clip}
      #photocraft_canvas{height:calc(100% - 96px - env(safe-area-inset-bottom))}
      #orb_touch_tools{position:absolute;inset:auto 0 0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px;height:calc(96px + env(safe-area-inset-bottom));
        padding:2px max(2px,env(safe-area-inset-right)) calc(2px + env(safe-area-inset-bottom)) max(2px,env(safe-area-inset-left));
        background:inherit;border-top:1px solid currentColor;box-sizing:border-box}
      #orb_touch_tools button,#orb_panel_navigation button{font:12px system-ui;min-width:40px;min-height:44px;flex:1;padding:2px;
        border:1px solid currentColor;border-radius:5px;background:inherit;color:inherit;touch-action:manipulation}
      body.orb-panels-open #photocraft_canvas{width:max(680px,100%);height:max(720px,calc(100% - 140px - env(safe-area-inset-bottom)));
        transform:translate(min(0px,calc(100vw - 680px)),min(0px,calc(100vh - 140px - env(safe-area-inset-bottom) - 720px)))}
      body.orb-tools-open #photocraft_canvas{transform:none}
      body.orb-panels-open #orb_panel_navigation{position:fixed;left:0;right:0;bottom:calc(96px + env(safe-area-inset-bottom));
        display:flex;gap:2px;height:44px;background:inherit}
      #orb_touch_tools button:focus-visible{outline:2px solid currentColor;outline-offset:-4px}
    }
    @media(min-width:350px) and (max-width:679px) and (max-height:400px){
      #photocraft_canvas{height:calc(100% - 48px - env(safe-area-inset-bottom))}
      #orb_touch_tools{grid-template-columns:repeat(8,minmax(0,1fr));height:calc(48px + env(safe-area-inset-bottom))}
      body.orb-panels-open #photocraft_canvas{height:max(720px,calc(100% - 92px - env(safe-area-inset-bottom)));
        transform:translate(min(0px,calc(100vw - 680px)),min(0px,calc(100vh - 92px - env(safe-area-inset-bottom) - 720px)))}
      body.orb-tools-open #photocraft_canvas{transform:none}
      body.orb-panels-open #orb_panel_navigation{bottom:calc(48px + env(safe-area-inset-bottom))}
    }
    #photocraft_loading,#photocraft_stopped{position:absolute;inset:0;padding:1rem;font:14px system-ui}
    #photocraft_loading:not([hidden]){display:grid;place-content:center;justify-items:center;gap:10px}
    #photocraft_loading::before{content:"";width:120px;height:3px;background:linear-gradient(90deg,#62c7e8 16.6%,#f6be48 16.6% 33.3%,#a8de53 33.3% 50%,#ff776e 50% 66.6%,#ed6ab0 66.6% 83.3%,#b7a7e8 83.3%)}
  </style>
  <script type="module" src="boot.js"></script></head>
  <body><canvas tabindex="0" id="photocraft_canvas"></canvas>
  <div id="photocraft_loading" role="status">Loading image...</div>
  <div id="photocraft_stopped" role="alert" hidden><span id="photocraft_stopped_detail"></span></div></body></html>`;

function createStudio({windowRoot, session, authority, persistence, hostOriginal}) {
  const frame = document.createElement('iframe');
  frame.title = t('Image editor');
  frame.className = 'orb-photocraft';
  frame.style.cssText = 'position:absolute;border:0;display:block;min-width:0;min-height:0;margin:0;padding:0;';
  const slots = new Map();
  let slot, revision = 0, disposed = false, loaded = false, lastExport, recovery, booted, cancelBoot;
  const alive = () => !disposed && authority.validateScope(session.captureTarget());
  const check = () => { if (!alive()) throw new Error(t('The image workspace changed.')); };
  const dirty = () => loaded && (frame.contentWindow?.orbPhoto?.dirty() ?? true);
  let compact = false, panelsHidden = false;
  const setPanels = hidden => {
    frame.contentWindow.orbPhoto?.panels?.(!hidden && compact);
    if (panelsHidden === hidden) return;
    frame.contentWindow.orbPhoto.command('Tab');
    panelsHidden = hidden;
  };
  function adaptPanels() {
    if (!loaded || !slot?.visible || !frame.offsetWidth) return;
    const narrow = frame.offsetWidth < 680;
    if (compact === narrow) return;
    compact = narrow;
    setPanels(narrow);
  }
  const measure = () => {
    if (disposed) return;
    if (!slot?.visible || !slot.root.isConnected) slot = [...slots.values()].find(s => s.visible && s.root.isConnected);
    const root = slot?.root;
    const drawer = root?.closest('.copal-notes-workspace')?.dataset.drawer;
    const hide = !root || !root.clientWidth || !root.clientHeight || (drawer && drawer !== 'none');
    frame.style.display = hide ? 'none' : 'block';
    if (hide || !frame.offsetParent) return;
    const rect = root.getBoundingClientRect(), outer = frame.offsetParent.getBoundingClientRect();
    const parent = frame.offsetParent;
    const left = rect.left - outer.left - parent.clientLeft + parent.scrollLeft;
    const top = rect.top - outer.top - parent.clientTop + parent.scrollTop;
    Object.assign(frame.style, {left:left+'px', top:top+'px', width:rect.width+'px', height:rect.height+'px'});
    adaptPanels();
  };
  let layoutFrame = 0;
  const scheduleMeasure = () => {
    cancelAnimationFrame(layoutFrame);
    layoutFrame = requestAnimationFrame(measure);
  };
  const resize = new ResizeObserver(scheduleMeasure);
  const layout = new MutationObserver(scheduleMeasure);
  layout.observe(windowRoot, {subtree:true, childList:true, attributes:true, attributeFilter:['data-drawer','hidden']});
  resize.observe(windowRoot);
  const ready = new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error(t('The image editor took too long to start. Check WebGL2 or WebGPU support.'))), 45000);
    cancelBoot = () => { clearTimeout(timer); reject(new Error(t('The image workspace changed.'))); };
    frame.addEventListener('load', () => {
      const doc = frame.contentDocument, child = frame.contentWindow;
      if (!doc || disposed) return;
      const loader = doc.getElementById('photocraft_loading');
      if (loader && loader.textContent === 'Loading image...') loader.textContent=t('Loading image...');
      const theme=getComputedStyle(windowRoot);
      doc.body.style.color=theme.color;
      doc.body.style.backgroundColor=theme.getPropertyValue('--bg');
      const stopped = doc.getElementById('photocraft_stopped');
      if (stopped) stopped.prepend(t('Image failed to load')+' ');
      if (loader && !child.orbPhoto) {
        loader.dataset.failed = 'true';
        loader.textContent = t('Image editor failed to start. Reopen the image to retry.');
      }
      const inspect = () => {
        const loading = doc.getElementById('photocraft_loading');
        if (!loading && child.orbPhoto) {
          booted.disconnect();
          clearTimeout(timer);
          resolve(child.orbPhoto);
        } else if (loading && (loading.dataset.failed === 'true' || (!/trying again/i.test(loading.textContent) && /failed|error|requires/i.test(loading.textContent)))) {
          booted.disconnect();
          clearTimeout(timer);
          if (loading.dataset.failed === 'true') {
            loading.textContent = t('Image editor failed to start. Reopen the image to retry.');
          }
          reject(new Error(loading.textContent.slice(0,200)));
        }
      };
      booted = new MutationObserver(inspect);
      booted.observe(doc.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-failed']});
      inspect();
      child.addEventListener('orb-image-manual', async () => {
        if (!alive() || !slot?.visible || !slot.root.isConnected) return;
        const view = slot;
        try {
          if (await window.openClankHandbook?.({
            presentation:'copal', articleId:'openclank-docs-image-editor',
            isCurrent:()=>alive() && slot===view && view.visible && view.root.isConnected,
          })) return;
        } catch { /* keep feedback in the source pane */ }
        if (alive()) view.status?.(t('Could not open the documentation.'),true);
      });
      child.addEventListener('orb-image-panels', () => {
        if (alive() && slot?.visible && loaded) setPanels(!panelsHidden);
      });
      child.addEventListener('orb-image-close', () => {
        if (alive() && slot?.visible && slot.root.isConnected) slot.close?.();
      });
      for (const type of ['pointerdown','keydown','paste','drop']) {
        doc.addEventListener(type, () => { revision++; }, true);
      }
      for (const type of ['dragenter','dragover','dragleave','drop']) {
        doc.addEventListener(type, event => {
          if (!slot || !event.dataTransfer || !alive()) return;
          // One drop router, including native files. Never replace the active image.
          if (!slot.root.dispatchEvent(new DragEvent(type, {bubbles:true,cancelable:true,dataTransfer:event.dataTransfer}))) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        }, true);
      }
      const copy = doc.createElement('button');
      copy.type = 'button';
      copy.disabled = true;
      copy.title = t('Export image');
      copy.textContent = t('Copy to Files…');
      copy.onclick = async () => {
        if (!alive() || !slot?.visible || !lastExport) return;
        copy.disabled = true;
        try { await slot.copyExport?.(lastExport); }
        finally { copy.disabled = false; }
      };
      doc.getElementById('orb_panel_navigation')?.append(copy);
      child.addEventListener('orb-export', event => {
        const {detail} = event;
        if (!alive() || !(detail?.blob instanceof child.Blob) || !detail.blob.size) return;
        if (!/^[^\\/\x00-\x1f]{1,200}\.(?:png|jpeg|jpg|webp|psd|psb|pcraft|ora|tiff?)$/i.test(detail.name)) return;
        lastExport = new File([detail.blob],detail.name,{type:detail.blob.type});
        // The browser's download handler belongs to the outer document.
        // Claim the iframe click only after dispatching its validated copy.
        if (event.cancelable && slot?.visible && slot.root.isConnected) {
          const link = document.createElement('a');
          link.download = lastExport.name;
          link.href = URL.createObjectURL(lastExport);
          try {
            link.click();
            event.preventDefault();
          } finally {
            setTimeout(() => URL.revokeObjectURL(link.href), 60000);
          }
        }
        copy.disabled = !slot?.copyExport;
        copy.title = detail.name;
        for (const s of slots.values()) s.update();
      });
    }, {once:true});
  });
  // The source can fail validation before the first await on ready.
  ready.catch(() => {});
  frame.srcdoc = template;
  windowRoot.append(frame);
  const studio = {
    isPhotoCraft:true, adapter:persistence, hostOriginal, slots, ready,
    get dirty() { return dirty(); },
    get exportFile() { return lastExport; },
    get legacy() { return recovery; },
    get revision() { return revision; },
    get opened() { return loaded; },
    get closed() { return disposed; },
    async open(file) {
      const app = await ready;
      check();
      if (file) {
        try { await app.open(file); }
        catch { throw new Error(t('Could not open the image. Close any open dialog and retry.')); }
      }
      check();
      loaded = true;
      requestAnimationFrame(adaptPanels);
    },
    legacyCopy(payload) {
      check();
      recovery = new Blob([JSON.stringify(payload)],{type:'application/json'});
      for (const s of slots.values()) s.update();
    },
    command(action) {
      check();
      const key = {open:'o', save:'s', undo:'z', redo:'z', panels:'Tab'}[action];
      if (!key || !loaded) return false;
      if (action === 'panels') setPanels(!panelsHidden);
      else frame.contentWindow.orbPhoto.command(key, action==='redo');
      return true;
    },
    recoveryStatus:() => ({state:'ready',canRetryCopy:false}),
    retainedResultStatus:() => ({records:[]}),
    show(view) {
      if (view?.visible) slot = view;
      measure();
    },
    add(view) {
      slots.set(view.id,view);
      resize.observe(view.root);
      measure();
    },
    remove(view) {
      slots.delete(view.id);
      resize.unobserve(view.root);
      view.visible=false;
      measure();
    },
    dispose() {
      if (!disposed) {
        disposed=true;
        cancelAnimationFrame(layoutFrame);
        resize.disconnect();
        layout.disconnect();
        booted?.disconnect();
        cancelBoot();
        frame.contentWindow?.orbPhoto?.dispose?.();
        frame.remove();
        slots.clear();
        lastExport=null;
        recovery=null;
      }
      return true;
    },
  };
  const registration = session.attachPersistenceController(studio);
  studio.detach = () => registration.detach();
  return studio;
}

function imageFile(blob,name) {
  if (!blob?.size || blob.size > CANVAS_MAX_IMPORT_BYTES || !/^image\//i.test(blob.type)) throw new Error(t('Invalid image type or size.'));
  const filename = String(name || 'Image').replace(/[\\/\x00-\x1f]/g,'_');
  return new File([blob], /\.\w+$/.test(filename) ? filename : filename+'.'+blob.type.split('/')[1], {type:blob.type});
}

export function createImageRuntime(options) {
  const { session, root, lifetime, authority, persistence, viewId, saveExport } = options;
  const studio = session.getPersistenceController() || createStudio(options);
  let retired = false;
  const check = () => {
    if (retired || !authority.validateScope(session.captureTarget())) throw new Error(t('The image workspace changed.'));
  };
  function update() {
    root.replaceChildren();
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = t('Edit the image in this pane');
    button.onclick = () => studio.show(view);
    root.append(button);
    actions.replaceChildren();
    const panels = document.createElement('button');
    panels.className='copal-btn';
    panels.type='button';
    panels.textContent=t('Panels');
    panels.onclick=()=>{studio.show(view);studio.command('panels');};
    actions.append(panels);
    if (studio.legacy) {
      const legacy = document.createElement('button');
      legacy.className='copal-btn';
      legacy.type='button';
      legacy.textContent=t('Download original layered project');
      legacy.onclick=()=>{
        check();
        const link=document.createElement('a');
        link.href=URL.createObjectURL(studio.legacy);
        link.download='original.imps.json';
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      };
      actions.append(legacy);
    }
    if (studio.exportFile && saveExport) {
      const file=studio.exportFile;
      const save=document.createElement('button');
      save.className='copal-btn';
      save.type='button';
      save.textContent=t('Copy to Files…');
      save.title=file.name;
      save.onclick=async()=>{
        save.disabled=true;
        try { await copyExport(file); }
        finally { save.disabled=false; }
      };
      actions.append(save);
    }
  }
  const actions = options.actions || document.createElement('span');
  const copyExport = saveExport && (async file => {
    try { check(); await saveExport(file); }
    catch(error) { options.status?.(error.message,true); }
  });
  const view = {id:viewId, root, update, copyExport, visible:false, close:options.close, status:options.status};
  studio.add(view);
  update();
  const valid = token => !retired && token?.owner === view && token.revision===studio.revision && authority.validateScope(session.captureTarget());
  const runtime = {
    isPhotoCraft:true,
    isDirty:() => studio.dirty,
    isEditorOpen:() => !retired && studio.opened,
    isSceneReady:() => !retired && studio.opened,
    setFocused(value) { if (value) studio.show(view); },
    setSharedCommands() {},
    setVisible(value) { view.visible=Boolean(value); studio.show(); },
    mountRetained() { studio.show(view); },
    async openEditor(_a,_b,size,name) {
      if (!size) return studio.open();
      const c=document.createElement('canvas');
      c.width=size.w; c.height=size.h;
      const blob=await new Promise(resolve=>c.toBlob(resolve));
      check();
      await studio.open(imageFile(blob,name));
    },
    async openAttachmentSource(blob,name,provenance) {
      const file=imageFile(blob,name);
      const bytes=await file.arrayBuffer();
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      if (!provenance?.digest || provenance.digest!==hash) throw new Error(t('The attachment changed while opening.'));
      check();
      await studio.open(file);
      if (provenance.chatId) options.status?.(t('Export a copy and attach it to the chat. The original stays unchanged.'));
    },
    async openResource(ref) {
      const target=session.captureTarget();
      if (!target.opaqueRef || ref!==target.opaqueRef) throw new Error(t('Image identity changed.'));
      const source=await persistence.openSource(target);
      const project=await persistence.openProject(target,source);
      check();
      if (project?.state?.layers?.length) studio.legacyCopy(project.state);
      await studio.open(imageFile(new Blob([source.bytes],{type:source.mime.split(';')[0]}),source.name));
    },
    async restoreDraft() {
      const target=session.captureTarget();
      const response=await fetch('/api/editor-drafts/'+encodeURIComponent(target.draftId),{credentials:'same-origin',cache:'no-store'});
      check();
      if (!response.ok) throw new Error(t('The original draft is unavailable.'));
      const draft=await response.json();
      if (draft.id!==target.draftId || !draft.payload?.layers?.length) throw new Error(t('The original draft changed.'));
      studio.legacyCopy(draft.payload);
      return {status:'restored'};
    },
    async importEditableCopy(payload,isCurrent) {
      if (!isCurrent() || !payload?.layers?.length) throw new Error(t('The original layer data is unavailable.'));
      studio.legacyCopy(payload);
      options.status?.(t('Legacy project preserved. Download the original layers from the Image menu next to Split.'));
    },
    async importFilesImage(payload,context,getContext) {
      let blob;
      const result=await importFilesImageToCanvas(payload,{filesClient:filesFacadeClient,context,getContext,onBytes:value=>{blob=value;}});
      check();
      await studio.open(imageFile(blob,'Image'));
      return result;
    },
    capabilities:() => ({runtime:true,save:false,canUndo:true,canRedo:true,exportProject:true}),
    command:action=>studio.command(action),
    undo:()=>studio.command('undo'), redo:()=>studio.command('redo'),
    exportProject:()=>studio.command('save'),
    prepareClose:async choice=>choice==='discard' ? {status:'prepared',choice,owner:view,revision:studio.revision} : {status:'cancelled'},
    validateClose:valid, commitClose:valid,
    retireView() {
      if (retired) return;
      retired=true;
      studio.remove(view);
      binding.detach();
      if (!studio.opened && !studio.slots.size && !studio.closed) studio.detach();
    },
    dispose() { runtime.retireView(); },
  };
  const binding=session.attachRuntime(runtime,{viewId});
  lifetime.add(()=>runtime.retireView());
  return runtime;
}
