import { uiMessage } from './util/uiMessage.js';
import { node, button, request, trusted, hasPhoneFiles } from './devices.js';

const chunk = 24576;
const limit = 64 * 1024 * 1024;

export async function phoneFiles(initial) {
  if (!trusted) return;
  return (await import('./files.js')).openPhoneFiles(initial);
}

// Phone IDs and binding/policy remain opaque to desktop storage and the facade.
export function mountPhoneFiles(host, { initial, signal: parentSignal, onExit, onNavigation, renderEntryIcon, renderToolbarIcon }) {
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  if (parentSignal?.aborted) { lifetime.abort(); return {close() {}}; }
  const close = () => lifetime.abort();
  parentSignal?.addEventListener('abort', close, {once:true, signal});
  const toolbar = node('div', '', 'files-toolbar');
  const crumbs = node('div', '', 'files-path');
  const content = node('div', '', 'files-browser-body files-mode-details');
  content.setAttribute('aria-label', 'Phone files');
  const status = node('div', '', 'files-pane-status');
  status.setAttribute('role', 'status');
  host.append(toolbar, crumbs, content, status);
  // Desktop handlers must not interpret opaque phone IDs as host resources.
  for (const type of ['keydown', 'contextmenu', 'dblclick']) host.addEventListener(type, event => event.stopPropagation(), {signal});
  const path = [];
  let device = initial;
  let busy = false;
  let selected = null;
  let searchLocation = '';
  let history = [];
  let historyIndex = -1;
  const selectionByFolder = new Map();
  let moreObserver = null;
  signal.addEventListener('abort', () => moreObserver?.disconnect(), {once:true});
  const action = (label, callback, glyph = '', text = false) => {
    const item = button(label, callback);
    item.className = 'files-toolbar-button';
    item.title = label;
    item.setAttribute('aria-label', label);
    if (glyph && renderToolbarIcon) {
      item.replaceChildren(renderToolbarIcon(glyph));
      if (text) item.append(node('span', label));
    }
    return item;
  };
  const exit = action(uiMessage('Back to desktop files'), onExit, 'folder-open', true);
  const cancel = action(uiMessage('Cancel transfer'), () => { close(); onExit(); }, 'close');
  cancel.hidden = true;
  const navigation = action(uiMessage('Navigation'), onNavigation);
  const phones = action(uiMessage('Phones'), () => run(pickDevice), 'folder-open', true);
  const search = node('input', '', 'files-search-input');
  search.type = 'search';
  search.placeholder = uiMessage('Search this folder');
  search.setAttribute('aria-label', uiMessage('Search this folder (loaded phone entries)'));
  const searchGroup = node('div', '', 'files-search-group');
  searchGroup.append(search);
  const accessSummary = () => {
    if (!device) return '';
    const read = device.capabilities.includes('files.read');
    const write = device.capabilities.includes('files.write');
    if (!read && !write) return uiMessage('Browse only');
    return [read && uiMessage('Download'), write && uiMessage('Upload a new file'), uiMessage('Maximum') + ' 64 MiB'].filter(Boolean).join(' · ');
  };
  const filter = () => {
    const query = search.value?.trim().toLocaleLowerCase() || '';
    for (const row of content.querySelectorAll('[data-phone-search-name]')) row.hidden = !row.dataset.phoneSearchName.includes(query);
    if (selected?.hidden) {
      selected.classList.remove('selected');
      selected.setAttribute('aria-selected', 'false');
      selected = null;
      selectionByFolder.delete(device.binding + ':' + folder());
      const open = toolbar.querySelector('[data-phone-open]');
      if (open) { open.disabled = true; open.onclick = null; }
      toolbar.querySelector('[data-phone-edit]')?.remove();
    }
    status.textContent = query ? uiMessage('Searching loaded phone entries. More entries load as you browse.') : accessSummary();
  };
  search.addEventListener('input', filter, {signal});
  toolbar.append(navigation, exit, cancel, phones);
  document.addEventListener('openclank:auth-context-changed', close, {once:true, signal});

  async function run(operation) {
    if (busy || signal.aborted) return;
    busy = true;
    content.inert = true;
    cancel.hidden = false;
    status.textContent = uiMessage('Keep the paired app open on your phone.');
    try {
      await operation();
      if (!signal.aborted) filter();
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      busy = false;
      content.inert = false;
      cancel.hidden = true;
    }
  }
  const call = (method, params) => request('/api/devices/phone-files', {
    binding:device.binding, policy:device.policy, method, params,
  }, signal);
  const folder = () => path.at(-1)?.id || 'root';

  async function download(entry, imageType, sourceRow) {
    if (entry.size > limit) throw new Error(uiMessage('Choose a file up to 64 MiB.'));
    const chunks = [];
    let offset = 0;
    while (true) {
      status.textContent = uiMessage('Downloading · {0} bytes', offset.toLocaleString());
      const {data, eof} = await call('files.read', {file:entry.id, offset});
      const bytes = Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
      if ((!bytes.length && !eof) || offset + bytes.length > limit) throw new Error(uiMessage('Invalid transfer size.'));
      chunks.push(bytes);
      offset += bytes.length;
      if (eof) break;
    }
    if (entry.size >= 0 && offset !== entry.size) throw new Error(uiMessage('File size changed. Refresh and try again.'));
    signal.throwIfAborted();
    if (imageType) {
      const current = () => !signal.aborted && selected === sourceRow && sourceRow.isConnected;
      const {openPendingAttachment} = await import('./copal.js');
      return openPendingAttachment(new File(chunks, entry.name, {type:imageType}), current);
    }
    const link = node('a');
    link.download = entry.name.replace(/[\\/]/g, '_');
    link.href = URL.createObjectURL(new Blob(chunks, {type:'application/octet-stream'}));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  async function upload(file) {
    if (file.size > limit) throw new Error(uiMessage('Choose a file up to 64 MiB.'));
    let offset = 0;
    do {
      status.textContent = uiMessage('Uploading · {0} bytes', offset.toLocaleString());
      const bytes = new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer());
      signal.throwIfAborted();
      const data = btoa(String.fromCharCode(...bytes));
      const ack = await call('files.write', {folder:folder(), name:file.name, offset, data,
        final:offset + bytes.length === file.size});
      if (ack.offset !== offset + bytes.length) throw new Error(uiMessage('Check the file on your phone before retrying.'));
      offset = ack.offset;
    } while (offset < file.size);
    await browse();
  }

  async function browse(cursor, historyTarget = null) {
    let page;
    try { page = await call('files.list', {folder:folder(), cursor}); }
    catch (error) {
      // An unavailable or revoked listing must not leave actionable stale rows.
      content.replaceChildren();
      selected = null;
      const open = toolbar.querySelector('[data-phone-open]');
      if (open) open.disabled = true;
      toolbar.querySelector('[data-phone-edit]')?.remove();
      moreObserver?.disconnect();
      throw error;
    }
    signal.throwIfAborted();
    if (!Array.isArray(page.entries)) throw new Error(uiMessage('Invalid folder listing.'));
    if (!cursor) {
      const location = device.binding + ':' + folder();
      if (searchLocation !== location) { search.value = ''; searchLocation = location; }
      if (historyTarget !== null) historyIndex = historyTarget;
      else if (JSON.stringify(history[historyIndex]) !== JSON.stringify(path)) {
        history = [...history.slice(0, historyIndex + 1), [...path]];
        historyIndex = history.length - 1;
      }
      selected = null;
      moreObserver?.disconnect();
      crumbs.replaceChildren();
      const root = action(uiMessage('{0} · {1}', device.name, device.binding.slice(-8)), () => run(async () => {
        const previous = path.splice(0);
        try { await browse(); } catch (error) { path.push(...previous); throw error; }
      }));
      root.className = 'files-breadcrumb';
      crumbs.append(root);
      path.forEach((entry, index) => {
        const crumb = action(entry.name, () => run(async () => {
          const previous = path.splice(index + 1);
          try { await browse(); } catch (error) { path.push(...previous); throw error; }
        }));
        crumb.className = 'files-breadcrumb';
        crumbs.append(' / ', crumb);
      });
      content.replaceChildren();
      toolbar.replaceChildren(navigation);
      for (const [label, step] of [[uiMessage('Back'), -1], [uiMessage('Forward'), 1]]) {
        const target = historyIndex + step;
        const control = action(label, () => run(async () => {
          const previous = path.splice(0, path.length, ...history[target]);
          try { await browse(undefined, target); } catch (error) { path.splice(0, path.length, ...previous); throw error; }
        }), step < 0 ? 'back' : 'forward');
        control.disabled = target < 0 || target >= history.length;
        toolbar.append(control);
      }
      toolbar.append(action(uiMessage('Home'), () => run(async () => {
        const previous = path.splice(0);
        try { await browse(); } catch (error) { path.push(...previous); throw error; }
      }), 'home'));
      toolbar.append(action(uiMessage('Refresh'), () => run(() => browse()), 'refresh'));
      const up = action(uiMessage('Up'), () => run(async () => {
        const item = path.pop();
        try { await browse(); } catch (error) { path.push(item); throw error; }
      }), 'up');
      up.disabled = !path.length;
      toolbar.append(up, phones, searchGroup, exit, cancel);
      if (device.capabilities.includes('files.write')) {
        const input = node('input');
        input.type = 'file';
        input.hidden = true;
        // Bind picker result to this device and directory, never a later selection.
        const target = device;
        const parent = folder();
        input.onchange = () => {
          const file = input.files[0];
          input.value = '';
          if (file && target === device && parent === folder()) void run(() => upload(file));
        };
        toolbar.append(input, action(uiMessage('Upload a new file'), () => input.click(), 'folder-plus'));
      }
    } else { moreObserver?.disconnect(); content.querySelector('[data-phone-more]')?.remove(); }
    const list = node('div', '', 'files-details-grid');
    list.setAttribute('role', 'grid');
    if (!cursor) {
      const header = node('div', '', 'files-sort-header');
      header.setAttribute('role', 'row');
      header.append(node('div', '', 'files-sort-icon-header'));
      for (const label of ['Name', 'Type', 'Size', 'Modified']) {
        const column = node('div', '', 'files-sort-column');
        column.setAttribute('role', 'columnheader');
        column.append(node('span', uiMessage(label), 'files-sort-header-button'));
        header.append(column);
      }
      list.append(header);
    }
    list.setAttribute('aria-label', device.name);
    let restoreSelection = null;
    for (const item of page.entries) {
      const row = action(item.name + (item.folder ? ' /' : ''), () => {
        selected?.classList.remove('selected');
        selected?.setAttribute('aria-selected', 'false');
        selected = row;
        selectionByFolder.set(device.binding + ":" + folder(), item.name);
        row.classList.add('selected');
        row.setAttribute('aria-selected', 'true');
        open.disabled = !item.folder && !device.capabilities.includes('files.read');
        open.onclick = () => run(activate);
        toolbar.querySelector('[data-phone-edit]')?.remove();
        const ext = item.name.match(/\.(png|jpe?g|webp)$/i)?.[1].toLowerCase();
        if (ext && !item.folder && !open.disabled) {
          const type = 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
          const edit = action(uiMessage('Edit image copy'), () => run(() => download(item, type, row)));
          edit.dataset.phoneEdit = '';
          toolbar.append(edit);
        }
      });
      const activate = async () => {
        if (!item.folder) {
          if (!device.capabilities.includes('files.read')) throw new Error(uiMessage('This phone does not allow downloads.'));
          return download(item);
        }
        path.push(item);
        try { await browse(); } catch (error) { path.pop(); throw error; }
      };
      row.className = 'files-entry ' + (item.folder ? 'directory' : 'file');
      const visual = node('span', '', 'files-entry-visual');
      visual.setAttribute('aria-hidden', 'true');
      if (renderEntryIcon) visual.append(renderEntryIcon(item));
      const size = item.folder ? '' : Number.isFinite(item.size) && item.size >= 0 ? uiMessage('{0} bytes', item.size.toLocaleString()) : '—';
      row.replaceChildren(visual, node('span', item.name, 'files-entry-name'), node('span', uiMessage(item.folder ? 'Folder' : 'File'), 'files-entry-kind'), node('span', size, 'files-entry-size'), node('span', '—', 'files-entry-modified'));
      row.dataset.phoneSearchName = item.name.toLocaleLowerCase();
      row.title = item.name;
      row.setAttribute('role', 'row');
      row.setAttribute('aria-selected', 'false');
      if (selectionByFolder.get(device.binding + ':' + folder()) === item.name) restoreSelection = row;
      row.ondblclick = () => run(activate);
      row.onkeydown = event => {
        if (event.key === 'Enter') { event.preventDefault(); void run(activate); }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const rows = [...content.querySelectorAll('[data-phone-search-name]')].filter(row => !row.hidden);
          const next = rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)];
          next?.click();
          next?.focus();
        }
      };
      list.append(row);
    }
    if (!cursor) {
      const openButton = action(uiMessage('Open / download selected'), () => {}, 'download');
      openButton.dataset.phoneOpen = '';
      openButton.disabled = true;
      toolbar.append(openButton);
    }
    const open = toolbar.querySelector('[data-phone-open]');
    if (!page.entries.length && !cursor) list.append(node('p', uiMessage('Empty folder'), 'files-empty'));
    content.append(list);
    restoreSelection?.click();
    filter();
    if (page.cursor) {
      const more = action(uiMessage('Load more'), () => run(() => browse(page.cursor)));
      more.className = 'files-content-more';
      more.dataset.phoneMore = '';
      content.append(more);
      if (typeof IntersectionObserver === 'function') {
        moreObserver = new IntersectionObserver(entries => {
          if (entries.some(entry => entry.isIntersecting) && !busy && !signal.aborted) void run(() => browse(page.cursor));
        }, {root:content, rootMargin:'180px'});
        moreObserver.observe(more);
      }
    }
  }

  async function drive(row) {
    device = row;
    crumbs.textContent = uiMessage('{0} · {1}', row.name, row.binding.slice(-8));
    path.length = 0;
    history = [];
    historyIndex = -1;
    content.replaceChildren();
    toolbar.replaceChildren(navigation, exit, cancel, phones);
    return browse();
  }
  async function pickDevice() {
    moreObserver?.disconnect();
    const {devices} = await request('/api/devices/list', {}, signal);
    signal.throwIfAborted();
    path.length = 0;
    device = null;
    selected = null;
    crumbs.textContent = uiMessage('Phone files');
    content.replaceChildren();
    toolbar.replaceChildren(navigation, exit, cancel, action(uiMessage('Refresh'), () => run(pickDevice)));
    for (const row of devices) {
      if (hasPhoneFiles(row)) {
        const entry = action(row.name, () => run(() => drive(row)));
        entry.className = 'files-entry directory';
        const icon = node('span', '', 'files-entry-visual');
        if (renderEntryIcon) icon.append(renderEntryIcon({folder:true,name:row.name}));
        entry.replaceChildren(icon, node('span', row.name, 'files-entry-name'), node('span', row.binding.slice(-8), 'files-entry-kind'));
        content.append(entry);
      }
    }
    if (!content.childElementCount) content.append(node('p', uiMessage('Pair Android in Settings → Devices and share a folder in the paired app.'), 'files-empty'));
  }
  void run(async () => {
    // Resolve even a supplied device afresh so revoked policy is never reused.
    if (initial) {
      const {devices} = await request('/api/devices/list', {}, signal);
      const current = devices.find(row => row.binding === initial.binding && hasPhoneFiles(row));
      if (!current) throw new Error(uiMessage('This phone is unavailable. Choose Phones to refresh.'));
      return drive(current);
    }
    return pickDevice();
  });
  return {close};
}
