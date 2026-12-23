// The palette reuses the same availability checks and handlers as the visible UI.
import { captureWorkbenchTarget, workbenchCommandDescriptors, runWorkbenchCommand } from './workbenchCommands.js';
import { foregroundToolWindow, visibleAppletRegion } from './editor/filesPaneContext.js';
import { TOOL_WINDOW_SELECTOR } from './toolWindowZOrder.js';
import modals from './modalManager.js';
import sessions from './sessions.js';
import settings from './settings.js';
import { catalogEntries } from './modelCatalog.js';
import { THEMES, getCustomThemes, applyTheme } from './theme.js';
import { filesFacadeClient } from './filesFacadeClient.js';

export const t = label => window.openClankI18n?.t?.(label) || label;
export const privateChat = () => Boolean(document.getElementById('incognito-toggle')?.checked || sessions.isCurrentSessionIncognito());
export const scope = () => JSON.stringify([document.body.dataset.accountId, sessions.getSessionNavigationToken?.(),
  window.__odysseusGetActiveCopalContext?.()?.workspace || 'default', privateChat()]);

const row = (kind, id, label, run, options = {}) => ({kind, id:kind + ':' + id, label, run, ...options});
const available = button => button?.isConnected && !button.disabled && !button.hidden &&
  button.style.display !== 'none' && !button.matches('[aria-hidden=true], [aria-disabled=true], [data-copal-compat]');
function invoke(button) {
  if (!available(button)) throw new Error(t('This action is unavailable.'));
  button.click();
}

function surfaceActions(origin) {
  const top = foregroundToolWindow();
  const target = top && !top.contains(origin) ? top.querySelector('.workbench-menubar') || top : origin;
  const result = [];
  if (top || origin?.closest('input,textarea,[contenteditable=true]')) {
    try {
      const captured = captureWorkbenchTarget(target);
      for (const action of workbenchCommandDescriptors(captured)) {
        if (action.id.startsWith('app.')) continue;
        result.push(row('Commands', action.id, t(action.label), () => runWorkbenchCommand(action, captured), {
          disabled:action.disabledReason, detail:t(action.menu), hint:action.shortcut,
          aliases:action.id.startsWith('window.dock-') ? 'tile move ' + action.id.split('-').pop() : action.id,
        }));
      }
    } catch (error) {
      result.push(row('Commands','context',t('Window'),null,{disabled:error.message}));
    }
  }
  let ordinal = 0;
  for (const win of document.querySelectorAll(TOOL_WINDOW_SELECTOR)) {
    if (!modals.isRegistered(win.id) || (!modals.isMinimized(win.id) && !visibleAppletRegion(win))) continue;
    const title = win.getAttribute('aria-label') || win.querySelector('.modal-title,.modal-header h2,.oc-applet-title')?.textContent.trim() || win.id;
    const detail = t('Window') + ' ' + (++ordinal);
    const restore = () => {
      if (!win.isConnected || document.getElementById(win.id) !== win || !modals.isRegistered(win.id) ||
          (!modals.isMinimized(win.id) && !visibleAppletRegion(win))) throw new Error(t('Window closed'));
      modals.restore(win.id);
    };
    result.push(row('Windows',win.id,title,restore,{detail,aliases:'switch restore reopen',hint:modals.isMinimized(win.id) ? t('Restore') : ''}));
    for (const tab of win.querySelectorAll('[role=tab][data-leaf-id]')) {
      const button = tab.querySelector('.copal-note-tab-label');
      if (available(button)) result.push(row('Tabs',win.id + ':' + tab.dataset.leafId,
        button.title || button.textContent.trim(), () => { restore(); invoke(button); },{detail:title + ' · ' + detail,aliases:'switch tab'}));
    }
    const picker = win.querySelector('.orb-pane-picker');
    if (picker) for (const option of picker.options) {
      result.push(row('Tabs',win.id + ':pane:' + option.value,option.text,() => {
        restore();
        if (!picker.isConnected || !picker.contains(option)) throw new Error(t('Window closed'));
        picker.value = option.value;
        picker.dispatchEvent(new Event('change',{bubbles:true}));
      },{detail:title + ' · ' + detail,aliases:'switch pane'}));
    }
  }
  return result;
}

function chatActions() {
  const live = new Set(Array.from(document.querySelectorAll('.session-star.processing'), node => node.dataset.sessionId));
  return sessions.getSessions().filter(s => !s.archived && !s.incognito && !s.is_incognito &&
    s.folder !== 'Assistant' && !/^(nobody|incognito)$/i.test(s.name?.trim())).map(s => {
    const running = live.has(String(s.id));
    return row('Chats',s.id,s.name || t('New Chat'),() => sessions.selectSession(s.id),{
      hint:running ? t('Running') : '', aliases:running ? 'running work active' : '',
      detail:[s.folder, s.model, s.updated_at, String(s.id).slice(-6)].filter(Boolean).join(' · '),
    });
  });
}

