#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localPython = path.join(repo, 'venv', 'bin', 'python');
const python = process.env.PYTHON || (fs.existsSync(localPython) ? localPython : 'python3');
const chromiumCandidates = [process.env.OPEN_CLANK_CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].filter(Boolean);
const chrome = chromiumCandidates.find(candidate => fs.existsSync(candidate));
if (!chrome) { process.stdout.write(JSON.stringify({ skipped: 'Chrome/Chromium unavailable' }) + '\n'); process.exit(0); }

let staticServer;
let base = process.argv[2] ? process.argv[2].replace(/\/$/, '') : '';
if (!base) {
  const staticPort = await new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const selected = server.address().port; server.close(() => resolve(selected)); }); });
  staticServer = spawn(python, ['-m', 'http.server', String(staticPort), '--bind', '127.0.0.1'], { cwd: repo, stdio: 'ignore' });
  base = `http://127.0.0.1:${staticPort}`;
}
const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const selected = server.address().port;
    server.close(() => resolve(selected));
  });
});
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openclank-files-'));
const chromium = spawn(chrome, [
  '--headless=new', '--no-sandbox', '--disable-gpu',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

let socket;
try {
  let targets;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      targets = await fetch(`http://127.0.0.1:${port}/json`).then(response => response.json());
      break;
    } catch { await new Promise(resolve => setTimeout(resolve, 50)); }
  }
  const target = targets?.find(item => item.type === 'page');
  assert(target?.webSocketDebuggerUrl, 'Chromium page target is unavailable');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let sequence = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (!message.id) return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
  });
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 20_000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const response = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    return response.result.value;
  };
  const waitFor = async (expression, label) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try { if (await evaluate(expression)) return; } catch {}
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };

  await command('Page.enable');
  await command('Runtime.enable');
  await command('Page.navigate', { url: `${base}/login` });
  await waitFor(`location.origin === ${JSON.stringify(base)} && document.readyState === 'complete'`, 'login origin');
  await evaluate(`(async () => {
    window.__publishedRequests = [];
    window.__publishedDownloads = [];
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.href.includes('/api/files-v1/content/')) {
        window.__publishedDownloads.push({ href: this.getAttribute('href'), filename: this.download });
        return;
      }
      return originalClick.call(this);
    };
    const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
    const libraryRoot = { id: 'library', ref: 'rr1.library', provider: 'library', kind: 'provider_root', name: 'Library', capabilities: ['stat', 'children'] };
    const published = { id: 'published', ref: 'rr1.published', provider: 'library', kind: 'virtual_folder', name: 'Downloads', capabilities: ['stat', 'children'], provenance: { view: 'published' } };
    const archive = {
      id: 'published-file', ref: 'rr1.published-file', provider: 'library', kind: 'file',
      name: 'clänk pack.zip', size: 4096, mime_type: 'application/zip', capabilities: ['stat', 'download'],
      download_url: '/api/files-v1/content/rr1.published-file?purpose=download', provenance: { domain: 'published' },
    };
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input, options = {}) => {
      const { pathname } = new URL(String(input), location.href);
      if (!pathname.startsWith('/api/')) return realFetch(input, options);
      const body = options.body ? JSON.parse(options.body) : null;
      window.__publishedRequests.push({ pathname, body });
      if (pathname === '/api/auth/status') return json({ configured: true, authenticated: true, username: 'owner', account_id: 'account-owner', is_admin: true });
      if (pathname === '/api/copal/status') return json({ account_id: 'account-owner', storage_namespace: 'fixture-owner' });
      if (pathname === '/api/copal/documents') return json({ docs: [] });
      if (pathname === '/api/files-v1/roots') return json({ entries: [libraryRoot], providers: { library: { available: true } } });
      if (pathname === '/api/files-v1/children') return json({ entries: body?.parent_ref === libraryRoot.ref ? [published] : body?.parent_ref === published.ref ? [archive] : [] });
      if (pathname === '/api/files-v1/places' || pathname === '/api/files-v1/workspaces') return json({ entries: [] });
      return json({});
    };
    const library = await import('/static/js/documentLibrary.js');
    library.openLibrary({ tab: 'published' });
  })()`);
  await waitFor("document.querySelector('#copal-notes-modal [data-files-body]')?.textContent.includes('clänk pack.zip')", 'published file in Editor Files');

  const initial = await evaluate(`(() => ({
    title: document.querySelector('[data-files-path]').textContent.trim(),
    filename: document.querySelector('.files-entry-name')?.textContent.trim(),
    standalone: !!document.querySelector('#files-window, .files-window:not(.files-embedded), #doclib-modal'),
    requestedCollection: window.__publishedRequests.some(request => request.body?.parent_ref === 'rr1.published'),
  }))()`);
  assert.equal(initial.title, 'Clanker home / Downloads');
  assert.equal(initial.filename, 'clänk pack.zip');
  assert.equal(initial.standalone, false);
  assert.equal(initial.requestedCollection, true);
  await evaluate("document.querySelector('.files-entry').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
  await waitFor("window.__publishedDownloads.length === 1", 'authorized published file download');
  assert.deepEqual(await evaluate("window.__publishedDownloads[0]"), {
    href: `${base}/api/files-v1/content/rr1.published-file?purpose=download`, filename: 'clänk pack.zip',
  });

  process.stdout.write(JSON.stringify({ initial, download: 'opaque-facade' }) + '\n');
} finally {
  if (socket) socket.close();
  if (chromium.exitCode === null && chromium.signalCode === null) {
    const exited = new Promise(resolve => chromium.once('exit', resolve));
    chromium.kill('SIGTERM');
    await exited;
  }
  if (staticServer) staticServer.kill('SIGTERM');
  fs.rmSync(profile, { recursive: true, force: true });
}
