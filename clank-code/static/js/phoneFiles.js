import { uiMessage } from './util/uiMessage.js';
import { node, button, request, modal, trusted, hasPhoneFiles } from './devices.js';

const chunk = 24576;
const limit = 64 * 1024 * 1024;

export async function phoneFiles(initial) {
  if (!trusted) return;
  const { signal, status, content, close } = modal(uiMessage('Phone files'));
  const path = [];
  let device = initial;
  let busy = false;
  document.addEventListener('openclank:auth-context-changed', close, {once:true, signal});

  async function run(operation) {
    if (busy || signal.aborted) return;
    busy = true;
    content.inert = true;
    status.textContent = uiMessage('Keep the paired app open on your phone.');
    try {
      await operation();
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      content.inert = false;
    }
  }
  const call = (method, params) => request('/api/devices/phone-files', {
    binding:device.binding, policy:device.policy, method, params,
  }, signal);
  const folder = () => path.at(-1)?.id || 'root';

  async function download(entry) {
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
      const data = btoa(String.fromCharCode(...bytes));
      const ack = await call('files.write', {folder:folder(), name:file.name, offset, data,
        final:offset + bytes.length === file.size});
      if (ack.offset !== offset + bytes.length) throw new Error(uiMessage('Check the file on your phone before retrying.'));
      offset = ack.offset;
    } while (offset < file.size);
    await browse();
  }

  async function browse(cursor) {
    const page = await call('files.list', {folder:folder(), cursor});
    if (!cursor) {
      content.replaceChildren(node('h3', [device.name, ...path.map(item => item.name)].join(' / ')));
      const actions = node('div', '', 'device-actions');
      if (path.length) actions.append(button(uiMessage('Up'), () => run(async () => {
        const item = path.pop();
        try { await browse(); } catch (error) { path.push(item); throw error; }
      })));
      actions.append(button(uiMessage('Refresh'), () => run(() => browse())));
      if (device.capabilities.includes('files.write')) {
        const input = node('input');
        input.type = 'file';
        input.onchange = () => input.files.length && run(() => upload(input.files[0]));
        actions.append(button(uiMessage('Upload a new file'), () => input.click()));
      }
      content.append(actions);
    } else content.lastElementChild.remove();
    const list = node('div', '', 'device-tabs');
    for (const item of page.entries) {
      const row = button(item.name + (item.folder ? ' /' : ' ↓'), () => run(async () => {
        if (!item.folder) return download(item);
        path.push(item);
        try { await browse(); } catch (error) { path.pop(); throw error; }
      }));
      row.disabled = !item.folder && !device.capabilities.includes('files.read');
      list.append(row);
    }
    if (!page.entries.length) list.append(node('p', 'Empty folder'));
    content.append(list);
    if (page.cursor) content.append(button(uiMessage('More'), () => run(() => browse(page.cursor))));
  }

  function drive(row) {
    content.replaceChildren(button(row.name, () => run(() => browse())));
    device = row;
    return browse();
  }
  await run(async () => {
    if (device) return drive(device);
    const {devices} = await request('/api/devices/list', {}, signal);
    for (const row of devices) {
      if (hasPhoneFiles(row))
        content.append(button(row.name, () => run(() => drive(row))));
    }
    if (!content.childElementCount) content.append(node('p', 'Pair Android in Settings → Devices and share a folder in the paired app.'));
  });
}