export function actions(origin, selectScope) {
  const rows = surfaceActions(origin);
  const apps = document.querySelectorAll('#sidebar-new-chat-btn, #sidebar .copal-sidebar-link, #sidebar [id^=tool-][id$="-btn"], #email-section-title');
  for (const button of apps) {
    if (!available(button)) continue;
    const id = button.id || button.dataset.copalLauncher || button.dataset.copalView;
    const label = button.textContent.trim() || button.title;
    if (!id || !label) continue;
    rows.push(row(['tool-help-btn','tool-instruction-manual-btn'].includes(id) ? 'Help' : 'Apps',id,label,() => invoke(button),{
      aliases:'open ' + id,remember:true,
    }));
  }
  rows.push(row('Apps','wiki',t('Wiki'),async () => (await import('./copal.js')).default.open('wiki'),{remember:true}));
  rows.push(row('Apps','settings',t('Settings'),() => settings.open(),{remember:true,aliases:'preferences'}));
  rows.push(row('Commands','workspace',t('Choose a workspace'),async () => (await import('./workspace.js')).openWorkspaceBrowser()));
  const choices = [['@','Search conversations'],['#','Search files'],[':','Change theme'],['~','Switch model'],['!','Workspaces']];
  for (const [prefix,label] of choices) {
    rows.push(row('Commands',prefix,t(label),() => selectScope(prefix),{
      arguments:prefix, hint:prefix, disabled:privateChat() && ['@','#','!'].includes(prefix) ? t('Nobody mode') : '',
    }));
  }
  if (!privateChat()) rows.push(...chatActions());
  for (const entry of settings.getCommandCatalogEntries()) {
    const {panel,field} = entry.destination || {};
    if (!panel || entry.availability !== 'available') continue;
    const label = entry.token.replace(/^settings /,'');
    rows.push(row('Settings',entry.identity,t(label[0].toUpperCase() + label.slice(1)),() => settings.open(panel,{field}),{
      aliases:[entry.token,...(entry.aliases || [])].join(' '), detail:t(entry.help || ''),
      disabled:entry.availability === 'available' ? '' : t(entry.reason || 'Unavailable'),remember:true,
    }));
  }
  for (const name of new Set([...Object.keys(THEMES),...Object.keys(getCustomThemes())])) {
    rows.push(row('Themes',name,name.replace(/[-_]/g,' '),() => applyTheme(name),{aliases:'theme ' + name}));
  }
  const modelButton = document.getElementById('model-picker-btn');
  if (available(modelButton)) for (const group of window.modelsModule?.getCachedItems() || []) {
    for (const model of catalogEntries(group)) {
      const label = model.displayName || model.mid;
      rows.push(row('Models',JSON.stringify([group.endpoint_id,model.mid,model.optionRouteId]),label,() => {
        // Route choice and reasoning effort remain with the real model picker.
        if (document.getElementById('model-picker-menu').classList.contains('hidden')) invoke(modelButton);
        const search = document.getElementById('model-picker-search');
        search.value = model.mid;
        search.dispatchEvent(new Event('input',{bubbles:true}));
        search.focus();
      },{aliases:model.mid,detail:[model.providerDisplayName, t('Choose in model picker')].filter(Boolean).join(' · ')}));
    }
  }
  return rows;
}

export async function remoteActions(kind, query, base, signal) {
  if (privateChat() || signal.aborted) return [];
  if (kind === 'Chats') {
    const response = await fetch(base + '/api/search?q=' + encodeURIComponent(query) + '&limit=20',{signal,cache:'no-store'});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const matches = await response.json();
    if (!Array.isArray(matches)) throw new Error(t('Invalid search response'));
    return matches.slice(0,20).map((item,index) => row('Chats','message:' + item.session_id + ':' + index,
      item.session_name || t('New Chat'),() => sessions.selectSession(item.session_id),{
        detail:[t(item.role === 'user' ? 'You' : 'AI'), item.content_snippet, item.timestamp].filter(Boolean).join(' · '),
      }));
  }
  const copalWorkspace = window.__odysseusGetActiveCopalContext?.()?.workspace || 'default';
  const workspaces = kind === 'Workspaces';
  const result = workspaces ? await filesFacadeClient.workspaces({signal}) :
    await filesFacadeClient.search(query,{limit:20, signal, copalWorkspace});
  const rows = [];
  for (const entry of result.entries || []) {
    const resource = workspaces ? entry.resource : entry;
    const ref = resource?.ref || resource?.resource_ref;
    if (!ref || resource?.provenance?.view === 'chats:active' || resource?.navigation_role === 'chat') continue;
    const name = entry.workspace?.name || resource.name;
    if (!name) continue;
    const identity = scope();
    rows.push(row(kind,ref,name,async () => {
      const files = await import('./files.js');
      const isCurrent = () => scope() === identity;
      if (isCurrent() && !await files.revealResource(ref,{isCurrent})) throw new Error(t('Could not reveal this file.'));
    },{detail:[resource.provider,resource.kind,resource.mime_type].filter(Boolean).join(' · '),
       disabled:workspaces && entry.availability !== 'available' ? t('Unavailable') : ''}));
  }
  return rows;
}
