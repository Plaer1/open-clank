import { navigationDrawer } from './navigationDrawer.js';
import { showDevices, hideDevices } from './devices.js';
import { uiIcon, setUiIconText, mountUiIcons } from './uiIcons.js';
import { approvalReview } from './operationExplanation.js';
// static/js/settings.js — Settings panel module (ES6)
// User-facing preferences: AI models, search, appearance

import uiModule from './ui.js';
import { resetMyAchievements, mountAchievementNotificationSettings } from './achievementClient.js';
import searchModule from './search.js';
import { makeWindowDraggable } from './windowDrag.js';
import { clearDockSide } from './modalSnap.js';
import { sortModelIds } from './modelSort.js';
import { providerLogo } from './providers.js';
import { mountLearningRoles } from './learningRoles.js';
import { catalogEntries } from './modelCatalog.js';
import { isAltGrEvent } from './platform.js';
import { bindMenuDismiss, registerMenuDismiss } from './escMenuStack.js';
import providerControl from './providerControl.js';
import { getWorkspaceId } from './workspace.js';
import { mountGeneralHexLibrary } from './generalHexLibrary.js';
import { mountLoggingSettings } from './loggingSettings.js';
import { mountNativeAgentSettings, agentSettingsCatalogEntries } from './nativeAgentSettings.js';
import { mountNativeSettingsReference, nativeReferenceCatalogEntries, nativeReferenceSearchTerms, focusNativeSettingsReference } from './nativeSettingsReferenceUI.js';
import { refreshReadyNativeCommands } from './nativeCatalogRefresh.js';
import { mountSkeletonKey } from './skeletonKey.js';
import { mountCodeIndexSettings } from './codeIndexSettings.js';
import { mountInstallerUpdate } from './installerUpdate.js';
import { mountWorkflowLimits } from './workflowLimits.js';
import { uiMessage } from './util/uiMessage.js';
import { mountRenderingSettings } from './graphics/renderingSettings.js';
import { mountBuddyAppearance } from './interactiveBuddy.js';
import { mountAnnotatorSettings } from './annotator.js';
import { clearBuddyDiagnostics, mountBuddyDiagnostics } from './buddyDiagnostics.js';
import { reasoningEffortOption, serializeReasoningEffortSelection } from './modelRequestOptions.js';

function refreshReadyNativeCatalog() {
  return refreshReadyNativeCommands({reloadSkills:false,changedEvent:'odysseus:mcp-changed',fetcher:checkedFetch});
}

let initialized = false;
let modalEl = null;
let installerUpdate = null;
let _authPolicy = { password_min_length: 8 };
let _fullAccessEligible = null;
let _copalModule = null;
let _copalAppearanceRefresh = null;
let _closeTimer = null;
let _closeEpoch = 0;
let _closeAnimationTarget = null;
let _closeAnimationHandler = null;

function cancelPendingSettingsClose() {
  ++_closeEpoch;
  if (_closeTimer !== null) { clearTimeout(_closeTimer); _closeTimer = null; }
  if (_closeAnimationTarget && _closeAnimationHandler) {
    _closeAnimationTarget.removeEventListener('animationend', _closeAnimationHandler);
  }
  _closeAnimationTarget = _closeAnimationHandler = null;
  return _closeEpoch;
}

function el(id) { return document.getElementById(id); }
function focusSettingsControl(control) {
  if (!control) return;
  for (let parent = control.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS') parent.open = true;
  }
  control.scrollIntoView({block:'center'});
  if (!control.matches(':disabled')) {
    control.focus();
    return;
  }
  const inherit = control.closest('.settings-row')?.querySelector('[data-native-inherit]:not(:disabled)');
  const destination = inherit || control.closest('section, [data-settings-panel]');
  if (!destination) return;
  if (!inherit) destination.tabIndex = -1;
  destination.focus({preventScroll:true});
}
function esc(s) { return uiModule.esc(s); }
let accountSettingsRead = null;
function readAccountSettings() {
  if (!accountSettingsRead) {
    accountSettingsRead = checkedFetch('/api/auth/settings', {credentials:'same-origin'})
      .then(response => response.json()).finally(() => { accountSettingsRead = null; });
  }
  return accountSettingsRead;
}
async function checkedFetch(input, init) {
  const response = await window.fetch(input, init);
  if (response.ok) return response;
  let detail = {};
  try { detail = await response.clone().json(); } catch (_) {}
  const message = detail.detail?.message || detail.detail || detail.error || `Request failed (${response.status})`;
  throw new Error(String(message));
}
function safeRasterDataUrl(raw) {
  const value = String(raw || '').trim();
  return /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(value) ? value : '';
}

/* ── Tab switching ── */
const SETTINGS_OWNERSHIP = Object.freeze({
  devices: { label: 'Devices', icon: 'computer', group: 'workspace', links: [['Pair a device', 'device-pair']], scope: 'per-user', api: '/api/devices/list', consumer: 'Gribble pairing, browser access and Android alarms' },
  services: { label: 'Provider/Model Management', icon: 'add', group: 'models', links: [['Connected models', 'settings-connected-models'], ['Web search', 'settings-web-search']], scope: 'per-user', api: '/api/v1/providers', consumer: 'provider connections, model routing and web search' },
  ai: { label: 'AI Defaults', icon: 'sliders', group: 'models', links: [['Chat model', 'set-defaultModelSelect'], ['Assistant name', 'default-persona-name'], ['Vibe Check', 'vibe-check-preferences'], ['Learning roles', 'learning-role-preferences']], scope: 'per-user', api: '/api/auth/settings', consumer: 'new sessions and auxiliary model dispatch' },
  'file-access': { label: 'Permissions', icon: 'shield', group: 'models', links: [['Agent review', 'settings-permission-review'], ['Operation approvals and resets', 'odysseus-permission-resets'], ['Desktop permissions', 'settings-desktop-permissions']], scope: 'shared-policy', api: '/api/file-policy/state + /api/file-policy/locations + /api/file-policy/people', consumer: 'Locations, People access, and separate agent approvals' },
  hexes: { label: 'Hexes', icon: 'hex', group: 'models', links: [['Workspace Hex review', 'workspace-hex-review']], scope: 'per-user', api: '/api/hexes', consumer: 'saved General defaults and the current Workspace contract' },
  memery: { label: 'Memery', icon: 'book', group: 'workspace', links: [['Import memory', 'settings-import-memory'], ['Recall in chat', 'settings-memery-recall']], scope: 'per-user', api: '/api/prefs/memery-settings', consumer: 'Memery recall and learning preferences' },
  integrations: { label: 'Integrations', icon: 'link', group: 'workspace', links: [['Import work', 'settings-import-work'], ['Email settings', 'set-email-open-library-settings']], scope: 'per-user', api: '/api/auth/integrations', consumer: 'Open Clank services and approved agent integrations' },
  history: { label: 'Lore History', icon: 'restore', group: 'workspace', scope: 'shared-policy', api: '/api/history/settings', consumer: 'Lore history usage and retention budgets' },
  tokenomics: { label: 'Tokenomics', icon: 'sliders', group: 'workspace', scope: 'per-user', api: '/api/auth/settings', consumer: 'structured tool result representation' },
  appearance: { label: 'Appearance', icon: 'hue', group: 'personal', scope: 'browser-local', api: 'localStorage', consumer: 'this browser' },
  buddy: { label: 'Buddy', icon: 'buddy', group: 'personal', links: [['Show buddy', 'settings-show-buddy']], scope: 'browser-local', api: 'localStorage', consumer: 'this account’s buddy visibility and look in this browser' },
  shortcuts: { label: 'Shortcuts', icon: 'keyboard', group: 'personal', scope: 'browser-local', api: 'localStorage', consumer: 'this browser' },
  reminders: { label: 'Reminders', icon: 'bell', group: 'personal', scope: 'per-user', api: '/api/auth/settings', consumer: 'reminder delivery' },
  account: { label: 'Account', icon: 'contact', group: 'support', scope: 'per-user', api: '/api/auth', consumer: 'current account lifecycle' },
  logging: { label: 'Logging', icon: 'activity', group: 'support', scope: 'per-user', api: '/api/logging/v1/policy', consumer: 'Open Clank capture, storage and display preferences' },
  help: { label: 'Help', icon: 'help', group: 'support', links: [['Installed build details', 'settings-installation-details']], scope: 'shared-content', api: '/api/copal/official/docs', consumer: 'Open Clank handbook and documentation' },
  advanced: { label: 'Advanced', icon: 'settings', group: 'support', links: [['Show FPS', 'settings-show-fps']], scope: 'per-user', api: '/api/copal/treehouse/achievements/reset', consumer: 'your achievement progress and unlocks' },
  tools: { label: 'Agent Tools', icon: 'agents', group: 'admin', scope: 'global-admin', api: '/api/settings', consumer: 'Open Clank effective tool policy' },
  users: { label: 'Users', icon: 'agents', group: 'admin', scope: 'global-admin', api: '/api/auth/users', consumer: 'account and capability policy' },
  system: { label: 'System', icon: 'computer', group: 'admin', scope: 'global-admin', api: '/api/admin', consumer: 'server lifecycle and diagnostics' },
});
const SETTINGS_SCOPE_CAPTIONS = Object.freeze({
  'per-user': 'Changes apply to this account.',
  'browser-local': 'Saved in this browser.',
  'shared-policy': 'Policy shared by all accounts.',
  'shared-content': 'Handbook shared by all accounts.',
  'global-admin': 'Administrator settings for all accounts.',
});

const ADMIN_MODULE_TABS = new Set(['integrations', 'tools', 'users', 'system']);
const ADMIN_ONLY_TABS = new Set(
  Object.entries(SETTINGS_OWNERSHIP)
    .filter(([, item]) => item.scope === 'global-admin' || item.admin)
    .map(([name]) => name),
);

/** Every settings panel id, including History and File Access. */
export const SETTINGS_PANEL_IDS = Object.freeze(Object.keys(SETTINGS_OWNERSHIP));

// Aliases so the finder and direct navigation accept either the panel id or a
// human name ("permissions" -> file-access, "theme" -> appearance).
const PANEL_ALIASES = Object.freeze({
  permissions: 'file-access', desktop: 'file-access', 'desktop permissions': 'file-access',
  'file access': 'file-access',
  fileaccess: 'file-access',
  filesystem: 'file-access',
  locations: 'file-access',
  'added-models':'services', search:'services', email:'integrations',
  'deep research':'ai', 'web search':'services',
  logs: 'logging',
  'advanced logging': 'logging',
  hex: 'hexes',
  'general hexes': 'hexes',
  lore: 'history',
  'lore history': 'history',
  backup: 'history',
  ...Object.fromEntries(['work-import', 'import-work', 'import work', 'import work & memories']
    .map(alias => [alias, {panel:'integrations', field:'settings-import-work'}])),
  ...Object.fromEntries(['memory-import', 'import-memory', 'import memory', 'import memories']
    .map(alias => [alias, {panel:'memery', field:'settings-import-memory'}])),
  'vibe-check': {panel:'ai', field:'vibe-check-preferences'},
  'vibe check': {panel:'ai', field:'vibe-check-preferences'},
  memory: 'memery',
  learning: 'memery',
  recall: 'memery',
  retention: 'history',
  'history usage': 'history',
  docs: 'help',
  documentation: 'help',
  handbook: 'help',
  theme: 'appearance',
  themes: 'appearance',
  models: 'services',
  providers: 'services',
  'added models': 'services',
  'model management': 'services',
  'add provider': 'services',
  persona: 'ai',
  agent: 'ai',
  agents: 'ai',
  'native settings': 'ai',
  'ai defaults': 'ai',
  mail: 'integrations',
  accounts: 'account',
  users: 'users',
  admin: 'system',
  system: 'system',
});

export function normalizeSettingsPanel(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return null;
  if (SETTINGS_OWNERSHIP[key]) return key;
  return PANEL_ALIASES[key]?.panel || PANEL_ALIASES[key] || null;
}

// Lazy activation runs once per panel per page load so finder, deep-link and
// nav clicks cannot double-init a panel's data hooks.
const _activatedPanels = new Set();
let memerySettingsRequest;
async function loadMemerySettings() {
  const form = modalEl.querySelector('[data-memery-preferences]');
  if (!form) return;
  window.memoryModule?.mountLearningSettings?.(modalEl.querySelector('[data-memery-learning-host]'));
  memerySettingsRequest?.abort();
  const controller = new AbortController();
  memerySettingsRequest = controller;
  const fieldset = form.querySelector('fieldset');
  const status = form.querySelector('[role="status"]');
  const { enabled, mode, memery_prompt_recall_enabled: automaticRecall,
    memery_prompt_recall_limit: recordLimit, memery_prompt_recall_chars: charLimit,
    memery_agent_search_enabled: agentSearch } = form.elements;
  fieldset.disabled = true;
  status.textContent = 'Loading preferences…';
  function describe() {
    mode.disabled = !enabled.checked;
    const inactive = !enabled.checked || mode.value === 'off';
    agentSearch.disabled = automaticRecall.disabled = inactive;
    recordLimit.disabled = charLimit.disabled = inactive || !automaticRecall.checked;
    const descriptions = {
      off: 'Automatic recall, capture and agent access to Memery are off.',
      manual: 'Review candidates before adding them to saved knowledge.',
      automatic: 'The agent can save knowledge when its tools and your permissions allow it.',
    };
    form.querySelector('[data-memery-help]').textContent = enabled.checked
      ? descriptions[mode.value]
      : 'Memery is disabled. Your saved records and learning mode are preserved.';
  }
  const endpoint = '/api/prefs/memery-settings';
  try {
    const response = await fetch(endpoint, { signal: controller.signal });
    if (!response.ok) throw Error();
    const prefs = await response.json();
    if (controller.signal.aborted) return;
    enabled.checked = prefs.enabled;
    mode.value = prefs.mode;
    automaticRecall.checked = prefs.memery_prompt_recall_enabled;
    agentSearch.checked = prefs.memery_agent_search_enabled;
    recordLimit.value = prefs.memery_prompt_recall_limit;
    charLimit.value = prefs.memery_prompt_recall_chars;
    describe();
    form.onchange = describe;
    form.onsubmit = async event => {
      event.preventDefault();
      fieldset.disabled = true;
      try {
        const { account_id, ...expected } = prefs;
        const result = await fetch(endpoint, { method: 'PUT', signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expected_account_id: account_id, expected, enabled: enabled.checked, mode: mode.value,
            memery_prompt_recall_enabled: automaticRecall.checked, memery_agent_search_enabled: agentSearch.checked,
            memery_prompt_recall_limit: recordLimit.valueAsNumber || expected.memery_prompt_recall_limit,
            memery_prompt_recall_chars: charLimit.valueAsNumber || expected.memery_prompt_recall_chars }) });
        if (result.status === 409) {
          status.textContent = 'Preferences changed. Reopen Memery settings to load them.';
          return;
        }
        if (!result.ok) throw Error();
        const saved = await result.json();
        if (controller.signal.aborted) return;
        Object.assign(prefs, saved);
        document.dispatchEvent(new CustomEvent('openclank:memery-preferences-saved', { detail: prefs }));
        status.textContent = 'Memery preferences saved.';
      } catch {
        if (!controller.signal.aborted) status.textContent = 'Could not save Memery preferences.';
      } finally {
        if (!controller.signal.aborted) fieldset.disabled = false;
      }
    };
    fieldset.disabled = false;
    status.textContent = '';
  } catch {
    if (!controller.signal.aborted) status.textContent = 'Memery preferences are unavailable.';
  }
}

const VIBE_EXAMPLES = {
  light: 'We can simplify this. What is the smallest useful step?',
  direct: 'The plan skips the hardest part. How will you handle it?',
  roast: 'The plan is a beautifully formatted list of guesses. Which one are we testing first?',
  relentless: 'You have four justifications and zero evidence. Pick a claim we can test now.',
};
let vibeSettingsSession;

function resetVibeCheckPreferences() {
  vibeSettingsSession?.controller.abort();
  vibeSettingsSession = null;
  const card = el('vibe-check-preferences');
  if (!card) return;
  card.querySelector('fieldset').disabled = true;
  for (const input of card.querySelectorAll('input')) input.checked = false;
  card.querySelector('select').value = 'roast';
  card.querySelector('[role="status"]').textContent = '';
  card.querySelector('[data-vibe-example]').textContent = '';
}

async function loadVibeCheckPreferences() {
  const card = el('vibe-check-preferences');
  const owner = document.body.dataset.accountId;
  if (!card || !owner || vibeSettingsSession?.owner === owner) return;
  resetVibeCheckPreferences();
  const controller = new AbortController();
  const { signal } = controller;
  vibeSettingsSession = { owner, controller };
  mountLearningRoles(card, owner, signal);

  const fieldset = card.querySelector('fieldset');
  const fields = [...card.querySelectorAll('[name^="vibe_check_"]')];
  const intensity = fieldset.querySelector('select');
  const status = card.querySelector('[role="status"]');
  const endpoint = field => '/api/prefs/' + field.name;
  const current = result => !signal.aborted && result.account_id === owner && document.body.dataset.accountId === owner;
  const install = (field, value) => {
    if (field.type === 'checkbox') field.checked = value === true;
    else field.value = Object.hasOwn(VIBE_EXAMPLES, value) ? value : 'roast';
  };
  const describe = () => {
    card.querySelector('[data-vibe-example]').textContent = VIBE_EXAMPLES[intensity.value];
  };
  const saved = new Map();
  status.textContent = 'Loading Vibe Check preferences…';
  try {
    const preferences = await Promise.all(fields.map(async field => {
      const response = await checkedFetch(endpoint(field), { cache:'no-store', signal });
      return response.json();
    }));
    if (!preferences.every(current)) {
      if (!signal.aborted) resetVibeCheckPreferences();
      return;
    }
    for (const [index, field] of fields.entries()) {
      const {value} = preferences[index];
      install(field, value);
      saved.set(field, value);
      field.onchange = async () => {
        if (signal.aborted || document.body.dataset.accountId !== owner) return;
        const value = field.type === 'checkbox' ? field.checked : field.value;
        fieldset.disabled = true;
        describe();
        try {
          const response = await checkedFetch(endpoint(field), {
            method:'PUT', signal, headers:{'Content-Type':'application/json'},
            body:JSON.stringify({value, expected_account_id:owner}),
          });
          const result = await response.json();
          if (!current(result)) {
            if (!signal.aborted) resetVibeCheckPreferences();
            return;
          }
          install(field, result.value);
          saved.set(field, result.value);
          document.dispatchEvent(new CustomEvent('openclank:vibe-check-preference-saved', {detail:result}));
          status.textContent = 'Vibe Check preference saved.';
        } catch {
          if (signal.aborted) return;
          install(field, saved.get(field));
          status.textContent = 'Could not save the Vibe Check preference.';
        } finally {
          if (!signal.aborted) {
            describe();
            fieldset.disabled = false;
          }
        }
      };
    }
    describe();
    fieldset.disabled = false;
    status.textContent = '';
  } catch {
    if (!signal.aborted) {
      controller.abort();
      vibeSettingsSession = null;
      status.textContent = 'Vibe Check preferences are unavailable.';
    }
  }
}
document.addEventListener('openclank:auth-context-changed', () => {
  resetWorkImport();
  resetVibeCheckPreferences();
  dismissSettingsFinder();
  syncAdminVisibility();
  if (modalEl && !modalEl.classList.contains('hidden') && !settingsShowCategories && settingsSelectedPanel === 'ai') {
    void loadVibeCheckPreferences();
  }
  memerySettingsRequest?.abort();
  const panel = modalEl?.querySelector('[data-settings-panel="memery"]');
  if (panel && !modalEl.classList.contains('hidden') && !settingsShowCategories &&
      !panel.classList.contains('hidden')) void loadMemerySettings();
});
function scrollToProviderSection(view) {
  modalEl.querySelector(`[data-provider-section="${view}"]`)?.scrollIntoView({block:'start'});
}
function resetWorkImport(exceptPanel) {
  for (const form of modalEl?.querySelectorAll('[data-work-import]') || []) {
    if (form.closest('[data-settings-panel]').dataset.settingsPanel !== exceptPanel) {
      form.dispatchEvent(new Event('work-import-reset'));
    }
  }
}
let settingsSelectedPanel = 'services';
function activatePanel(tab) {
  if (!tab || (ADMIN_ONLY_TABS.has(tab) && !window._isAdmin)) return;
  resetWorkImport(tab);
  settingsSelectedPanel = tab;
  settingsShowCategories = false;
  syncSettingsLayout();
  if (tab !== 'system') modalEl?.querySelector('[data-skeleton-key]')?.dispatchEvent(new Event('skeleton-reset'));
  if (tab === 'memery') {
    void loadMemerySettings();
    modalEl.querySelector('[data-open-memery-models]').onclick = () => {
      activatePanel('ai');
      const model = modalEl.querySelector('#set-memoryEpSelect');
      model?.scrollIntoView({ block: 'center' });
      model?.focus({ preventScroll: true });
    };
    modalEl.querySelector('[data-open-memery-backup]').onclick = () => {
      activatePanel('history');
      const control = modalEl.querySelector('[data-capture="memery_records"]');
      control?.scrollIntoView({ block: 'center' });
      if (control) window.OpenClankHistorySettings?.refreshAll().then(() => control.focus());
    };
  } else memerySettingsRequest?.abort();
  if (tab === 'history') modalEl.querySelector('[data-open-memery]').onclick = () => activatePanel('memery');
  if (tab !== 'logging') modalEl?.querySelector('[data-logging-settings]')?._storageHide?.();
  for (const button of modalEl.querySelectorAll('.settings-sidebar [data-settings-tab]')) {
    const active = button.dataset.settingsTab === tab;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  modalEl?.querySelectorAll('[data-settings-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.settingsPanel !== tab));
  if (tab === 'devices') showDevices();
  else hideDevices();
  const importForm = modalEl.querySelector(`[data-settings-panel="${tab}"] [data-work-import]`);
  if (importForm && !importForm.dataset.mounted) {
    void import('./harnessWorkImport.js').then(({mountWorkImport}) => {
      if (!modalEl.classList.contains('hidden') && settingsSelectedPanel === tab && !settingsShowCategories) {
        mountWorkImport(importForm, el('settings-import-form'));
      }
    });
  }
  if (tab === 'ai') void loadVibeCheckPreferences();
  document.body.classList.toggle('settings-appearance-open', tab === 'appearance');
  syncAppearanceOpacity(tab === 'appearance');
  if (tab === 'appearance') {
    mountRenderingSettings(modalEl?.querySelector('[data-graphical-rendering-settings]'));
  }
  const buddyPanel = modalEl?.querySelector('[data-settings-panel="buddy"]');
  if (tab === 'buddy') {
    mountBuddyAppearance(buddyPanel);
    if (window._isAdmin) mountBuddyDiagnostics(buddyPanel);
  } else clearBuddyDiagnostics(buddyPanel);
  if (tab === 'tools' && window._isAdmin) {
    mountWorkflowLimits(modalEl?.querySelector('[data-workflow-limits-host]'), uiMessage);
  }
  if (tab !== 'system' || !window._isAdmin) {
    installerUpdate?.dispose();
    installerUpdate = null;
  }
  if (tab === 'system') {
    if (window._isAdmin) {
      initAndroidSdkReadback();
      const updateHost = modalEl?.querySelector('[data-installer-update-host]');
      if (updateHost) installerUpdate ??= mountInstallerUpdate(updateHost);
      mountSkeletonKey(modalEl?.querySelector('[data-skeleton-key]'));
    }
    mountCodeIndexSettings(modalEl?.querySelector('[data-code-index-settings]'));
  }
  if (tab === 'logging') {
    const root = modalEl?.querySelector('[data-logging-settings]');
    if (root?.dataset.loggingMounted) { root._storageShow?.(); root.dispatchEvent(new Event('logging-settings-refresh')); }
    else mountLoggingSettings(root);
  }
  if (tab === 'hexes') {
    const root = modalEl?.querySelector('[data-general-hex-library]');
    if (root?.dataset.hexMounted) root.dispatchEvent(new Event('hex-refresh'));
    else mountGeneralHexLibrary(root);
  }
  if (tab === 'file-access') {
    void initDesktopSettings();
    void loadFileAccessSettings();
  }
  else cancelFileAccessRead();
  if (tab === 'advanced') {
    mountAnnotatorSettings(el('settings-annotator'));
    const achievementSettings = modalEl?.querySelector('[data-achievement-notification-settings]');
    mountAchievementNotificationSettings(achievementSettings);
    if (achievementSettings && !achievementSettings.parentElement.querySelector('[data-achievement-collection-link]')) {
      const gallery = document.createElement('button'); gallery.type = 'button'; gallery.className = 'copal-btn'; gallery.dataset.achievementCollectionLink = ''; gallery.textContent = 'Open achievement collection';
      gallery.onclick = async () => { const { openAppDestination } = await import('./copal/markdownRenderer.js'); const opened = await openAppDestination('clank://achievements', null, { sourceKind:'settings' }); if (opened?.ok !== false) close(); };
      achievementSettings.after(gallery);
    }
    const button = el('settings-reset-achievements');
    if (button && !button.dataset.bound) {
      button.dataset.bound = '1';
      button.onclick = async () => {
        if (!await uiModule.styledConfirm('Reset your account-wide achievement progress and unlocks? This clears achievement receipts and pending unlock notifications. Your courses, source activity history, and other accounts are preserved. Achievements can be earned again through new activity.', { title: 'Reset achievements', confirmText: 'Reset achievements', danger: true })) return;
        button.disabled = true;
        const status = el('settings-achievement-reset-status');
        try {
          await resetMyAchievements();
          if (status) status.textContent = 'Your achievement progress and unlocks have been reset.';
          uiModule.showToast('Achievements reset');
        } catch (error) { if (status) status.textContent = error.message; }
        finally { button.disabled = false; }
      };
    }
  }
  if (tab === 'services') void providerControl.load({view:'added-models'});
  if (tab === 'integrations') import('./channelSettings.js').then(m => m.mountChannelSettings(el('channel-settings-root'))).catch(() => {});
  if (tab === 'ai') activateAiSettings();
  if (_activatedPanels.has(tab)) return;
  _activatedPanels.add(tab);
  if (tab === 'appearance') syncCopalNotesSettings();

}

function applyControlOwnership(root) {
  const controls = root.matches?.('button, input, select, textarea')
    ? [root]
    : root.querySelectorAll?.('button, input, select, textarea') || [];
  for (const control of controls) {
    const panel = control.closest('[data-settings-panel]');
    if (!panel) continue;
    control.dataset.settingsScope ||= control.closest('.admin-only')
      ? 'global-admin'
      : panel.dataset.settingsScope;
  }
}

function applyOwnershipManifest() {
  for (const [tab, owner] of Object.entries(SETTINGS_OWNERSHIP)) {
    const nav = modalEl.querySelector(`[data-settings-tab="${tab}"]`);
    const panel = modalEl.querySelector(`[data-settings-panel="${tab}"]`);
    for (const node of [nav, panel]) {
      if (!node) continue;
      node.dataset.settingsScope = owner.scope;
      node.dataset.settingsApi = owner.api;
      node.dataset.settingsConsumer = owner.consumer;
      if (ADMIN_ONLY_TABS.has(tab)) node.classList.add('admin-only');
    }
    if (panel && !panel.querySelector(':scope > .settings-scope-label')) {
      const label = document.createElement('div');
      label.className = 'settings-scope-label';
      if (tab === 'file-access') label.textContent = 'Files and agent permissions';
      else if (tab === 'buddy') label.textContent = 'Saved for this account in this browser.';
      else label.textContent = SETTINGS_SCOPE_CAPTIONS[owner.scope];
      if (tab === 'file-access') label.style.textTransform = 'none';
      panel.prepend(label);
    }
    if (panel) applyControlOwnership(panel);
  }
}

function initHelpLinks() {
  const panel = modalEl.querySelector('[data-settings-panel="help"]');
  const release = document.createElement('section');
  release.className = 'admin-card';
  const heading = document.createElement('h2');
  heading.textContent = 'About this installation';
  const facts = document.createElement('div');
  facts.id = 'settings-installation-details';
  facts.tabIndex = -1;
  facts.setAttribute('role', 'status');
  facts.textContent = 'Reading installation details…';
  release.append(heading, facts);
  panel?.append(release);
  if (panel) {
    fetch('/api/version', { credentials: 'same-origin', cache: 'no-store' })
      .then(response => response.ok ? response.json() : Promise.reject(new Error('Version unavailable')))
      .then(data => {
        const engine = data.engine || {};
        const discovery = data.releaseDiscovery || {};
        const rows = [
          ['Open Clank', typeof data.version === 'string' ? data.version : 'Unavailable'],
          ['Managed engine', engine.state === 'verified' ? 'Verified' : 'Unavailable'],
          ['Engine version', typeof engine.version === 'string' ? engine.version : ''],
          ['Engine target', typeof engine.target === 'string' ? engine.target : ''],
          ['Engine source SHA-256', /^[a-f0-9]{64}$/i.test(engine.sourceSha256 || '') ? engine.sourceSha256 : ''],
          ['Release discovery', discovery.state === 'unavailable' && discovery.reason === 'publisher_feed_unconfigured'
            ? 'Publisher feed unavailable' : 'Unavailable'],
        ];
        facts.replaceChildren(...rows.filter(([, value]) => value).map(([label, value]) => {
          const row = document.createElement('p');
          row.textContent = `${label} · ${value}`;
          if (label.endsWith('SHA-256')) row.style.overflowWrap = 'anywhere';
          return row;
        }));
      }).catch(() => { facts.textContent = 'Installation details are unavailable.'; });
  }

  for (const [id, presentation] of [['settings-help-wiki', 'wiki'], ['settings-help-copal', 'copal']]) {
    el(id)?.addEventListener('click', async () => {
      const status = el('settings-help-status');
      if (status) status.textContent = 'Opening documentation…';
      try {
        const opened = await window.openClankHandbook?.({ presentation });
        if (!opened) throw new Error('The documentation is unavailable. Try again.');
        if (status) status.textContent = '';
        close();
      } catch (error) {
        if (status) status.textContent = error.message || 'Could not open the documentation.';
      }
    });
  }
}

const SETTINGS_GROUPS = [
  ['models', 'Models and agents'],
  ['workspace', 'Workspace and data'],
  ['personal', 'Personalization'],
  ['support', 'Account and support'],
  ['admin', 'Administration'],
];
const SETTINGS_VIEW_PREF = 'openclank.settings.wide-view';
let settingsWidth = 0;
let settingsShowCategories = false;
let settingsDrawer;
let settingsFinderOpen = false;
let unregisterSettingsFinder;

function settingsText(source) {
  return window.openClankI18n?.t(source) || source;
}

function availableSettings() {
  return Object.entries(SETTINGS_OWNERSHIP).filter(([tab]) => !ADMIN_ONLY_TABS.has(tab) || window._isAdmin);
}

function settingsNavButton(tab, label, icon, field) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'settings-nav-item';
  button.dataset.settingsTab = tab;
  button.dataset.settingsScope = SETTINGS_OWNERSHIP[tab].scope;
  if (field) button.dataset.settingsField = field;
  else if (tab === settingsSelectedPanel) {
    button.classList.add('active');
    button.setAttribute('aria-current', 'true');
  }
  if (icon) button.innerHTML = uiIcon(icon, 16);
  const text = document.createElement('span');
  text.textContent = label;
  button.append(text);
  return button;
}

function renderSettingsNavigation() {
  const rail = el('settings-sidebar');
  const categories = el('settings-categories');
  rail.querySelectorAll('.settings-nav-group').forEach(group => group.remove());
  categories.replaceChildren();
  for (const [group, label] of SETTINGS_GROUPS) {
    const tabs = availableSettings().filter(([, item]) => item.group === group);
    if (!tabs.length) continue;
    const listGroup = document.createElement('section');
    const tileGroup = document.createElement('section');
    const tiles = document.createElement('div');
    listGroup.className = 'settings-nav-group';
    tiles.className = 'settings-tiles';
    for (const section of [listGroup, tileGroup]) {
      const heading = document.createElement('h2');
      heading.textContent = label;
      section.append(heading);
    }
    for (const [tab, item] of tabs) {
      listGroup.append(settingsNavButton(tab, item.label, item.icon));
      const tile = document.createElement('div');
      tile.className = 'settings-tile';
      tile.append(settingsNavButton(tab, item.label, item.icon));
      for (const [title, field] of item.links || []) {
        tile.append(settingsNavButton(tab, title, null, field));
      }
      tiles.append(tile);
    }
    tileGroup.append(tiles);
    rail.append(listGroup);
    categories.append(tileGroup);
  }
}

function syncSettingsLayout() {
  if (!modalEl) return;
  const content = modalEl.querySelector('.settings-modal-content');
  const narrow = settingsWidth <= 620;
  const wide = settingsWidth >= 820;
  const categories = wide && settingsShowCategories;
  const panels = content.querySelector('.settings-panels');
  const viewToggle = content.querySelector('.settings-view-toggle');

  content.dataset.settingsLayout = narrow ? 'narrow' : 'list';
  settingsDrawer?.sync(narrow, categories);
  viewToggle.hidden = !wide;
  viewToggle.setAttribute('aria-pressed', String(categories));
  const viewLabel = categories ? 'List' : 'Categories';
  if (viewToggle.dataset.label !== viewLabel) {
    viewToggle.dataset.label = viewLabel;
    viewToggle.querySelector('span').textContent = viewLabel;
  }
  panels.hidden = categories;
  if (categories) hideDevices();
  el('settings-categories').hidden = !categories;
}

function dismissSettingsFinder() {
  unregisterSettingsFinder?.();
  unregisterSettingsFinder = null;
  settingsFinderOpen = false;
  const results = el('settings-search-results');
  if (results) results.hidden = true;
}

function initTabs() {
  const content = modalEl.querySelector('.settings-modal-content');
  const drawer = el('settings-sidebar');
  const menu = content.querySelector('.settings-navigation-toggle');

  settingsDrawer = navigationDrawer({
    menu, sidebar:drawer,
    backdrop:content.querySelector('.settings-drawer-backdrop'),
    panels:[el('settings-finder'), content.querySelector('.settings-panels')],
    beforeOpen:dismissSettingsFinder,
  });
  new ResizeObserver(([entry]) => {
    const width = entry.contentBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
    if (!width) return;
    settingsWidth = width;
    syncSettingsLayout();
  }).observe(content);
  for (const button of modalEl.querySelectorAll('[data-provider-view]')) {
    button.onclick = () => scrollToProviderSection(button.dataset.providerView);
  }
  modalEl.addEventListener('click', event => {
    const button = event.target.closest('[data-settings-tab]');
    if (button) open(button.dataset.settingsTab, { field: button.dataset.settingsField, focusPanel: true });
    else if (!event.target.closest('.settings-toolbar')) dismissSettingsFinder();
  });
  content.querySelector('.settings-view-toggle').onclick = () => {
    const categories = !settingsShowCategories;
    try { localStorage.setItem(SETTINGS_VIEW_PREF, categories ? 'categories' : 'list'); } catch {}
    if (!categories) activatePanel(settingsSelectedPanel);
    else {
      resetWorkImport();
      settingsShowCategories = true;
      document.body.classList.remove('settings-appearance-open');
      syncAppearanceOpacity(false);
      syncSettingsLayout();
    }
    dismissSettingsFinder();
  };
}
/* ── Settings finder ── */
function namedSettingsControls() {
  return [
    {panel:'advanced', field:'settings-show-fps', label:'Show FPS', aliases:['frame rate','performance'], help:'Show the frame rate of this tab', availability:'available'},
    {panel:'advanced', field:'advanced-export-theme', label:'Export current theme settings', aliases:['background','effects','theme JSON'],
      help:'Download the active theme and background controls', availability:'available'},
    ...(window._isAdmin ? [
      {panel:'services',field:'search-provider-btn',label:'Web search provider',aliases:['search provider','web search','search engine'],help:'Configure the search provider and fallbacks',availability:'available'},
      {panel:'ai',field:'set-researchSearch',label:'Deep Research',aliases:['research search','research limits'],help:'Configure Deep Research limits and search',availability:'available'},
    ] : []),
    {panel:'file-access',field:'set-desktopCaptureToggle',label:'Desktop permissions',aliases:['screen capture','screen recording','desktop control','desktop accessibility','desktop action log'],help:'Manage screen capture and assistant access to the desktop',availability:'available'},
    {panel:'integrations',field:'set-email-open-library-settings',label:'Email settings',aliases:['mail settings'],help:'Open Email settings',availability:'available'},
    {panel:'buddy', field:'settings-show-buddy', label:'Show buddy', aliases:['pet','interactive buddy','mascot'],
      help:'Show or hide your interactive buddy in Open Clank', availability:'available'},
    ...(el('settings-annotator')?.closest('[data-annotator-settings]')?.hidden === false
      ? [{panel:'advanced',field:'settings-annotator',label:'annotator',aliases:['feedback','annotation'],
          help:'Show the floating feedback button',availability:'available'}] : []),
    {panel:'account', field:'settings-full-access', label:'Full access', aliases:['owner access','permissions'],
      help: _fullAccessEligible === true ? 'Set the first-run owner’s optional account access' :
        _fullAccessEligible === false ? 'Available only to the recorded first-run owner' : 'Owner eligibility is loading',
      availability: _fullAccessEligible === false ? 'unavailable' : 'available'},
    {panel:'help', field:'settings-installation-details', label:'Installed build details', aliases:['about','version','engine'],
      help:'Read the local app version, managed engine verification and release availability', availability:'available'},
    {panel:'hexes', field:'workspace-hex-review', label:'Workspace Hex review', aliases:['hook','hooks','executable trust'],
      help:'Inspect the current workspace contract and executable trust',
      availability: getWorkspaceId() ? 'available' : 'unavailable'},
  ];
}

function initSettingsFinder() {
  const input = el('settings-finder');
  const results = el('settings-search-results');
  const search = () => {
    const query = input.value.trim().toLocaleLowerCase();
    if (!query) {
      dismissSettingsFinder();
      results.replaceChildren();
      return;
    }
    if (!unregisterSettingsFinder) {
      unregisterSettingsFinder = registerMenuDismiss(() => {
        input.focus();
        dismissSettingsFinder();
      });
    }
    settingsFinderOpen = Boolean(query);
    results.hidden = !settingsFinderOpen;
    results.replaceChildren();
    const controls = namedSettingsControls().filter(item => item.availability === 'available');
    for (const [tab, item] of availableSettings()) {
      const links = (item.links || []).map(([label, field]) => ({label, field, aliases: []}));
      const named = new Map(links.map(link => [link.field, link]));
      for (const control of controls.filter(control => control.panel === tab)) {
        named.set(control.field, control);
      }
      let match = false;
      const includes = terms => terms.some(term =>
        term.toLocaleLowerCase().includes(query) || settingsText(term).toLocaleLowerCase().includes(query));
      for (const {label, aliases, field} of named.values()) {
        if (!includes([label, ...aliases])) continue;
        results.append(settingsNavButton(tab, label, item.icon, field));
        match = true;
      }
      if (match) continue;
      const aliases = Object.keys(PANEL_ALIASES).filter(alias => normalizeSettingsPanel(alias) === tab);
      const panel = modalEl.querySelector(`[data-settings-panel="${tab}"]`);
      const fields = [...(panel?.querySelectorAll('[data-native-setting], [data-ui-key]') || [])]
        .filter(node => window._isAdmin || !node.closest('.admin-only, [data-settings-scope="global-admin"]'));
      const field = fields.find(node => includes([
        node.dataset.nativeSetting || node.dataset.uiKey,
        node.closest('.settings-row, label')?.textContent || '',
      ]));
      if (field || includes([tab, item.label, item.consumer, ...aliases])) {
        results.append(settingsNavButton(tab, item.label, item.icon, field?.dataset.nativeSetting || field?.dataset.uiKey));
      } else if (tab === 'ai' && window._isAdmin && includes([nativeReferenceSearchTerms()])) {
        results.append(settingsNavButton(tab, item.label, item.icon, 'reference:' + query));
      }
    }
    if (!results.childElementCount) {
      const empty = document.createElement('p');
      empty.textContent = 'No settings found.';
      results.append(empty);
    }
  };
  input.addEventListener('input', search);
  input.addEventListener('focus', search);
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (!settingsFinderOpen) search();
    const first = results.querySelector('button');
    if (event.key === 'Enter') first?.click();
    else first?.focus();
  });
}

/* ── Dragging ── */
function initDrag() {
  const header = modalEl.querySelector('.modal-header');
  const content = modalEl.querySelector('.settings-modal-content');
  if (!header || !content) return;
  // Skip interactive controls in the header (e.g. the opacity slider) so
  // grabbing them doesn't start a window-drag.
  makeWindowDraggable(modalEl, {
    content,
    header,
    skipSelector: 'button, input, select, .theme-opacity-wrap',
    enableDock: true,
  });
}

function resetWindowPlacement() {
  const content = modalEl && modalEl.querySelector('.settings-modal-content');
  if (!content) return;
  const hadLeft = modalEl.classList.contains('modal-left-docked');
  const hadRight = modalEl.classList.contains('modal-right-docked');
  modalEl.classList.remove('modal-left-docked', 'modal-right-docked');
  if (hadLeft) clearDockSide('left', modalEl);
  if (hadRight) clearDockSide('right', modalEl);
  if (content._leftDockNavObs) {
    try { content._leftDockNavObs.navObs && content._leftDockNavObs.navObs.disconnect(); } catch (_) {}
    try { window.removeEventListener('resize', content._leftDockNavObs.reanchor); } catch (_) {}
    delete content._leftDockNavObs;
  }
  delete content._preDockSnapshot;
  delete content._dockSide;
  delete content._dockSuspended;
  delete content.dataset._tilePreSnap;
  delete content.dataset._tileZone;
  [
    'position', 'left', 'top', 'right', 'bottom', 'margin', 'transform',
    'width', 'height', 'max-width', 'max-height', 'border-radius', 'transition',
  ].forEach(prop => content.style.removeProperty(prop));
}

/* ── Delegated link: close Settings + open the Prompt (characters) modal ── */
function initOpenPromptModalLink() {
  document.addEventListener('click', async (e) => {
    const link = e.target.closest('[data-open-prompt-modal]');
    if (!link) return;
    e.preventDefault();
    // Close settings first so the prompt modal isn't stacked on top.
    if (modalEl && !modalEl.classList.contains('hidden')) close();
    try {
      const m = await import('./presets.js');
      const fn = m.openCustomPresetModal || (m.default && m.default.openCustomPresetModal);
      if (typeof fn === 'function') fn();
    } catch (_) {
      const modal = document.getElementById('custom-preset-modal');
      if (modal) modal.classList.remove('hidden');
    }
    // Force the Persona tab (data-chartab="character") since the link's
    // whole purpose is editing personas — not landing on Inject by default.
    const personaTab = document.querySelector('#custom-preset-modal .preset-tab[data-chartab="character"]');
    if (personaTab) personaTab.click();
  });
}

/* ── Close on backdrop / X ── */
function initClose() {
  modalEl.querySelector('.close-btn').addEventListener('click', close);
  modalEl.addEventListener('mousedown', e => {
    if (uiModule.isTouchInsideModal()) return;
    if (e.target === modalEl) close();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !modalEl || modalEl.classList.contains('hidden')) return;
    if (settingsDrawer?.open || settingsFinderOpen) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (settingsDrawer?.open) settingsDrawer?.close();
      else {
        el('settings-finder').focus();
        dismissSettingsFinder();
      }
      return;
    }
    // Bail when a transient popover inside the modal is open — Esc should
    // dismiss just that, not the whole modal. Same-document listeners fire
    // in registration order regardless of capture/bubble, so the popover's
    // own handler can't pre-empt ours; we have to opt out here.
    const popoverOpen = modalEl.querySelector(
      '#adm-epLocalMoreMenu, #adm-epApiMoreMenu, #adm-provider-menu, #search-provider-menu, [data-popover-open="1"]'
    );
    if (popoverOpen && popoverOpen.style.display !== 'none' && !popoverOpen.classList.contains('hidden')) {
      return;
    }
    // If an integration edit/add form is open inside the modal, close
    // just that — don't dismiss the whole settings modal. (Pressing
    // ESC mid-edit and losing the modal was a fast-typing footgun.)
    const innerForm = modalEl.querySelector('#unified-intg-form, #set-email-accounts-form');
    if (innerForm && innerForm.style.display !== 'none' && innerForm.children.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      innerForm.style.display = 'none';
      innerForm.innerHTML = '';
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    close();
  });
}

/* ── Appearance-tab opacity slider ──
   Mirrors the Theme customizer's slider: fades the settings modal's
   background (and inner cards) via color-mix so the user can watch the
   rest of the UI react to toggles, while keeping text/controls crisp
   (no element opacity). Only shown/active on the Appearance tab. */
const _SETTINGS_PEEK = 55; // % opacity when the Peek toggle is on
function _applySettingsOpacity(on) {
  const content = modalEl && modalEl.querySelector('.settings-modal-content, .modal-content');
  if (!content) return;
  const cards = content.querySelectorAll('.admin-card');
  if (on) {
    const bgMix = `color-mix(in srgb, var(--bg) ${_SETTINGS_PEEK}%, transparent)`;
    const panelMix = `color-mix(in srgb, var(--panel) ${_SETTINGS_PEEK}%, transparent)`;
    content.style.setProperty('background', bgMix, 'important');
    content.style.setProperty('backdrop-filter', 'none', 'important');
    content.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
    cards.forEach(c => {
      c.style.setProperty('background', panelMix, 'important');
      c.style.setProperty('backdrop-filter', 'none', 'important');
      c.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
    });
  } else {
    content.style.removeProperty('background');
    content.style.removeProperty('backdrop-filter');
    content.style.removeProperty('-webkit-backdrop-filter');
    cards.forEach(c => {
      c.style.removeProperty('background');
      c.style.removeProperty('backdrop-filter');
      c.style.removeProperty('-webkit-backdrop-filter');
    });
  }
}

// Show/hide the Peek toggle for the Appearance tab and apply or clear the fade.
function syncAppearanceOpacity(active) {
  const toggle = el('settings-opacity-wrap');
  if (toggle) toggle.classList.toggle('hidden', !active);
  if (active) {
    _applySettingsOpacity(toggle ? toggle.classList.contains('active') : false);
  } else {
    _applySettingsOpacity(false); // clear the fade off the Appearance tab
  }
}

function initOpacityToggle() {
  const toggle = el('settings-opacity-wrap');
  if (!toggle || toggle.dataset.bound === '1') return;
  toggle.dataset.bound = '1';
  toggle.addEventListener('click', () => {
    const on = !toggle.classList.contains('active');
    toggle.classList.toggle('active', on);
    toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    _applySettingsOpacity(on);
  });
}

/* ═══════════════════════════════════════════
   AI TAB
   ═══════════════════════════════════════════ */

const _aiEndpointRefreshers = new Set();
let _aiEndpointRefreshInFlight = null;
let _modelEndpointSnapshot = null;
let _modelEndpointSnapshotAt = 0;
let _modelEndpointFetchInFlight = null;
let _ownerModelCatalogSnapshot = null;
let _ownerModelCatalogSnapshotAt = 0;
let _ownerModelCatalogFetchInFlight = null;
let _aiSettingsInitialized = false;

async function _fetchOwnerModelCatalog(options = {}) {
  const force = options.force === true;
  const fresh = _ownerModelCatalogSnapshot
    && (Date.now() - _ownerModelCatalogSnapshotAt) < 5000;
  if (!force && fresh) return _ownerModelCatalogSnapshot;
  if (_ownerModelCatalogFetchInFlight) return _ownerModelCatalogFetchInFlight;
  _ownerModelCatalogFetchInFlight = (async function() {
    const response = await checkedFetch('/api/models', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await response.json();
    _ownerModelCatalogSnapshot = data;
    _ownerModelCatalogSnapshotAt = Date.now();
    return data;
  })();
  try {
    return await _ownerModelCatalogFetchInFlight;
  } finally {
    _ownerModelCatalogFetchInFlight = null;
  }
}

async function _fetchModelEndpoints(options = {}) {
  const force = options.force === true;
  const fresh = _modelEndpointSnapshot && (Date.now() - _modelEndpointSnapshotAt) < 5000;
  if (!force && fresh) return _modelEndpointSnapshot;
  if (_modelEndpointFetchInFlight) return _modelEndpointFetchInFlight;
  _modelEndpointFetchInFlight = (async () => {
    // One DB-only projection includes both personal and received shared models.
    // This also avoids serializing every AI Defaults picker behind separate
    // connection and model requests.
    const items = (await _fetchOwnerModelCatalog({ force })).items || [];
    const snapshot = items.map(function(item) {
      const connectionRoutes = (item.catalog || []).filter(function(route) {
        return route.hidden !== true && route.entitled !== false && route.compatible !== false;
      }).map(function(route) {
        const selector = item.shared
          ? route.model_id
          : (route.provider_model_route_id || route.model_id);
        return {
          model_id: selector,
          provider_model_id: route.provider_model_id || route.model_id,
          display_name: route.display_name || route.model_id,
          capabilities: route.capabilities || {},
          operations: route.operations || [],
          hidden: false,
        };
      });
      return {
        id: item.endpoint_id,
        endpoint_id: item.endpoint_id,
        name: item.endpoint_name || item.endpoint_id,
        online: item.offline !== true,
        is_enabled: item.offline !== true,
        endpoint_kind: item.endpoint_kind,
        billing_lane: item.billing_lane,
        shared: item.shared === true,
        shared_by: item.shared_by || null,
        catalog: connectionRoutes,
        models: connectionRoutes.map(function(route) { return route.model_id; }),
      };
    }).filter(function(item) { return item.id && item.catalog.length; });
    _modelEndpointSnapshot = snapshot;
    _modelEndpointSnapshotAt = Date.now();
    return snapshot;
  })();
  try {
    return await _modelEndpointFetchInFlight;
  } finally {
    _modelEndpointFetchInFlight = null;
  }
}

function _endpointLabel(ep) {
  return ep.name + (ep.online ? '' : ' (offline)');
}

function _fillEndpointSelect(selectEl, endpoints, selected, keepBlank) {
  if (!selectEl) return;
  const previous = selected !== undefined ? selected : selectEl.value;
  const blankText = keepBlank && selectEl.options[0] && selectEl.options[0].value === ''
    ? selectEl.options[0].textContent
    : null;
  while (selectEl.options.length) selectEl.remove(0);
  if (blankText !== null) {
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = blankText;
    selectEl.appendChild(blank);
  }
  (endpoints || []).forEach(function(ep) {
    if (!ep.is_enabled) return;
    const opt = document.createElement('option');
    opt.value = ep.id;
    opt.textContent = _endpointLabel(ep);
    selectEl.appendChild(opt);
  });
  if (previous && Array.from(selectEl.options).some(function(o) { return o.value === previous; })) {
    selectEl.value = previous;
  } else if (blankText !== null) {
    selectEl.value = '';
  }
  _syncEndpointLogo(selectEl);
}

// Mirror the selected model's provider logo into a sibling <span id="<selectId>-logo">.
// Wires the change listener exactly once so we can call this every time the
// select is repopulated without piling on duplicate handlers.
function _syncModelLogo(selectEl) {
  if (!selectEl) return;
  const logoEl = document.getElementById(selectEl.id + '-logo');
  if (!logoEl) return;
  const apply = () => { logoEl.innerHTML = providerLogo(selectEl.value) || ''; };
  apply();
  if (!selectEl.dataset.logoSync) {
    selectEl.dataset.logoSync = '1';
    selectEl.addEventListener('change', apply);
  }
}

// Same idea but for endpoint dropdowns where the <option value="…">
// is an opaque endpoint UUID — fall back to the option's text label
// so providerLogo() can pattern-match (Anthropic, OpenAI, Ollama, …).
function _syncEndpointLogo(selectEl) {
  if (!selectEl) return;
  const logoEl = document.getElementById(selectEl.id + '-logo');
  if (!logoEl) return;
  const apply = () => {
    const opt = selectEl.options[selectEl.selectedIndex];
    const label = (opt && opt.textContent) || selectEl.value || '';
    logoEl.innerHTML = providerLogo(label) || '';
  };
  apply();
  if (!selectEl.dataset.epLogoSync) {
    selectEl.dataset.epLogoSync = '1';
    selectEl.addEventListener('change', apply);
  }
}

function _fillModelSelect(selectEl, models, selected, keepBlank) {
  if (!selectEl) return;
  const previous = selected !== undefined ? selected : selectEl.value;
  const blankText = keepBlank && selectEl.options[0] && selectEl.options[0].value === ''
    ? selectEl.options[0].textContent
    : null;
  while (selectEl.options.length) selectEl.remove(0);
  if (blankText !== null) {
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = blankText;
    selectEl.appendChild(blank);
  }
  const entries = new Map((models || []).map(function(m) {
    const mid = typeof m === 'string' ? m : (m.mid || m.model_id);
    const displayName = typeof m === 'string' ? m : (m.displayName || m.display_name || mid);
    return [mid, displayName];
  }).filter(function(entry) { return entry[0]; }));
  sortModelIds(Array.from(entries.keys())).forEach(function(m) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = entries.get(m) || String(m).split('/').pop();
    selectEl.appendChild(opt);
  });
  if (previous && Array.from(selectEl.options).some(function(o) { return o.value === previous; })) {
    selectEl.value = previous;
  } else if (blankText !== null) {
    selectEl.value = '';
  }
  _syncModelLogo(selectEl);
}

function _endpointCatalog(ep) {
  return ep ? catalogEntries(ep) : [];
}

function _registerAiEndpointRefresh(fn) {
  _aiEndpointRefreshers.add(fn);
}

// The same connection + model chooser the AI Defaults pickers use, for other panels (chat channels).
export const modelChooser = Object.freeze({
  fetchEndpoints: _fetchModelEndpoints, fillEndpoints: _fillEndpointSelect, fillModels: _fillModelSelect,
  catalog: _endpointCatalog, onRefresh: _registerAiEndpointRefresh,
});

export async function refreshAiModelEndpoints() {
  if (_aiEndpointRefreshInFlight) return _aiEndpointRefreshInFlight;
  _aiEndpointRefreshInFlight = (async function() {
    try {
      const endpoints = await _fetchModelEndpoints({ force: true });
      _aiEndpointRefreshers.forEach(function(fn) {
        try { fn(endpoints); } catch (e) { console.warn('[settings] endpoint refresh handler failed', e); }
      });
    } catch (e) {
      console.warn('[settings] failed to refresh model endpoints', e);
    } finally {
      _aiEndpointRefreshInFlight = null;
    }
  })();
  return _aiEndpointRefreshInFlight;
}

/* ── Persona manager (identity rulings R10/R11/R13) ──
   The DEFAULT persona is one synced identity: edits update chat defaults,
   the personal assistant, and the reminder voice together. Saved and
   built-in characters are managed from the same card; enabling one for a
   chat stays in the chat bar's persona modal. */
let _personasPanelWired = false;
let personaLoadedAccount = null;
let _personaState = { kind: 'default', id: null, defaultRecord: null, templates: [] };

async function loadDefaultPersonaPanel() {
  const selectEl = el('settings-persona-select');
  const nameEl = el('default-persona-name');
  const promptEl = el('default-persona-prompt');
  const statusEl = el('default-persona-status');
  const resetBtn = el('default-persona-reset');
  const deleteBtn = el('settings-persona-delete');
  if (!nameEl || !promptEl || !selectEl) return;

  function setStatus(text) {
    if (statusEl) {
      statusEl.textContent = text;
      if (text) setTimeout(() => { if (statusEl.textContent === text) statusEl.textContent = ''; }, 4000);
    }
  }

  async function fetchState() {
    const owner = document.body.dataset.accountId || '';
    const res = await checkedFetch('/api/presets/default-persona', { credentials: 'same-origin', cache: 'no-store' });
    const defaultRecord = await res.json();
    let templates;
    try {
      const tRes = await checkedFetch('/api/presets/templates', { credentials: 'same-origin', cache: 'no-store' });
      templates = tRes.ok ? await tRes.json() : [];
    } catch (e) { templates = []; }
    if (owner !== (document.body.dataset.accountId || '')) throw new Error('Account changed');
    _personaState.defaultRecord = defaultRecord;
    _personaState.templates = templates;
    personaLoadedAccount = owner;
  }

  async function builtinCharacters() {
    // Built-in characters ship in presets.js (single source, same list as
    // the chat-bar modal). Lazy import avoids a load-order cycle.
    const mod = await import('./presets.js');
    return (mod.PROMPT_TEMPLATES || []).filter(t => t.isCharacter);
  }

  async function renderSelect() {
    const builtins = await builtinCharacters();
    const savedNames = new Set(_personaState.templates.map(t => t.name));
    selectEl.innerHTML = '';
    const defOpt = document.createElement('option');
    defOpt.value = '__default__';
    defOpt.textContent = `Default (${(_personaState.defaultRecord || {}).name || 'Open Clank'})`;
    selectEl.appendChild(defOpt);
    if (_personaState.templates.length) {
      const group = document.createElement('optgroup');
      group.label = 'Saved';
      _personaState.templates.forEach(t => {
        const opt = document.createElement('option');
        opt.value = `tmpl:${t.id}`;
        opt.textContent = t.name;
        group.appendChild(opt);
      });
      selectEl.appendChild(group);
    }
    const visible = builtins.filter(t => !savedNames.has(t.name));
    if (visible.length) {
      const group = document.createElement('optgroup');
      group.label = 'Built-in';
      visible.forEach(t => {
        const opt = document.createElement('option');
        opt.value = `builtin:${t.id}`;
        opt.textContent = t.name;
        group.appendChild(opt);
      });
      selectEl.appendChild(group);
    }
  }

  async function showSelection(value) {
    if (!value || value === '__default__') {
      _personaState.kind = 'default'; _personaState.id = null;
      const record = _personaState.defaultRecord || {};
      nameEl.value = record.name || 'Open Clank';
      promptEl.value = record.system_prompt || '';
    } else if (value.startsWith('tmpl:')) {
      const template = _personaState.templates.find(t => `tmpl:${t.id}` === value);
      if (!template) return;
      _personaState.kind = 'template'; _personaState.id = template.id;
      nameEl.value = template.name; promptEl.value = template.system_prompt || '';
    } else if (value.startsWith('builtin:')) {
      const builtins = await builtinCharacters();
      const builtin = builtins.find(t => `builtin:${t.id}` === value);
      if (!builtin) return;
      _personaState.kind = 'builtin'; _personaState.id = builtin.id;
      nameEl.value = builtin.name; promptEl.value = builtin.prompt || '';
    }
    if (resetBtn) resetBtn.style.display = _personaState.kind === 'default' ? '' : 'none';
    if (deleteBtn) deleteBtn.style.display = _personaState.kind === 'template' ? '' : 'none';
  }

  function notifyTemplatesChanged() {
    window.dispatchEvent(new CustomEvent('user-templates-changed'));
  }

  async function saveCurrent() {
    const name = (nameEl.value || '').trim();
    const system_prompt = (promptEl.value || '').trim();
    if (!name || !system_prompt) { setStatus('Name and prompt are required'); return; }
    try {
      if (_personaState.kind === 'default') {
        const res = await checkedFetch('/api/presets/default-persona', {
          method: 'PUT', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, system_prompt }),
        });
        const out = await res.json();
        if (out && out.success) {
          _personaState.defaultRecord = { name: out.name, system_prompt: out.system_prompt, is_factory: false };
          setStatus('Saved — chat, assistant, and reminders updated');
          window.dispatchEvent(new CustomEvent('default-persona-changed', {
            detail: { name: out.name, system_prompt: out.system_prompt, is_factory: false },
          }));
          await renderSelect(); selectEl.value = '__default__';
        } else setStatus('Save failed');
        return;
      }
      // Template save — existing id for saved; a built-in edit becomes a
      // saved copy (built-ins stay immutable, same rule as the chat modal).
      const payload = {
        id: _personaState.kind === 'template' ? _personaState.id : '',
        name,
        system_prompt,
      };
      const existing = _personaState.kind === 'template'
        ? _personaState.templates.find(t => t.id === _personaState.id)
        : null;
      if (existing) {
        payload.temperature = existing.temperature ?? 1.0;
        payload.max_tokens = existing.max_tokens ?? 0;
      }
      const res = await checkedFetch('/api/presets/templates', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const out = await res.json();
      if (out && out.success) {
        setStatus(_personaState.kind === 'builtin' ? `Saved as new persona "${name}"` : 'Persona saved');
        await fetchState(); await renderSelect();
        const saved = _personaState.templates.find(t => t.name === name);
        if (saved) { selectEl.value = `tmpl:${saved.id}`; await showSelection(selectEl.value); }
        notifyTemplatesChanged();
      } else setStatus('Save failed');
    } catch (e) { setStatus('Save failed'); }
  }

  if (!_personasPanelWired) {
    _personasPanelWired = true;
    const bundleInput = el('persona-profile-knowledge');
    const profileFile = el('persona-profile-import');
    const review = el('persona-profile-review');
    const account = () => document.body.dataset.accountId || '';
    let profileRevision = 0, snapshots = [];
    const clearProfile = () => {
      profileRevision++;
      snapshots = [];
      if (review) review.hidden = true;
      if (profileFile) profileFile.value = '';
      if (bundleInput) bundleInput.value = '';
    };
    const accountChanged = () => {
      personaLoadedAccount = null;
      nameEl.value = '';
      promptEl.value = '';
      clearProfile();
    };
    window.addEventListener('openclank:auth-context-changed', accountChanged);
    document.addEventListener('openclank:auth-context-changed', accountChanged);
    selectEl.addEventListener('change', clearProfile);
    el('persona-profile-export')?.addEventListener('click', async () => {
      const owner = account(), revision = profileRevision;
      if (personaLoadedAccount !== owner) { setStatus('Reopen AI Defaults to load this account’s persona.'); return; }
      const persona = {name: nameEl.value, system_prompt: promptEl.value};
      const attachment = bundleInput?.files?.[0];
      try {
        const {exportProfile, MAX_PROFILE_BYTES} = await import('./personalityProfile.js');
        if (attachment && attachment.size > MAX_PROFILE_BYTES) throw new Error('The knowledge bundle is too large.');
        const bytes = await exportProfile(persona, attachment ? new Uint8Array(await attachment.arrayBuffer()) : null);
        if (owner !== account() || revision !== profileRevision) return;
        const url = URL.createObjectURL(new Blob([bytes], {type:'application/json'}));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'open-clank-personality-profile.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch { if (owner === account() && revision === profileRevision) setStatus('Check the persona fields and attached knowledge bundle.'); }
    });
    profileFile?.addEventListener('change', async () => {
      const file = profileFile.files[0], owner = account();
      clearProfile();
      const revision = profileRevision;
      if (!file || personaLoadedAccount !== owner) return;
      try {
        const {readProfile, MAX_PROFILE_BYTES} = await import('./personalityProfile.js');
        if (file.size > MAX_PROFILE_BYTES) throw new Error('Too large');
        const loaded = await readProfile(new Uint8Array(await file.arrayBuffer()));
        if (owner !== account() || revision !== profileRevision) return;
        selectEl.value = '__default__';
        await showSelection('__default__');
        if (owner !== account() || revision !== profileRevision) return;
        nameEl.value = loaded.persona.name;
        promptEl.value = loaded.persona.system_prompt;
        snapshots = loaded.snapshots;
        review.hidden = snapshots.length === 0;
        setStatus('Review the persona, then Save to make it your default.');
      } catch { if (owner === account() && revision === profileRevision) setStatus('Invalid personality profile or knowledge bundle.'); }
    });
    review?.addEventListener('click', async () => {
      const owner = account(), revision = profileRevision;
      const current = () => revision === profileRevision && owner === account() && review.isConnected;
      const {openKnowledgeSnapshotBundleImport} = await import('./knowledgeSnapshot.js');
      if (current() && snapshots.length) {
        openKnowledgeSnapshotBundleImport({current, reviewedFileItems:snapshots});
      }
    });

    selectEl.addEventListener('change', () => { showSelection(selectEl.value); });
    const saveBtn = el('default-persona-save');
    if (saveBtn) saveBtn.addEventListener('click', saveCurrent);
    const newBtn = el('settings-persona-new');
    if (newBtn) newBtn.addEventListener('click', () => {
      clearProfile();
      _personaState.kind = 'builtin'; _personaState.id = null; // saves create a template
      nameEl.value = ''; promptEl.value = '';
      if (resetBtn) resetBtn.style.display = 'none';
      if (deleteBtn) deleteBtn.style.display = 'none';
      nameEl.focus();
      setStatus('New persona — Save stores it under Saved');
    });
    if (deleteBtn) deleteBtn.addEventListener('click', async () => {
      if (_personaState.kind !== 'template' || !_personaState.id) return;
      try {
        const res = await checkedFetch(`/api/presets/templates/${_personaState.id}`, {
          method: 'DELETE', credentials: 'same-origin',
        });
        const out = await res.json();
        if (out && out.success) {
          setStatus('Persona deleted');
          await fetchState(); await renderSelect();
          selectEl.value = '__default__'; await showSelection('__default__');
          notifyTemplatesChanged();
        } else setStatus('Delete failed');
      } catch (e) { setStatus('Delete failed'); }
    });
    if (resetBtn) resetBtn.addEventListener('click', async () => {
      try {
        const res = await checkedFetch('/api/presets/default-persona/reset', {
          method: 'POST', credentials: 'same-origin',
        });
        const out = await res.json();
        if (out && out.success) {
          _personaState.defaultRecord = { name: out.name, system_prompt: out.system_prompt, is_factory: out.is_factory === true };
          nameEl.value = out.name; promptEl.value = out.system_prompt;
          setStatus('Factory default restored');
          window.dispatchEvent(new CustomEvent('default-persona-changed', {
            detail: { name: out.name, system_prompt: out.system_prompt, is_factory: out.is_factory === true },
          }));
          await renderSelect(); selectEl.value = '__default__';
        } else setStatus('Reset failed');
      } catch (e) { setStatus('Reset failed'); }
    });
  }

  try {
    await fetchState();
    await renderSelect();
    selectEl.value = '__default__';
    await showSelection('__default__');
  } catch (e) {
    setStatus('Could not load personas');
  }
}

/* ── Default Chat Model ── */
async function initDefaultChat() {
  const epSel = el('set-defaultEpSelect');
  const modelSel = el('set-defaultModelSelect');
  const msg = el('set-defaultChatMsg');
  let endpoints = [];

  function fillModels(model) {
    const endpoint = endpoints.find(item => item.id === epSel.value);
    _fillModelSelect(modelSel, _endpointCatalog(endpoint), model, false);
    if (_ownerModelCatalogSnapshot?.default_chat_unavailable && endpoint) {
      modelSel.prepend(new Option('Choose a replacement model', ''));
      modelSel.value = '';
    }
  }

  function render(next) {
    endpoints = next;
    const selected = _ownerModelCatalogSnapshot?.default_chat;
    const unavailable = _ownerModelCatalogSnapshot?.default_chat_unavailable;
    _fillEndpointSelect(epSel, endpoints, selected?.endpoint_id || epSel.value, false);
    if (unavailable) {
      epSel.prepend(new Option('Choose a replacement provider', ''));
      epSel.value = '';
    }
    fillModels(selected?.model || modelSel.value);
    epSel.disabled = !endpoints.length;
    modelSel.disabled = !epSel.value;
    msg.textContent = unavailable ? 'The saved chat model is unavailable. Choose a replacement model.'
      : endpoints.length ? '' : (_ownerModelCatalogSnapshot?.access_restricted
      ? 'Model access is restricted for this account.'
      : 'Connect a provider in Provider/Model Management.');
  }

  epSel.disabled = modelSel.disabled = true;
  msg.textContent = 'Loading models…';
  epSel.addEventListener('change', () => {
    fillModels('');
    modelSel.disabled = !epSel.value;
    void saveDefault();
  });
  modelSel.addEventListener('change', saveDefault);
  _registerAiEndpointRefresh(render);
  try {
    render(await _fetchModelEndpoints());
  } catch (error) {
    msg.textContent = error.message;
  }

  async function saveDefault() {
    if (!epSel.value || !modelSel.value) return;
    const selection = { endpoint_id: epSel.value, model: modelSel.value };
    try {
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ default_endpoint_id: selection.endpoint_id, default_model: selection.model })
      });
      if (_ownerModelCatalogSnapshot) {
        _ownerModelCatalogSnapshot.default_chat = selection;
        delete _ownerModelCatalogSnapshot.default_chat_unavailable;
      }
      render(endpoints);
      window.dispatchEvent(new CustomEvent('openclank:default-chat-changed', {
        detail: { endpointId: selection.endpoint_id, modelId: selection.model }
      }));
      msg.textContent = 'Saved';
      setTimeout(() => { if (msg.textContent === 'Saved') msg.textContent = ''; }, 2000);
    } catch (error) { msg.textContent = error.message; }
  }
}

/* ── Utility Model ── */
async function initUtilityModel() {
  var epSel = el('set-utilityEpSelect');
  var modelSel = el('set-utilityModelSelect');
  var msg = el('set-utilityChatMsg');
  var _endpoints = [];
  let savedEndpoint = '';
  let savedModel = '';
  if (epSel && epSel.options[0]) epSel.options[0].textContent = 'Same as chat';
  if (modelSel && modelSel.options[0]) modelSel.options[0].textContent = 'Same as chat';

  function refreshModels(selectedModel) {
    var epId = epSel.value;
    var ep = _endpoints.find(function(e) { return e.id === epId; });
    _fillModelSelect(modelSel, _endpointCatalog(ep), selectedModel, true);
  }

  function render(endpoints) {
    _endpoints = endpoints;
    _fillEndpointSelect(epSel, _endpoints, savedEndpoint, true);
    refreshModels(savedModel);
    msg.textContent = savedEndpoint && savedModel && (!epSel.value || !modelSel.value)
      ? 'The saved utility model is unavailable. Choose a replacement model.' : '';
  }

  try {
    var settings = await readAccountSettings();
    savedEndpoint = settings.utility_endpoint_id || '';
    savedModel = settings.utility_model || '';
    render(await _fetchModelEndpoints());
  } catch (e) { console.warn('Failed to load utility model settings', e); }

  // Persist whatever's currently selected. Empty endpoint or model → backend
  // transparently falls back to the chat model (mirrors the teacher panel:
  // no toggle, "—" means "unset, use chat").
  async function saveUtility() {
    const model = modelSel.value || '';
    const endpoint = model ? epSel.value : '';
    try {
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          utility_endpoint_id: endpoint,
          utility_model: model
        })
      });
      savedEndpoint = endpoint;
      savedModel = model;
      render(_endpoints);
      msg.textContent = 'Saved'; msg.style.color = 'var(--fg)';
      setTimeout(function() { msg.textContent = ''; }, 1500);
    } catch (e) { msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; }
  }

  epSel.addEventListener('change', function() {
    refreshModels('');
    if (!epSel.value) saveUtility();
  });
  modelSel.addEventListener('change', saveUtility);

  _registerAiEndpointRefresh(render);
}

/* ── Memory work-kind choices: configuration only, no job activation. ── */
async function initMemoryWorkKinds() {
  const rows = el('set-memoryWorkKindsRows');
  const status = el('set-memoryWorkKindsStatus');
  if (!rows || !status || rows.dataset.bound) return;
  rows.dataset.bound = '1';
  const kinds = [['interpretation','Interpretation'], ['synthesis','Synthesis'], ['skill_processing','Skill processing']];
  let generation = 0, authEpoch = 0, revision = 0, owner = null, catalogue = [], busy = false, loading = false, activeController = null;
  const controls = new Map();
  const scope = () => ({ generation, authEpoch, account: document.body?.dataset?.accountId || window.currentAccountId || '',
    session: window.sessionModule?.getCurrentSessionId?.() || '' });
  const current = (value) => rows.isConnected && value.generation === generation && value.authEpoch === authEpoch &&
    value.account === (document.body?.dataset?.accountId || window.currentAccountId || '') &&
    value.session === (window.sessionModule?.getCurrentSessionId?.() || '');
  const addOption = (select, value, label) => { const item = document.createElement('option'); item.value = value; item.textContent = label; select.append(item); };
  const routeKey = (item) => JSON.stringify([item.endpointID, item.modelID, item.optionRouteID]);
  for (const [kind, label] of kinds) {
    const row = document.createElement('div'); row.className = 'settings-row';
    const title = document.createElement('label'); title.className = 'settings-label'; title.textContent = label;
    const route = document.createElement('select'); route.className = 'settings-select'; route.setAttribute('aria-label', `${label} model`);
    const effort = document.createElement('select'); effort.className = 'settings-select'; effort.setAttribute('aria-label', `${label} thinking`);
    const save = document.createElement('button'); save.type = 'button'; save.textContent = 'Save';
    row.append(title, route, effort, save); rows.append(row);
    controls.set(kind, { route, effort, save, stored: null, dirty: false, draft: null });
    route.addEventListener('change', () => { const control = controls.get(kind); control.dirty = true; control.draft = null; renderEffort(kind); });
    effort.addEventListener('change', () => { const control = controls.get(kind); control.dirty = true; control.draft = null; });
    save.addEventListener('click', () => saveKind(kind));
  }
  function renderEffort(kind, value = '') {
    const control = controls.get(kind); const model = catalogue.find((item) => routeKey(item) === control.route.value);
    control.effort.replaceChildren();
    const descriptor = model ? reasoningEffortOption(model) : null;
    if (descriptor) for (const item of descriptor.values) addOption(control.effort, item, item);
    const unavailableDraft = !descriptor && control.dirty && value && !['default', 'inherit'].includes(value);
    if (unavailableDraft) addOption(control.effort, value, `${value} — unavailable`);
    control.effort.hidden = !descriptor && !unavailableDraft;
    control.effort.disabled = !descriptor || busy;
    control.effort.value = descriptor?.values.includes(value) || unavailableDraft ? value : (descriptor?.default ?? '');
  }
  function render(snapshot) {
    for (const control of controls.values()) {
      if (control.dirty && !control.draft) control.draft = { route: control.route.value, effort: control.effort.value };
    }
    revision = snapshot.revision; owner = snapshot.owner;
    const assignments = snapshot.document?.workKindAssignments || {};
    for (const [kind] of kinds) {
      const control = controls.get(kind); const stored = assignments[kind]?.selection ?? null; control.stored = stored;
      control.route.replaceChildren(); addOption(control.route, '', 'Unset — inherit initiating execution');
      for (const item of catalogue) addOption(control.route, routeKey(item), `${item.endpointLabel} — ${item.modelLabel}`);
      if (stored?.state === 'unavailable') { addOption(control.route, '__unavailable', 'Saved selection unavailable — refresh required'); control.route.value = '__unavailable'; }
      else if (stored?.state === 'available') {
        const match = catalogue.find((item) => item.endpointID === stored.endpointID && item.modelID === stored.modelID && item.optionRouteID === stored.optionRouteID && item.catalogRevision === stored.catalogRevision);
        if (match) control.route.value = routeKey(match);
        else { addOption(control.route, '__unavailable', 'Saved selection unavailable — refresh required'); control.route.value = '__unavailable'; }
      }
      if (control.dirty && control.draft) {
        if (![...control.route.options].some((item) => item.value === control.draft.route)) addOption(control.route, control.draft.route, 'Unsaved model unavailable — review choice');
        control.route.value = control.draft.route;
        renderEffort(kind, control.draft.effort);
      } else renderEffort(kind, stored?.options?.reasoning_effort);
      control.route.disabled = busy; control.save.disabled = busy;
    }
  }
  async function load(force = false, notice = '') {
    const retiredSave = activeController;
    if (retiredSave) { activeController = null; retiredSave.abort(); busy = false; }
    ++generation; const captured = scope(); loading = true;
    for (const item of controls.values()) { item.save.disabled = true; item.route.disabled = true; item.effort.disabled = true; }
    const refreshNotice = notice || (retiredSave ? 'Previous save may have completed. Refresh and review your choices.' : '');
    status.textContent = refreshNotice || 'Loading model choices…';
    try {
      const [modelData, response] = await Promise.all([_fetchOwnerModelCatalog({ force }), fetch('/api/prefs/memory-policy/preview', { credentials:'same-origin', cache:'no-store' })]);
      if (!response.ok) throw new Error('preview unavailable');
      const snapshot = await response.json(); if (!current(captured)) return;
      catalogue = (modelData.items || []).flatMap((item) => (item.catalog || []).filter((model) => model.hidden !== true && model.entitled !== false && model.compatible !== false && (model.operations || []).includes('chat.complete') && model.option_route_id && Number.isSafeInteger(model.catalog_revision)).map((model) => ({
        endpointID:item.endpoint_id, endpointLabel:item.endpoint_name || item.endpoint_id, modelID:model.provider_model_id || model.model_id,
        modelLabel:model.display_name || model.model_id, optionRouteID:model.option_route_id, optionRouteId:model.option_route_id,
        catalogRevision:model.catalog_revision, capabilities:model.capabilities || {},
      })));
      loading = false;
      render(snapshot); status.textContent = refreshNotice || ([...controls.values()].some((item) => item.dirty)
        ? 'Unsaved choices preserved. Review them before saving.' : 'Automatic processing is inactive; choices can be saved.');
    } catch { if (current(captured)) { loading = false; for (const item of controls.values()) { item.save.disabled = false; item.route.disabled = false; } for (const [name] of kinds) renderEffort(name, controls.get(name).effort.value); status.textContent = 'Model choices unavailable. Refresh and try again.'; } }
  }
  async function saveKind(kind) {
    if (busy || loading) return;
    const control = controls.get(kind); const model = catalogue.find((item) => routeKey(item) === control.route.value);
    if (control.route.value === '__unavailable' || (control.route.value && !model)) { status.textContent = 'Saved model unavailable. Choose a current model or unset it.'; return; }
    let selection = null;
    if (model) {
      const descriptor = reasoningEffortOption(model);
      let options = {};
      if (!descriptor && control.effort.value) { status.textContent = 'Thinking choice unavailable. Refresh and review it.'; return; }
      try { if (descriptor) options = serializeReasoningEffortSelection(model, control.effort.value).options; }
      catch { status.textContent = 'Thinking choice changed. Refresh and try again.'; return; }
      selection = { version:1, endpointID:model.endpointID, modelID:model.modelID, optionRouteID:model.optionRouteID, catalogRevision:model.catalogRevision, options };
    }
    busy = true; const captured = scope(); const controller = new AbortController(); activeController = controller;
    for (const item of controls.values()) { item.save.disabled = true; item.route.disabled = true; item.effort.disabled = true; }
    try {
      const check = await fetch('/api/prefs/memory-policy/preview', { credentials:'same-origin', cache:'no-store', signal:controller.signal });
      if (!check.ok) throw new Error('preview unavailable');
      const fresh = await check.json();
      if (!current(captured)) return;
      if (fresh.owner !== owner || fresh.revision !== revision) { status.textContent = 'Settings changed. Refresh and review your choice.'; return; }
      const response = await fetch(`/api/prefs/memory-policy/work-kind/${encodeURIComponent(kind)}`, { method:'PUT', credentials:'same-origin', signal:controller.signal, headers:{'Content-Type':'application/json'}, body:JSON.stringify({expected_revision:revision, expected_owner:owner, selection}) });
      if (!current(captured)) return;
      if (response.status === 409) { status.textContent = 'Settings changed. Refresh and review your choice.'; return; }
      if (!response.ok) { status.textContent = 'Model choice unavailable or stale. Refresh and review it.'; return; }
      const result = await response.json(); if (!current(captured) || result.owner !== owner) return;
      control.dirty = false; control.draft = null;
      render(result); status.textContent = [...controls.values()].some((item) => item.dirty)
        ? 'Saved. Other unsaved choices are preserved.' : 'Saved. Automatic processing remains inactive.';
    } catch { if (current(captured)) status.textContent = 'Could not save the model choice.'; }
    finally { if (activeController === controller) { activeController = null; busy = false; if (current(captured) && !loading) { for (const item of controls.values()) { item.save.disabled = false; item.route.disabled = false; } for (const [name] of kinds) renderEffort(name, controls.get(name).effort.value); } } }
  }
  const onAccountChange = () => {
    activeController?.abort(); activeController = null;
    authEpoch++; generation++; owner = null; catalogue = []; busy = false;
    for (const control of controls.values()) { control.dirty = false; control.draft = null; control.route.replaceChildren(); addOption(control.route, '', 'Unset — inherit initiating execution'); control.effort.replaceChildren(); control.effort.hidden = true; control.route.disabled = true; control.effort.disabled = true; control.save.disabled = true; }
    status.textContent = 'Account changed; unsaved choices were cleared.';
    if (rows.isConnected) void load(true, 'Account changed; unsaved choices were cleared.');
  };
  document.addEventListener('openclank:auth-context-changed', onAccountChange);
  window.addEventListener('openclank:auth-context-changed', onAccountChange);
  document.addEventListener('odysseus:session-selected', () => { if (rows.isConnected) void load(true); else { activeController?.abort(); activeController = null; busy = false; } });
  el('set-memoryWorkKindsRefresh')?.addEventListener('click', () => { void load(true); });
  _registerAiEndpointRefresh(() => { void load(true); });
  await load();
}

async function initMemoryRatings() {
  const root=el('set-memoryRatings'), visible=el('set-memoryRatingsVisible'), collect=el('set-memoryRatingsCollect');
  const save=el('set-memoryRatingsSave'), status=el('set-memoryRatingsStatus');
  if (!root || !visible || !collect || !save || !status || root.dataset.bound) return;
  root.dataset.bound='1'; let revision=null, owner=null, authEpoch=0, generation=0, busy=false;
  const account=()=>document.body?.dataset?.accountId || window.currentAccountId || '';
  const scope=()=>({account:account(),authEpoch,generation});
  const current=x=>root.isConnected && x.account && x.account===account() && x.authEpoch===authEpoch && x.generation===generation;
  const enable=value=>{visible.disabled=!value;collect.disabled=!value;save.disabled=!value;};
  async function load() {
    const ticket=scope(); enable(false); status.textContent='Checking rating availability…';
    try {
      const response=await fetch('/api/prefs/memory-policy/preview',{credentials:'same-origin',cache:'no-store'});
      if (!response.ok) throw new Error(); const snapshot=await response.json(); if (!current(ticket)) return;
      const doc=snapshot.document, accepted=['openclank.memory-policy.v2','openclank.memory-policy.v3'].includes(doc?.schema) ? doc.accepted_policy : doc;
      const ratings=snapshot.ratings || accepted?.policy?.ratings || snapshot.proposed_defaults?.ratings;
      if (!ratings || typeof ratings.visible!=='boolean' || typeof ratings.collection_enabled!=='boolean' || ratings.explicit_submission_only!==true) throw new Error();
      revision=snapshot.revision; owner=snapshot.owner; visible.checked=ratings.visible; collect.checked=ratings.collection_enabled;
      const ready=snapshot.capabilities?.consumers?.ratings===true; enable(ready);
      status.textContent=ready ? 'Manual ratings are available; collection and visibility are separate.' : 'Rating storage is unavailable for this profile.';
    } catch {if (current(ticket)) {revision=null;owner=null;enable(false);status.textContent='Rating settings are unavailable.';}}
  }
  save.addEventListener('click',async()=>{
    if (busy || revision===null || !owner) return;
    const ticket=scope(), priorRevision=revision, priorOwner=owner;
    const ratings={visible:visible.checked,collection_enabled:collect.checked,explicit_submission_only:true};
    busy=true;enable(false);status.textContent='Saving…';
    try {
      const response=await fetch('/api/prefs/memory-policy/ratings',{method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({expected_owner:priorOwner,expected_revision:priorRevision,ratings})});
      if (!current(ticket)) return;
      if (response.status===409) {status.textContent='Settings changed. Refresh and review your choices.';return;}
      if (!response.ok) throw new Error(); const result=await response.json(); if (!current(ticket) || result.owner!==priorOwner) return;
      revision=result.revision;status.textContent='Rating settings saved.';
      document.dispatchEvent(new CustomEvent('openclank:memory-policy-changed'));
    } catch {if (current(ticket)) status.textContent='Could not save rating settings.';}
    finally {busy=false;if (current(ticket)) enable(true);}
  });
  el('set-memoryRatingsRefresh')?.addEventListener('click',()=>{generation++;void load();});
  document.addEventListener('openclank:auth-context-changed',()=>{authEpoch++;generation++;revision=null;owner=null;enable(false);void load();});
  document.addEventListener('odysseus:session-selected',()=>{generation++;void load();});
  await load();
}

/* ── Memory Model ── */
async function initMemoryModel() {
  var epSel = el('set-memoryEpSelect');
  var modelSel = el('set-memoryModelSelect');
  var msg = el('set-memoryChatMsg');
  var _endpoints = [];
  let savedEndpoint = '';
  let savedModel = '';
  if (!epSel || !modelSel) return;
  void initMemoryWorkKinds();
  void initMemoryRatings();
  if (epSel.options[0]) epSel.options[0].textContent = 'Same as Utility';
  if (modelSel.options[0]) modelSel.options[0].textContent = 'Same as Utility';

  function refreshModels(selectedModel) {
    var ep = _endpoints.find(function(e) { return e.id === epSel.value; });
    _fillModelSelect(modelSel, _endpointCatalog(ep), selectedModel, true);
  }

  function render(endpoints) {
    _endpoints = endpoints;
    _fillEndpointSelect(epSel, _endpoints, savedEndpoint, true);
    refreshModels(savedModel);
    msg.textContent = savedEndpoint && savedModel && (!epSel.value || !modelSel.value)
      ? 'The saved memory model is unavailable. Choose a replacement model.' : '';
  }

  try {
    var settings = await readAccountSettings();
    savedEndpoint = settings.memory_endpoint_id || '';
    savedModel = settings.memory_model || '';
    render(await _fetchModelEndpoints());
  } catch (e) { console.warn('Failed to load memory model settings', e); }

  async function saveMemory() {
    const model = modelSel.value || '';
    const endpoint = model ? epSel.value : '';
    try {
      await checkedFetch('/api/auth/settings', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memory_endpoint_id: endpoint,
          memory_model: model,
        }),
      });
      savedEndpoint = endpoint;
      savedModel = model;
      render(_endpoints);
      msg.textContent = endpoint && model ? 'Saved' : 'Using Utility';
      msg.style.color = 'var(--fg)';
      setTimeout(function() { msg.textContent = ''; }, 1800);
    } catch (e) {
      msg.textContent = 'Failed to save';
      msg.style.color = 'var(--red)';
    }
  }

  epSel.addEventListener('change', function() {
    refreshModels('');
    if (!epSel.value) saveMemory();
  });
  modelSel.addEventListener('change', saveMemory);

  _registerAiEndpointRefresh(render);
}

/* ── Teacher Model ── */
// SOTA model called automatically when a self-hosted student model
// fails an agent-mode task. Stored as a single `teacher_model` string
// in the form `model@endpoint_name` so the backend's _resolve_model
// can dispatch directly. Master toggle is the separate
// `teacher_enabled` flag so the user can pause the feature without
// losing their endpoint+model selection.
async function initTeacherModel() {
  var enabledToggle = el('set-teacherEnabledToggle');
  var epSel = el('set-teacherEpSelect');
  var modelSel = el('set-teacherModelSelect');
  var msg = el('set-teacherChatMsg');
  if (!epSel || !modelSel) return;
  var _endpoints = [];

  try {
    _endpoints = await _fetchModelEndpoints();
    _fillEndpointSelect(epSel, _endpoints, epSel.value, true);
  } catch (e) { console.warn('Failed to load endpoints for teacher model', e); }

  function refreshModels(selectedModel) {
    var epId = epSel.value;
    var ep = _endpoints.find(function(e) { return e.id === epId; });
    _fillModelSelect(modelSel, _endpointCatalog(ep), selectedModel, true);
  }

  // Disable / enable the endpoint+model dropdowns based on the
  // master switch. Greys them out so users see at a glance that the
  // selection is dormant.
  function syncEnabled() {
    var off = enabledToggle ? !enabledToggle.checked : true;
    // Dim the card when off as a "dormant" cue, but keep the endpoint+model
    // dropdowns INTERACTIVE — the toggle gates whether escalation runs, not
    // whether you can configure it. (Previously the config was inert when off,
    // so users couldn't pick an endpoint until they'd already enabled it.)
    var card = enabledToggle ? enabledToggle.closest('.admin-card') : null;
    if (card) card.style.opacity = off ? '0.7' : '';
    var wrap = card ? card.querySelector('.settings-col') : null;
    if (wrap) wrap.style.pointerEvents = '';
    epSel.disabled = false;
    modelSel.disabled = false;
  }

  try {
    var settings = await readAccountSettings();
    if (enabledToggle) enabledToggle.checked = !!settings.teacher_enabled;
    // teacher_model is stored as "model@endpoint_name". Split on the
    // LAST `@` so model ids that contain @ aren't mangled.
    var spec = settings.teacher_model || '';
    var savedModel = spec;
    var savedEpName = '';
    var at = spec.lastIndexOf('@');
    if (at >= 0) {
      savedModel = spec.slice(0, at);
      savedEpName = spec.slice(at + 1);
    }
    if (savedEpName) {
      var match = _endpoints.find(function(ep) {
        return ep.name && ep.name.toLowerCase().indexOf(savedEpName.toLowerCase()) >= 0;
      });
      if (match) epSel.value = match.id;
    }
    refreshModels(savedModel);
    syncEnabled();
  } catch (e) { console.warn('Failed to load teacher model settings', e); }

  async function saveTeacher() {
    try {
      var spec = '';
      if (epSel.value && modelSel.value) {
        var ep = _endpoints.find(function(e) { return e.id === epSel.value; });
        spec = ep ? (modelSel.value + '@' + ep.name) : modelSel.value;
      }
      var enabled = enabledToggle ? !!enabledToggle.checked : false;
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teacher_enabled: enabled, teacher_model: spec })
      });
      msg.textContent = enabled ? (spec ? 'Saved' : 'Pick an endpoint + model') : 'Disabled';
      msg.style.color = enabled && !spec ? 'var(--red)' : 'var(--fg)';
      setTimeout(function() { msg.textContent = ''; }, 2000);
    } catch (e) { msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; }
  }

  if (enabledToggle) {
    enabledToggle.addEventListener('change', function() {
      syncEnabled();
      saveTeacher();
    });
  }
  epSel.addEventListener('change', function() { refreshModels(''); saveTeacher(); });
  modelSel.addEventListener('change', saveTeacher);

  _registerAiEndpointRefresh(function(endpoints) {
    _endpoints = endpoints;
    _fillEndpointSelect(epSel, _endpoints, epSel.value, true);
    refreshModels(modelSel.value);
  });
}

/* ── Image Generation ── */
async function initImageSettings() {
  const modelSel = el('set-imgModelSelect');
  const qualSel = el('set-imgQualitySelect');
  const msg = el('set-imgSettingsMsg');
  const enabledToggle = el('set-imgEnabledToggle');
  const configWrap = modelSel ? modelSel.closest('div[style*="flex-direction"]') : null;
  try {
    const modelsData = await _fetchOwnerModelCatalog();
    // Inpaint-compat allowlist — image gen here is scoped to inpainting only,
    // so DALL-E / GPT-Image-1 (no inpaint API) are excluded. Currently:
    //   - any model with 'inpaint' in the id
    //   - Stable Diffusion 3.5 Medium (inpaint via diffusers pipeline)
    const _isInpaintModel = (mid) => {
      const lower = String(mid || '').toLowerCase();
      return lower.includes('inpaint')
        || lower.includes('3.5-medium')
        || lower.includes('3-5-medium')
        || lower.includes('sd-3.5-med');
    };
    const imageModels = [];
    (modelsData.items || []).forEach(item => {
      catalogEntries(item).forEach(entry => {
        const mid = entry.mid;
        if (_isInpaintModel(mid)) imageModels.push(mid);
      });
    });
    sortModelIds([...new Set(imageModels)]).forEach(mid => { const opt = document.createElement('option'); opt.value = mid; opt.textContent = mid; modelSel.appendChild(opt); });
    // Hardcoded fallbacks shown as "(not detected)" so users know what to
    // download/serve to enable inpaint here.
    ['stable-diffusion-3.5-medium', 'stable-diffusion-inpainting'].forEach(mid => {
      if (!imageModels.includes(mid)) { const opt = document.createElement('option'); opt.value = mid; opt.textContent = mid + ' (not detected)'; modelSel.appendChild(opt); }
    });
  } catch (e) { console.warn('Failed to load models for image settings', e); }
  try {
    const settings = await readAccountSettings();
    if (settings.image_model) modelSel.value = settings.image_model;
    if (settings.image_quality) qualSel.value = settings.image_quality;
    if (enabledToggle) enabledToggle.checked = settings.image_gen_enabled === true;
  } catch (e) { console.warn('Failed to load settings', e); }

  function syncImgDisabled() {
    var off = enabledToggle && !enabledToggle.checked;
    var card = enabledToggle ? enabledToggle.closest('.admin-card') : null;
    if (card) card.style.opacity = off ? '0.45' : '';
    if (configWrap) configWrap.style.pointerEvents = off ? 'none' : '';
  }
  syncImgDisabled();

  async function saveSettings() {
    try {
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_gen_enabled: enabledToggle ? enabledToggle.checked : false, image_model: modelSel.value, image_quality: qualSel.value }) });
      if (!res.ok) throw new Error(await res.text().catch(() => `HTTP ${res.status}`));
      msg.textContent = 'Saved'; msg.style.color = 'var(--fg)'; setTimeout(() => { msg.textContent = ''; }, 2000);
    } catch (e) { msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; }
  }
  modelSel.addEventListener('change', saveSettings);
  qualSel.addEventListener('change', saveSettings);
  if (enabledToggle) enabledToggle.addEventListener('change', function() { syncImgDisabled(); saveSettings(); });
}

/* ── Desktop capture / control ── */
// Control, capture and accessibility reading are independent opt-ins: none of them disables another.
export function desktopControlDisabled() { return false; }

function initAndroidSdkReadback() {
  const desktopCard = el('settings-android-sdk');
  if (desktopCard && !desktopCard.querySelector('[data-android-sdk-readback]')) {
    const section = document.createElement('section');
    section.dataset.androidSdkReadback = '';
    const heading = document.createElement('h2');
    heading.textContent = 'Android development tools';
    const check = document.createElement('button');
    check.type = 'button';
    check.className = 'admin-btn-sm';
    check.textContent = 'Check SDK on this host';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    const help = document.createElement('p');
    help.className = 'admin-toggle-sub';
    help.textContent = 'Use Android Studio’s SDK Manager on the host to install Android SDK Platform-Tools and Android Emulator. The app can read the host’s ANDROID_HOME or standard SDK location. Device and emulator status are unavailable here.';
    section.append(heading, check, status, help);
    desktopCard.append(section);
    document.addEventListener('openclank:auth-context-changed', () => {
      status.textContent = '';
      check.disabled = false;
    });
    check.addEventListener('click', async () => {
      const account = document.body.dataset.accountId;
      if (!account) { status.textContent = 'Sign in to read host SDK status.'; return; }
      check.disabled = true;
      status.textContent = 'Reading Android SDK files…';
      try {
        const response = await checkedFetch('/api/desktop-control/android-sdk', { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) throw new Error();
        const value = await response.json();
        if (!section.isConnected || document.body.dataset.accountId !== account) return;
        const label = token => ({ located: 'Found', missing: 'Missing', unavailable: 'Unavailable' })[token] || 'Unavailable';
        const sdk = label(value?.sdk?.state);
        const message = value?.sdk?.reason === 'configured_roots_disagree' ? ' The configured SDK locations differ.' : '';
        status.textContent = `Android SDK: ${sdk}. Platform-Tools: ${label(value?.platformTools)}. Emulator: ${label(value?.emulator)}.${message}`;
      } catch (_) {
        if (section.isConnected && document.body.dataset.accountId === account) status.textContent = 'Android SDK status is unavailable.';
      } finally {
        if (section.isConnected && document.body.dataset.accountId === account) check.disabled = false;
      }
    });
  }
}

function initDisplayIsolationReadback(card) {
  if (!card || card.querySelector('[data-display-isolation-readback]')) return;
  const section = document.createElement('section');
  section.className = 'admin-only';
  section.dataset.displayIsolationReadback = '';
  const check = document.createElement('button');
  check.type = 'button';
  check.className = 'admin-btn-sm';
  check.textContent = 'Check desktop isolation';
  const status = document.createElement('p');
  status.className = 'admin-toggle-sub';
  status.setAttribute('role', 'status');
  section.append(check, status);
  card.append(section);

  const reasons = {
    virtual_display_lifecycle_unverified: 'The macOS virtual display lifecycle has not been qualified.',
    gamescope_missing: 'Gamescope is unavailable on this host.',
    xwayland_missing: 'Xwayland is required for Gamescope input and capture.',
    nested_worker_unavailable: 'This build does not include the Gamescope worker.',
    nested_launch_required: 'Gamescope and Xwayland were found. The isolated app session needs a launch check.',
  };
  let gamescopeMounted = false;
  let generation = 0;
  document.addEventListener('openclank:auth-context-changed', () => {
    generation++;
    status.textContent = '';
    check.disabled = false;
  });
  check.addEventListener('click', async () => {
    const account = document.body.dataset.accountId;
    if (!account || !window._isAdmin) return;
    const request = ++generation;
    const current = () => section.isConnected && request === generation
      && document.body.dataset.accountId === account && window._isAdmin;
    check.disabled = true;
    status.textContent = 'Checking desktop isolation…';
    try {
      const response = await checkedFetch('/api/desktop-control/display-isolation', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error();
      const { mac_virtual_display: mac, gamescope } = await response.json();
      if (!current()) return;
      const reason = mac.reason === 'unsupported_platform' ? gamescope.reason : mac.reason;
      status.textContent = Object.hasOwn(reasons, reason) ? reasons[reason] : 'Desktop isolation is unavailable on this host.';
      if (reason === 'nested_launch_required' && !gamescopeMounted) {
        const { mountGamescopePanel } = await import('./gamescopePanel.js');
        if (current() && !gamescopeMounted) {
          mountGamescopePanel(section, checkedFetch);
          gamescopeMounted = true;
        }
      }
    } catch (_) {
      if (current()) status.textContent = 'Desktop isolation status is unavailable.';
    } finally {
      if (current()) check.disabled = false;
    }
  });
}
async function initDesktopSettings() {
  const capture = el('set-desktopCaptureToggle');
  const control = el('set-desktopControlToggle');
  const hint = el('set-desktopControlHint');
  const msg = el('set-desktopSettingsMsg');
  if (!capture || !control || capture.dataset.bound) return;
  capture.dataset.bound = 'true';
  initDisplayIsolationReadback(el('settings-desktop-permissions'));
  // Control no longer needs capture; correct the static sentence, and add the accessibility opt-in row beside it.
  const row = control.closest('label') && control.closest('label').parentElement;
  let access = el('set-desktopAccessibilityToggle');
  if (!access && row) {
    const copy = row.cloneNode(true);
    copy.querySelectorAll('[id]').forEach(function(n) { n.removeAttribute('id'); });
    const input = copy.querySelector('input');
    input.id = 'set-desktopAccessibilityToggle'; input.checked = false;
    const label = copy.querySelector('.settings-label');
    label.setAttribute('for', 'set-desktopAccessibilityToggle'); label.textContent = 'Allow the assistant to read application windows (experimental)';
    const text = copy.querySelectorAll('.admin-toggle-sub');
    text[0].textContent = 'Off by default. An application window\'s element tree can reveal names, text you typed and other content visible in that window, such as messages, document text or account details. Secret-looking values are hidden, but that filter is not a guarantee. When off, the assistant must ask before each read. When on, your review rules still apply.';
    for (let i = 1; i < text.length; i++) text[i].remove();
    row.parentElement.insertBefore(copy, row.nextSibling);
    access = input;
  }
  // Actions-only log: one plain line per action, Off by default; the person can read and clear it here.
  let logToggle = el('set-desktopActionLogToggle');
  const accessRow = access && access.closest('label') && access.closest('label').parentElement;
  if (!logToggle && accessRow) {
    const copy = accessRow.cloneNode(true);
    copy.querySelectorAll('[id]').forEach(function(n) { n.removeAttribute('id'); });
    const input = copy.querySelector('input');
    input.id = 'set-desktopActionLogToggle'; input.checked = false;
    const label = copy.querySelector('.settings-label');
    label.setAttribute('for', 'set-desktopActionLogToggle'); label.textContent = 'Keep a text log of what the assistant did on the desktop';
    const text = copy.querySelectorAll('.admin-toggle-sub');
    text[0].textContent = 'Off by default. Writes one plain line per action: time, action, application, element type and result. It never contains typed text, screenshots or clipboard content. Nothing is written while this is off.';
    for (let i = 1; i < text.length; i++) text[i].remove();
    const link = document.createElement('a');
    link.href = '#'; link.textContent = 'Show action log'; link.style.cssText = 'font-size:12px;display:inline-block;margin-top:4px;';
    const clear = document.createElement('a');
    clear.href = '#'; clear.textContent = 'Clear'; clear.style.cssText = 'font-size:12px;display:none;margin:4px 0 0 12px;';
    const out = document.createElement('pre');
    out.style.cssText = 'display:none;font-size:11px;max-height:200px;overflow:auto;white-space:pre-wrap;margin:6px 0 0;';
    text[0].parentElement.append(link, clear, out);
    async function showLog() {
      try {
        const r = await checkedFetch('/api/desktop-control/actions', { credentials: 'same-origin' });
        const body = await r.json();
        out.textContent = body.lines.length ? body.lines.join('\n') : 'The log is empty.';
      } catch (e) { out.textContent = 'Could not read the log.'; }
      out.style.display = ''; clear.style.display = '';
    }
    link.addEventListener('click', function(ev) { ev.preventDefault(); showLog(); });
    clear.addEventListener('click', async function(ev) {
      ev.preventDefault();
      try { await checkedFetch('/api/desktop-control/actions', { method: 'DELETE', credentials: 'same-origin' }); } catch (e) { /* shown below */ }
      showLog();
    });
    accessRow.parentElement.insertBefore(copy, accessRow.nextSibling);
    logToggle = input;
  }
  // Offering control-session recording is independent of capture, input and action logging.
  let recordingToggle = el('set-desktopControlRecordingToggle');
  const recordingAnchor = logToggle && logToggle.closest('label') && logToggle.closest('label').parentElement;
  if (!recordingToggle && recordingAnchor) {
    const copy = recordingAnchor.cloneNode(true);
    copy.querySelectorAll('[id]').forEach(function(n) { n.removeAttribute('id'); });
    copy.querySelectorAll('a, pre').forEach(function(n) { n.remove(); });
    const input = copy.querySelector('input');
    input.id = 'set-desktopControlRecordingToggle'; input.checked = false;
    const label = copy.querySelector('.settings-label');
    label.setAttribute('for', input.id); label.textContent = 'Allow offering a recording of a desktop-control session';
    const text = copy.querySelectorAll('.admin-toggle-sub');
    text[0].textContent = 'Off by default. On supported Linux desktops, a new control session can offer its already shared screen for recording. Each recording requires confirmation and a Files destination; no recording starts automatically.';
    for (let i = 1; i < text.length; i++) text[i].remove();
    recordingAnchor.parentElement.insertBefore(copy, recordingAnchor.nextSibling);
    recordingToggle = input;
  }
  // Several agents on the same app: Off by default; while Off a second agent is refused for an app another agent holds.
  let multiToggle = el('set-desktopMultiAgentToggle');
  const logRow = logToggle && logToggle.closest('label') && logToggle.closest('label').parentElement;
  if (!multiToggle && logRow) {
    const copy = logRow.cloneNode(true);
    copy.querySelectorAll('[id]').forEach(function(n) { n.removeAttribute('id'); });
    copy.querySelectorAll('a, pre').forEach(function(n) { n.remove(); });
    const input = copy.querySelector('input');
    input.id = 'set-desktopMultiAgentToggle'; input.checked = false;
    const label = copy.querySelector('.settings-label');
    label.setAttribute('for', 'set-desktopMultiAgentToggle'); label.textContent = 'Let several agents use the same application at once (experimental)';
    const text = copy.querySelectorAll('.admin-toggle-sub');
    text[0].textContent = 'Off by default. While off, a second agent is refused for an application or screen another agent is already using. Turning it on allows interleaved actions on the same window.';
    for (let i = 1; i < text.length; i++) text[i].remove();
    logRow.parentElement.insertBefore(copy, logRow.nextSibling);
    multiToggle = input;
  }
  if (hint) hint.style.display = 'none';
  function syncControl() { control.disabled = desktopControlDisabled(); }
  try {
    const settings = await readAccountSettings();
    capture.checked = settings.desktop_capture_enabled === true;
    control.checked = settings.desktop_control_enabled === true;
    if (access) access.checked = settings.desktop_window_read_consent === true;
    if (logToggle) logToggle.checked = settings.desktop_action_log_enabled === true;
    if (recordingToggle) recordingToggle.checked = settings.desktop_control_recording_enabled === true;
    if (multiToggle) multiToggle.checked = settings.desktop_multi_agent_same_app_enabled === true;
  } catch (e) { console.warn('Failed to load desktop settings', e); }
  syncControl();
  async function save(key, box) {
    try {
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [key]: box.checked }) });
      msg.textContent = 'Saved'; msg.style.color = 'var(--fg)'; setTimeout(() => { msg.textContent = ''; }, 2000);
    } catch (e) { box.checked = !box.checked; syncControl(); msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; }
  }
  capture.addEventListener('change', function() { syncControl(); save('desktop_capture_enabled', capture); });
  control.addEventListener('change', function() { save('desktop_control_enabled', control); });
  if (access) access.addEventListener('change', function() { save('desktop_accessibility_enabled', access); });
  if (logToggle) logToggle.addEventListener('change', function() { save('desktop_action_log_enabled', logToggle); });
  if (recordingToggle) recordingToggle.addEventListener('change', function() { save('desktop_control_recording_enabled', recordingToggle); });
  if (multiToggle) multiToggle.addEventListener('change', function() { save('desktop_multi_agent_same_app_enabled', multiToggle); });
}

/* ── Vision ── */
async function initVisionSettings() {
  const vlSel = el('set-vlModelSelect');
  const msg = el('set-visionSettingsMsg');
  const enabledToggle = el('set-visionEnabledToggle');
  const configWrap = vlSel ? vlSel.closest('div[style*="flex-direction"]') : null;
  var _vlExclude = ['audio', 'realtime', 'tts', 'dall-e', 'embedding', 'search', 'whisper'];
  function _isVisionModel(mid) {
    var lower = String(mid || '').toLowerCase();
    return !_vlExclude.some(function(kw) { return lower.includes(kw); });
  }
  try {
    const modelsData = await _fetchOwnerModelCatalog();
    const visionModels = [];
    (modelsData.items || []).forEach(item => {
      if (item.offline) return;
      catalogEntries(item).forEach(entry => {
        const mid = entry.mid;
        if (item.virtual && entry.capabilities?.vision !== true) return;
        if (_isVisionModel(mid)) {
          visionModels.push(mid);
        }
      });
    });
    sortModelIds([...new Set(visionModels)]).forEach(mid => {
      var opt = document.createElement('option'); opt.value = mid; opt.textContent = mid; vlSel.appendChild(opt);
    });
  } catch (e) { console.warn('Failed to load models for vision settings', e); }
  try {
    const settings = await readAccountSettings();
    if (settings.vision_model) vlSel.value = settings.vision_model;
    _syncModelLogo(vlSel);
    if (enabledToggle) enabledToggle.checked = settings.vision_enabled !== false;
  } catch (e) { console.warn('Failed to load vision settings', e); }

  function syncVisionDisabled() {
    var off = enabledToggle && !enabledToggle.checked;
    var card = enabledToggle ? enabledToggle.closest('.admin-card') : null;
    if (card) card.style.opacity = off ? '0.45' : '';
    if (configWrap) configWrap.style.pointerEvents = off ? 'none' : '';
  }
  syncVisionDisabled();

  async function saveSettings() {
    try {
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vision_enabled: enabledToggle ? enabledToggle.checked : true, vision_model: vlSel.value }) });
      msg.textContent = 'Saved'; msg.style.color = 'var(--fg)'; setTimeout(() => { msg.textContent = ''; }, 2000);
    } catch (e) { msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; }
  }
  vlSel.addEventListener('change', saveSettings);
  if (enabledToggle) enabledToggle.addEventListener('change', function() { syncVisionDisabled(); saveSettings(); });

}

/* ── Face Recognition ── */

/* ── Text to Speech ── */
async function initTtsSettings() {
  var provSel = el('set-ttsProviderSelect');
  var modelSelect = el('set-ttsModelSelect');
  var modelInput = el('set-ttsModelInput');
  var voiceSelect = el('set-ttsVoiceSelect');
  var voiceInput = el('set-ttsVoiceInput');
  var modelRow = el('set-ttsModelRow');
  var voiceRow = el('set-ttsVoiceRow');
  var speedSelect = el('set-ttsSpeedSelect');
  var speedRow = el('set-ttsSpeedRow');
  var ttsMsg = el('set-ttsSettingsMsg');
  var ttsEnabledToggle = el('set-ttsEnabledToggle');
  var ttsConfigWrap = provSel ? provSel.closest('div[style*="flex-direction"]') : null;

  function isEndpoint() { return provSel.value.startsWith('endpoint:'); }
  function getModel() { return isEndpoint() ? modelSelect.value : modelInput.value; }
  function getVoice() { return isEndpoint() ? voiceSelect.value : voiceInput.value; }

  function updateVisibility() {
    var prov = provSel.value;
    modelRow.style.display = prov.startsWith('endpoint:') ? 'flex' : 'none';
    voiceRow.style.display = prov === 'disabled' ? 'none' : 'flex';
    speedRow.style.display = prov === 'disabled' ? 'none' : 'flex';
    if (isEndpoint()) {
      modelSelect.style.display = ''; modelInput.style.display = 'none';
      voiceSelect.style.display = ''; voiceInput.style.display = 'none';
    } else {
      modelSelect.style.display = 'none'; modelInput.style.display = '';
      voiceSelect.style.display = 'none'; voiceInput.style.display = prov === 'disabled' ? 'none' : '';
    }
  }

  var ttsKeywords = ['tts', 'audio'];
  try {
    var endpoints = await _fetchModelEndpoints();
    endpoints.forEach(function(ep) {
      if (!ep.is_enabled || ep.virtual) return;
      var hasTTS = _endpointCatalog(ep).some(entry => (
        (entry.operations || []).includes('audio.synthesize')
        || ttsKeywords.some(kw => String(entry.providerModelId || entry.mid).toLowerCase().includes(kw))
      ));
      if (!hasTTS) return;
      var opt = document.createElement('option'); opt.value = 'endpoint:' + ep.id; opt.textContent = ep.name + ' (API)'; provSel.appendChild(opt);
    });
  } catch (e) { console.warn('Failed to load endpoints for TTS', e); }

  try {
    var settings = await readAccountSettings();
    if (settings.tts_provider) provSel.value = settings.tts_provider;
    if (settings.tts_model) { modelSelect.value = settings.tts_model; modelInput.value = settings.tts_model; }
    if (settings.tts_voice) { voiceSelect.value = settings.tts_voice; voiceInput.value = settings.tts_voice; }
    if (settings.tts_speed) { speedSelect.value = settings.tts_speed; }
    if (ttsEnabledToggle) ttsEnabledToggle.checked = settings.tts_enabled !== false;
  } catch (e) { console.warn('Failed to load TTS settings', e); }

  function syncTtsDisabled() {
    var off = ttsEnabledToggle && !ttsEnabledToggle.checked;
    var card = ttsEnabledToggle ? ttsEnabledToggle.closest('.admin-card') : null;
    if (card) card.style.opacity = off ? '0.45' : '';
    if (ttsConfigWrap) ttsConfigWrap.style.pointerEvents = off ? 'none' : '';
  }
  syncTtsDisabled();
  updateVisibility();

  async function saveTTS() {
    try {
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tts_enabled: ttsEnabledToggle ? ttsEnabledToggle.checked : true, tts_provider: provSel.value, tts_model: getModel() || 'tts-1', tts_voice: getVoice() || 'alloy', tts_speed: speedSelect.value || '1' }) });
      ttsMsg.textContent = 'Saved'; ttsMsg.style.color = 'var(--fg)'; setTimeout(() => { ttsMsg.textContent = ''; }, 2000);
      if (window.aiTTSManager) window.aiTTSManager.checkAvailability();
    } catch (e) { ttsMsg.textContent = 'Failed to save'; ttsMsg.style.color = 'var(--red)'; }
  }

  async function saveAndClearCache() {
    await saveTTS();
    fetch('/api/tts/clear-cache', { method: 'POST', credentials: 'same-origin' }).catch(function(){});
  }

  provSel.addEventListener('change', function() {
    var prov = provSel.value;
    if (prov === 'local') voiceInput.value = 'af_heart';
    else if (isEndpoint()) { voiceSelect.value = 'alloy'; modelSelect.value = 'tts-1'; }
    else if (prov === 'browser') { voiceInput.value = ''; voiceInput.placeholder = 'OS default voice'; }
    updateVisibility();
    saveTTS();
  });
  modelSelect.addEventListener('change', saveAndClearCache);
  modelInput.addEventListener('change', saveTTS);
  voiceSelect.addEventListener('change', saveAndClearCache);
  voiceInput.addEventListener('change', saveTTS);
  speedSelect.addEventListener('change', saveAndClearCache);
  if (ttsEnabledToggle) ttsEnabledToggle.addEventListener('change', function() { syncTtsDisabled(); saveTTS(); });

  // Preview / test button
  var previewBtn = el('set-ttsPreviewBtn');
  if (previewBtn) {
    var previewAudio = null;
    var previewPlaying = false;
    function resetPreview() { previewPlaying = false; previewBtn.textContent = 'Preview'; previewBtn.style.borderColor = ''; }

    previewBtn.addEventListener('click', async function() {
      if (previewPlaying) {
        if (previewAudio) { previewAudio.pause(); previewAudio = null; }
        window.speechSynthesis.cancel();
        resetPreview(); return;
      }
      var prov = provSel.value;
      if (prov === 'disabled') {
        ttsMsg.textContent = 'Select a provider first'; ttsMsg.style.color = 'var(--red, #e55)';
        setTimeout(function() { ttsMsg.textContent = ''; }, 2000); return;
      }
      var testText = 'Hello, this is a test of text to speech.';
      previewPlaying = true; previewBtn.textContent = 'Loading...';
      try {
        if (prov === 'browser') {
          if (!('speechSynthesis' in window)) throw new Error('Browser TTS not supported');
          var utt = new SpeechSynthesisUtterance(testText);
          var voiceVal = getVoice();
          if (voiceVal) {
            var voices = window.speechSynthesis.getVoices();
            var target = voiceVal.toLowerCase();
            var match = voices.find(function(v) { return v.name.toLowerCase() === target; }) ||
                        voices.find(function(v) { return v.name.toLowerCase().includes(target); });
            if (match) utt.voice = match;
          }
          utt.rate = parseFloat(speedSelect.value) || 1;
          previewBtn.textContent = 'Stop'; previewBtn.style.borderColor = 'var(--red, #e55)';
          await new Promise(function(resolve, reject) {
            utt.onend = resolve;
            utt.onerror = function(e) { reject(new Error('Browser TTS: ' + e.error)); };
            window.speechSynthesis.speak(utt);
          });
        } else {
          var res = await checkedFetch('/api/tts/synthesize', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: testText, format: 'audio' })
          });
          if (!res.ok) { var err = await res.json().catch(function() { return {}; }); throw new Error(err.detail?.message || 'Synthesis failed'); }
          var blob = await res.blob();
          var url = URL.createObjectURL(blob);
          previewAudio = new Audio(url);
          previewBtn.textContent = 'Stop'; previewBtn.style.borderColor = 'var(--red, #e55)';
          await new Promise(function(resolve, reject) {
            previewAudio.onended = function() { URL.revokeObjectURL(url); previewAudio = null; resolve(); };
            previewAudio.onerror = function() { URL.revokeObjectURL(url); previewAudio = null; reject(new Error('Playback failed')); };
            previewAudio.play().catch(reject);
          });
        }
      } catch (e) {
        ttsMsg.textContent = 'Preview failed: ' + e.message; ttsMsg.style.color = 'var(--red, #e55)';
        setTimeout(function() { ttsMsg.textContent = ''; }, 3000);
      } finally {
        resetPreview();
      }
    });
  }
}

/* ── Speech to Text ── */
async function initSttSettings() {
  var provSel = el('set-sttProviderSelect');
  var modelSelect = el('set-sttModelSelect');
  var modelInput = el('set-sttModelInput');
  var modelRow = el('set-sttModelRow');
  var langRow = el('set-sttLangRow');
  var langInput = el('set-sttLangInput');
  var sttMsg = el('set-sttSettingsMsg');
  var sttEnabledToggle = el('set-sttEnabledToggle');
  var sttConfigWrap = el('set-sttConfigWrap');
  // STT was removed from AI Defaults — bail if the UI isn't present.
  if (!provSel) return;

  function isEndpoint() { return provSel.value.startsWith('endpoint:'); }
  function getModel() { return isEndpoint() ? modelInput.value : modelSelect.value; }

  function updateVisibility() {
    var prov = provSel.value;
    var showModel = prov === 'local' || prov.startsWith('endpoint:');
    var showLang = prov !== 'disabled';
    modelRow.style.display = showModel ? 'flex' : 'none';
    langRow.style.display = showLang ? 'flex' : 'none';
    if (isEndpoint()) {
      modelSelect.style.display = 'none'; modelInput.style.display = '';
    } else {
      modelSelect.style.display = ''; modelInput.style.display = 'none';
    }
  }

  function syncSttDisabled() {
    var off = sttEnabledToggle && !sttEnabledToggle.checked;
    var card = sttEnabledToggle ? sttEnabledToggle.closest('.admin-card') : null;
    if (card) card.style.opacity = off ? '0.45' : '';
    if (sttConfigWrap) sttConfigWrap.style.pointerEvents = off ? 'none' : '';
  }

  // Effective provider: if toggle is off, treat as disabled regardless of provider select
  function effectiveProvider() {
    if (sttEnabledToggle && !sttEnabledToggle.checked) return 'disabled';
    return provSel.value;
  }

  // Add API endpoints that might support STT
  try {
    var endpoints = (await _fetchModelEndpoints()).filter(function(ep) {
      return _endpointCatalog(ep).some(function(entry) {
        return (entry.operations || []).includes('audio.transcribe');
      });
    });
    endpoints.forEach(function(ep) {
      if (!ep.is_enabled || ep.virtual) return;
      var opt = document.createElement('option'); opt.value = 'endpoint:' + ep.id; opt.textContent = ep.name + ' (API)'; provSel.appendChild(opt);
    });
  } catch (e) { console.warn('Failed to load endpoints for STT', e); }

  // Load saved settings
  try {
    var settings = await readAccountSettings();
    if (settings.stt_provider) provSel.value = settings.stt_provider;
    if (settings.stt_model) { modelSelect.value = settings.stt_model; modelInput.value = settings.stt_model; }
    if (settings.stt_language) langInput.value = settings.stt_language;
    if (sttEnabledToggle) sttEnabledToggle.checked = settings.stt_enabled !== false;
  } catch (e) { console.warn('Failed to load STT settings', e); }

  syncSttDisabled();
  updateVisibility();

  async function saveSTT() {
    try {
      var enabled = sttEnabledToggle ? sttEnabledToggle.checked : false;
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stt_enabled: enabled, stt_provider: provSel.value, stt_model: getModel() || 'base', stt_language: langInput.value.trim() }) });
      sttMsg.textContent = 'Saved'; sttMsg.style.color = 'var(--fg)'; setTimeout(() => { sttMsg.textContent = ''; }, 2000);
      // Notify voiceRecorder of effective provider and update send button icon
      if (window.voiceRecorderModule) window.voiceRecorderModule._sttProvider = effectiveProvider();
      if (window._updateSendBtnIcon) window._updateSendBtnIcon();
    } catch (e) { sttMsg.textContent = 'Failed to save'; sttMsg.style.color = 'var(--red)'; }
  }

  provSel.addEventListener('change', function() { updateVisibility(); saveSTT(); });
  modelSelect.addEventListener('change', saveSTT);
  modelInput.addEventListener('change', saveSTT);
  langInput.addEventListener('change', saveSTT);
  if (sttEnabledToggle) sttEnabledToggle.addEventListener('change', function() { syncSttDisabled(); saveSTT(); });
}

/* ═══════════════════════════════════════════
   SEARCH TAB
   ═══════════════════════════════════════════ */

var _LINK = function(href, text) {
  return '<a href="' + href + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent, var(--red));text-decoration:underline;">' + text + '</a>';
};
var _searchProviderHints = {
  antigravity: 'Antigravity searches the web for this account and sends the sources to your chat. On the Linux host, open the Open Clank installation folder and run this command with its Python. Replace USERNAME with your Open Clank username. <code dir="ltr" translate="no">python -m services.search.antigravity_profile connect USERNAME</code>',
  searxng: 'Private, self-hosted instance. Leave URL empty to use the SEARXNG_INSTANCE env var.',
  duckduckgo: 'No API key needed, but rate-limited — heavy use can return empty results. Configure a fallback below.',
  brave: 'Get your API key from ' + _LINK('https://brave.com/search/api/', 'brave.com/search/api'),
  kagi: 'Premium search API. Generate a token at ' + _LINK('https://kagi.com/api', 'kagi.com/api'),
  google_pse: 'Requires a Google API key and a Programmable Search Engine ID (CX). Create one at ' + _LINK('https://programmablesearchengine.google.com/', 'programmablesearchengine.google.com'),
  tavily: 'AI-optimized search. 1,000 free credits/month at ' + _LINK('https://tavily.com/', 'tavily.com'),
  serper: 'Google results via API. 2,500 free queries at ' + _LINK('https://serper.dev/', 'serper.dev'),
  mimo: 'Managed hosted search. Select a Search purpose binding in Provider Control; no browser credential is used.',
  disabled: 'Web search and deep research tools will be unavailable.',
};
var _searchNeedsKey = { brave: 1, kagi: 1, google_pse: 1, tavily: 1, serper: 1 };
var _searchLabels = {
  antigravity: 'Google Antigravity',
  searxng: 'SearXNG', duckduckgo: 'DuckDuckGo', brave: 'Brave Search', kagi: 'Kagi Search',
  google_pse: 'Google PSE', tavily: 'Tavily', serper: 'Serper', mimo: 'MiMo hosted search', disabled: 'Disabled',
};
var _searchKeyFields = {
  brave: 'brave_api_key', kagi: 'kagi_api_key', google_pse: 'google_pse_key',
  tavily: 'tavily_api_key', serper: 'serper_api_key',
};

async function initSearchSettings() {
  var provSel = el('set-searchProvider');
  var countSel = el('set-searchResultCount');
  var countCustomInput = el('set-searchResultCountCustom');
  var urlInput = el('set-searchUrl');
  var urlRow = el('set-searchUrlRow');
  var keyInput = el('set-searchApiKey');
  var keyRow = el('set-searchKeyRow');
  var cxInput = el('set-searchCx');
  var cxRow = el('set-searchCxRow');
  var hint = el('set-searchHint');
  var msg = el('set-searchMsg');
  var _settings = {};

  function keyFieldFor(prov) { return _searchKeyFields[prov] || ''; }

  function loadKeyForProvider(prov) {
    var field = keyFieldFor(prov);
    keyInput.value = field ? (_settings[field] || _settings.search_api_key || '') : '';
  }

  function updateVisibility() {
    var prov = provSel.value;
    urlRow.style.display = window._isAdmin && prov === 'searxng' ? 'flex' : 'none';
    keyRow.style.display = window._isAdmin && _searchNeedsKey[prov] ? 'flex' : 'none';
    cxRow.style.display = window._isAdmin && prov === 'google_pse' ? 'flex' : 'none';
    hint.innerHTML = _searchProviderHints[prov] || '';
    if (prov === 'brave') keyInput.placeholder = 'Brave API key';
    else if (prov === 'kagi') keyInput.placeholder = 'Kagi API token';
    else if (prov === 'google_pse') keyInput.placeholder = 'Google API key';
    else if (prov === 'tavily') keyInput.placeholder = 'Tavily API key';
    else if (prov === 'serper') keyInput.placeholder = 'Serper API key';
    else keyInput.placeholder = 'API key';
    loadKeyForProvider(prov);
  }

  function updateCountDisplay() {
    var val = _settings.search_result_count || 5;
    var presets = ['3', '5', '10', '20'];
    if (presets.includes(String(val))) {
      countSel.value = String(val);
      countCustomInput.style.display = 'none';
    } else {
      countSel.value = 'custom';
      countCustomInput.value = Math.max(1, Math.min(100, val));
      countCustomInput.style.display = 'block';
    }
  }

  try {
    var res = await checkedFetch('/api/auth/settings', { credentials: 'same-origin' });
    _settings = await res.json();
    if (_settings.search_provider) provSel.value = _settings.search_provider;
    updateCountDisplay();
    if (_settings.search_url) urlInput.value = _settings.search_url;
    if (_settings.google_pse_cx) cxInput.value = _settings.google_pse_cx;
  } catch (e) { console.warn('Failed to load search settings', e); }

  countSel.addEventListener('change', function() {
    if (this.value === 'custom') {
      countCustomInput.style.display = 'block';
      countCustomInput.focus();
    } else {
      countCustomInput.style.display = 'none';
    }
  });

  updateVisibility();

  async function refreshStatus() {
    try {
      var s = await readAccountSettings();
      _settings = s;
      var active = s.search_provider || 'searxng';
      var label = _searchLabels[active] || active;
      var extra = '';
      var kf = keyFieldFor(active);
      var hasKey = kf ? ((s[kf] || '').trim() || (s.search_api_key || '').trim()) : false;
      if (_searchNeedsKey[active]) {
        extra = hasKey ? ' (key set)' : ' (no key)';
      } else if (active === 'searxng' && (s.search_url || '').trim()) {
        extra = ' (' + s.search_url + ')';
      }
      var count = s.search_result_count || 5;
      // Keep catalog phrases separate so the result count cannot absorb the status prefix.
      msg.replaceChildren('Active: ', label, extra, ' \u00b7 ', count + ' results');
      msg.style.color = active === 'disabled' ? 'var(--red)' : (_searchNeedsKey[active] && !hasKey) ? 'var(--red)' : 'var(--fg)';
    } catch (e) { /* ignore */ }
  }
  refreshStatus();

  async function saveSearch(event) {
    try {
      const field = event?.target;
      const provider = provSel.value;
      let payload;
      if (field === urlInput) payload = {search_url: urlInput.value.trim()};
      else if (field === cxInput) payload = {google_pse_cx: cxInput.value.trim()};
      else if (field === keyInput) {
        const key = keyFieldFor(provider);
        if (!key) return;
        payload = {[key]: keyInput.value.trim()};
      } else if (field === countSel || field === countCustomInput) {
        const count = Number(countSel.value === 'custom' ? countCustomInput.value : countSel.value);
        if (!Number.isInteger(count) || count < 1 || count > 100) return;
        payload = {search_result_count: count};
      } else payload = {search_provider: provider};

      await checkedFetch('/api/auth/settings', {method:'POST', credentials:'same-origin',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)});
      Object.assign(_settings, payload);
      msg.textContent = 'Saved'; msg.style.color = 'var(--fg)';
      setTimeout(refreshStatus, 2000);
      if (searchModule && searchModule.refresh) searchModule.refresh();
      return true;
    } catch (e) { msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; return false; }
  }

  provSel.addEventListener('change', function() { updateVisibility(); saveSearch(); _syncSearchPicker(); });
  for (const field of [countSel, countCustomInput, urlInput, keyInput, cxInput]) field.addEventListener('change', saveSearch);

  // ── Provider picker with logos (mirrors the hidden <select>) ──
  var picker = el('search-provider-picker');
  var pickerBtn = el('search-provider-btn');
  var pickerMenu = el('search-provider-menu');
  var pickerCurrent = picker ? picker.querySelector('.adm-provider-current') : null;
  function _searchProviderLogoSvg(key) {
    return _SEARCH_PROVIDER_LOGOS[key] || '';
  }
  function _renderSearchPickerMenu() {
    if (!pickerMenu) return;
    pickerMenu.innerHTML = Array.from(provSel.options).map(function(o) {
      var logo = _searchProviderLogoSvg(o.dataset.searchLogo);
      var active = o.value === provSel.value ? ' active' : '';
      return '<div class="adm-provider-item' + active + '" role="option" data-value="' + o.value.replace(/"/g, '&quot;') + '">' +
        '<span class="adm-provider-logo">' + logo + '</span>' +
        '<span>' + o.textContent + '</span>' +
      '</div>';
    }).join('');
  }
  function _syncSearchPicker() {
    if (!pickerCurrent) return;
    var opt = provSel.selectedOptions[0] || provSel.options[0];
    var logo = _searchProviderLogoSvg(opt.dataset.searchLogo);
    pickerCurrent.querySelector('.adm-provider-logo').innerHTML = logo;
    pickerCurrent.querySelector('.adm-provider-name').textContent = opt.textContent;
  }
  if (picker && pickerBtn && pickerMenu && pickerCurrent) {
    _renderSearchPickerMenu();
    _syncSearchPicker();
    pickerBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      pickerMenu.classList.toggle('hidden');
    });
    pickerMenu.addEventListener('click', function(e) {
      var item = e.target.closest('.adm-provider-item');
      if (!item) return;
      provSel.value = item.dataset.value;
      provSel.dispatchEvent(new Event('change', { bubbles: true }));
      pickerMenu.classList.add('hidden');
      _renderSearchPickerMenu();
    });
    document.addEventListener('click', function(e) {
      if (!picker.contains(e.target)) pickerMenu.classList.add('hidden');
    });
  }

  // ── Fallback chain ──
  // Stored as an ordered array of provider IDs (primary not included).
  // When the primary fails or hits rate-limit, the backend walks this
  // list in order trying each one.
  var fbWrap = el('set-searchFallbackChain');
  function _availableFallbackOptions() {
    var primary = provSel.value;
    var chain = _settings.search_fallback_chain || [];
    var inChain = new Set(chain.concat([primary, 'disabled', 'antigravity']));
    return Array.from(provSel.options)
      .map(function(o) { return { value: o.value, label: o.textContent, logo: o.dataset.searchLogo }; })
      .filter(function(o) { return !inChain.has(o.value); });
  }
  var addBtn = el('set-searchAddFallback');
  var TRASH_SVG = uiIcon("trash",20,{"role":"inherit"});
  function _renderFallbackChain() {
    if (!fbWrap) return;
    var chain = (_settings.search_fallback_chain || []).slice();
    fbWrap.innerHTML = '';
    chain.forEach(function(p, idx) {
      var row = document.createElement('div');
      row.className = 'settings-fallback-row';

      var num = document.createElement('span');
      num.className = 'settings-fallback-num';
      num.textContent = (idx + 1) + '.';
      row.appendChild(num);

      // Inline logo so the row identifies its provider at a glance even
      // before opening the dropdown. The <select> below still drives
      // selection; we just mirror its value into the logo span.
      var logoWrap = document.createElement('span');
      logoWrap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;flex-shrink:0;color:var(--fg);';
      var setLogo = function(val) {
        var srcOpt = Array.from(provSel.options).find(function(o) { return o.value === val; });
        logoWrap.innerHTML = srcOpt ? _searchProviderLogoSvg(srcOpt.dataset.searchLogo) : '';
      };
      setLogo(p);
      row.appendChild(logoWrap);

      var sel = document.createElement('select');
      sel.className = 'settings-select';
      // Options: this row's current value + every other provider not yet in the chain (and not the primary or 'disabled').
      var primary = provSel.value;
      var others = new Set(chain.filter(function(x) { return x !== p; }).concat([primary, 'disabled', 'antigravity']));
      Array.from(provSel.options).forEach(function(o) {
        if (o.value !== p && others.has(o.value)) return;
        var opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.textContent;
        sel.appendChild(opt);
      });
      sel.value = p;
      sel.addEventListener('change', function() {
        setLogo(sel.value);
        var next = (_settings.search_fallback_chain || []).slice();
        next[idx] = sel.value;
        _saveFallbackChain(next);
      });
      row.appendChild(sel);

      var rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'settings-fallback-remove';
      rm.title = 'Remove fallback';
      rm.innerHTML = TRASH_SVG;
      rm.addEventListener('click', function() {
        var next = (_settings.search_fallback_chain || []).filter(function(x, i) { return i !== idx; });
        _saveFallbackChain(next);
      });
      row.appendChild(rm);

      fbWrap.appendChild(row);
    });
    // Add-fallback button: disabled when there are no remaining providers to add.
    if (addBtn) {
      var hasMore = _availableFallbackOptions().length > 0;
      addBtn.style.display = hasMore ? '' : 'none';
    }
  }
  if (addBtn && !addBtn._wired) {
    addBtn._wired = true;
    addBtn.addEventListener('click', function() {
      var avail = _availableFallbackOptions();
      if (!avail.length) return;
      var next = (_settings.search_fallback_chain || []).slice();
      next.push(avail[0].value);
      _saveFallbackChain(next);
    });
  }
  async function _saveFallbackChain(chain) {
    _settings.search_fallback_chain = chain;
    try {
      await checkedFetch('/api/auth/settings', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ search_fallback_chain: chain }),
      });
      msg.textContent = 'Saved'; msg.style.color = 'var(--fg)';
      setTimeout(refreshStatus, 2000);
    } catch (e) { msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; }
    _renderFallbackChain();
  }
  _renderFallbackChain();
  // Re-render whenever the primary changes (it gets filtered out of "Add").
  provSel.addEventListener('change', _renderFallbackChain);

  // ── Test button ── runs a one-off query against the configured provider.
  var testBtn = el('set-searchTestBtn');
  if (testBtn) {
    testBtn.addEventListener('click', async function() {
      var prov = provSel.value;
      if (!prov || prov === 'disabled') {
        msg.textContent = 'Pick a provider first';
        msg.style.color = 'var(--red)';
        return;
      }
      // Persist current form values first so the test uses what's on screen.
      if (!await saveSearch()) return;
      testBtn.disabled = true;
      var origHtml = testBtn.innerHTML;
      var wp = null;
      try {
        var sp = window.spinnerModule || (await import('./spinner.js')).default;
        wp = sp.createWhirlpool(11);
        wp.element.style.cssText = 'display:inline-flex;width:11px;height:11px;margin:0 4px 0 0;';
        testBtn.innerHTML = '';
        testBtn.appendChild(wp.element);
        testBtn.appendChild(document.createTextNode('Testing'));
      } catch (_) {
        testBtn.innerHTML = origHtml.replace(/>Test\s*$/, '>Testing...');
      }
      msg.textContent = '';
      var t0 = performance.now();
      try {
        var fd = new FormData();
        fd.append('query', 'hello world');
        fd.append('provider', prov);
        fd.append('count', '3');
        var r = await checkedFetch('/api/search/query', { method: 'POST', body: fd, credentials: 'same-origin' });
        var d = await r.json();
        var ms = Math.round(performance.now() - t0);
        if (d.error) {
          setControlMessage(msg, '✗ ' + d.error + ' (' + ms + 'ms)');
          msg.style.color = 'var(--red)';
        } else if (!d.results || !d.results.length) {
          setControlMessage(msg, '⚠ No results returned (' + ms + 'ms)');
          msg.style.color = 'var(--red)';
        } else {
          var topTitle = (d.results[0].title || d.results[0].url || '').slice(0, 60);
          setControlMessage(msg, '✓ ' + d.results.length + ' result' + (d.results.length === 1 ? '' : 's') + ' · ' + ms + 'ms · top: ' + topTitle);
          msg.style.color = 'var(--fg)';
        }
      } catch (e) {
        setControlMessage(msg, '✗ Test failed: ' + (e && e.message ? e.message : e));
        msg.style.color = 'var(--red)';
      } finally {
        if (wp) { try { wp.destroy(); } catch (_) {} }
        testBtn.disabled = false; testBtn.innerHTML = origHtml;
      }
    });
  }
}

// SVG logos for each search provider (16×16 viewBox normalised to 24×24).
var _SEARCH_PROVIDER_LOGOS = {
  searxng:   '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zm0-2a8 8 0 1 1-4.93 14.32l-3.4 3.4a1 1 0 1 1-1.4-1.4l3.4-3.4A8 8 0 0 1 10 2zM13 8.5L11.5 10 13 11.5l-1 1L10.5 11 9 12.5l-1-1L9.5 10 8 8.5l1-1L10.5 9 12 7.5z"/></svg>',
  duckduckgo:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1.5 5.5a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4zm5 0a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4zM12 13c-1.5 0-3.6.8-3.6 2.5C8.4 17.2 10.4 18 12 18s3.6-.8 3.6-2.5C15.6 13.8 13.5 13 12 13z"/></svg>',
  brave:     '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 4l-1.5 1L15 3l-3 .5L9 3 6.5 5 5 4 3 7l1.5 2L4 12l3 5 4 3 1 1 1-1 4-3 3-5-.5-3L21 7l-2-3zM12 17l-2.5-2 .5-3-2-1.5 2-1.5L11 7l3-1 3 1-.5 2 2 1.5-2 1.5.5 3L14.5 17 12 17z"/></svg>',
  google_pse:'<svg viewBox="0 0 24 24" fill="currentColor"><path d="M21.35 11.1H12v3.2h5.35c-.5 2.4-2.55 4-5.35 4-3.25 0-5.9-2.65-5.9-5.9s2.65-5.9 5.9-5.9c1.55 0 2.95.55 4.05 1.55l2.4-2.4C16.85 4.05 14.55 3 12 3 7 3 3 7 3 12s4 9 9 9c5.2 0 8.65-3.65 8.65-8.8 0-.4-.05-.7-.3-1.1z"/></svg>',
  tavily:    '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L2 8.5l4 2.5v6l6 3.5 6-3.5v-6l4-2.5L12 2zm-4 9.5L12 14l4-2.5V16l-4 2.5L8 16v-4.5z"/></svg>',
  serper:    '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M11 4a7 7 0 1 0 4.2 12.6l4.5 4.5 1.4-1.4-4.5-4.5A7 7 0 0 0 11 4zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm-1 2v2H8v2h2v2h2v-2h2V10h-2V8h-2z"/></svg>',
  disabled:  uiIcon("unavailable",16,{"role":"inherit"}),
};

/* ── Deep Research Model (AI tab) ── */
async function initResearchSettings() {
  var epSel = el('set-researchEndpoint');
  var modelSel = el('set-researchModel');
  var tokensInput = el('set-researchMaxTokens');
  var extractTimeoutInput = el('set-researchExtractTimeout');
  var extractConcurrencyInput = el('set-researchExtractConcurrency');
  var runTimeoutInput = el('set-researchRunTimeout');
  var msg = el('set-researchMsg');
  var endpoints = [];

  try {
    endpoints = await _fetchModelEndpoints();
    _fillEndpointSelect(epSel, endpoints, epSel.value, true);
  } catch (e) { console.warn('Failed to load endpoints for research', e); }

  function refreshModels(selectedModel) {
    var epId = epSel.value;
    var ep = endpoints.find(function(e) { return e.id === epId; });
    _fillModelSelect(modelSel, _endpointCatalog(ep), selectedModel, true);
  }

  try {
    var settings = await readAccountSettings();
    if (settings.research_endpoint_id) epSel.value = settings.research_endpoint_id;
    refreshModels(settings.research_model || '');
    if (settings.research_max_tokens) tokensInput.value = settings.research_max_tokens;
    if (settings.research_extraction_timeout_seconds) extractTimeoutInput.value = settings.research_extraction_timeout_seconds;
    if (settings.research_extraction_concurrency) extractConcurrencyInput.value = settings.research_extraction_concurrency;
    if (settings.research_run_timeout_seconds !== undefined && settings.research_run_timeout_seconds !== null) {
      runTimeoutInput.value = settings.research_run_timeout_seconds;
    }
  } catch (e) { console.warn('Failed to load research settings', e); }

  function showStatus() {
    var parts = [];
    if (epSel.value) {
      var epName = epSel.options[epSel.selectedIndex].textContent;
      var mName = modelSel.value ? modelSel.value.split('/').pop() : 'auto';
      parts.push(epName + ' / ' + mName);
    }
    if (tokensInput.value) {
      parts.push('Max tokens: ' + tokensInput.value);
    }
    if (extractTimeoutInput.value) {
      parts.push('Extract: ' + extractTimeoutInput.value + 's');
    }
    if (extractConcurrencyInput.value) {
      parts.push('Parallel: ' + extractConcurrencyInput.value);
    }
    if (runTimeoutInput.value !== '') {
      var rtv = parseInt(runTimeoutInput.value, 10);
      if (!isNaN(rtv)) {
        parts.push(rtv === 0 ? 'Max time: no limit' : 'Max time: ' + rtv + 's');
      }
    }
    if (parts.length) {
      msg.textContent = parts.join(' · ');
      msg.style.color = 'var(--fg)';
    } else {
      msg.textContent = 'Using chat defaults';
      msg.style.color = 'var(--fg)';
    }
  }
  showStatus();

  async function saveResearch() {
    var payload = {
      research_endpoint_id: epSel.value,
      research_model: modelSel.value,
    };
    var tv = parseInt(tokensInput.value, 10);
    if (tv && tv >= 1024) payload.research_max_tokens = tv;
    var et = parseInt(extractTimeoutInput.value, 10);
    if (et && et >= 15 && et <= 3600) payload.research_extraction_timeout_seconds = et;
    var ec = parseInt(extractConcurrencyInput.value, 10);
    if (ec && ec >= 1 && ec <= 12) payload.research_extraction_concurrency = ec;
    if (runTimeoutInput.value !== '') {
      var rt = parseInt(runTimeoutInput.value, 10);
      // 0 = no limit (disables the hard timeout); otherwise 60s..86400s (24h)
      if (!isNaN(rt) && (rt === 0 || (rt >= 60 && rt <= 86400))) {
        payload.research_run_timeout_seconds = rt;
      }
    }
    try {
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      msg.textContent = 'Saved'; msg.style.color = 'var(--fg)';
      setTimeout(showStatus, 2000);
    } catch (e) { msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; }
  }

  epSel.addEventListener('change', async function() {
    refreshModels('');
    saveResearch();
  });
  modelSel.addEventListener('change', saveResearch);
  tokensInput.addEventListener('change', saveResearch);
  extractTimeoutInput.addEventListener('change', saveResearch);
  extractConcurrencyInput.addEventListener('change', saveResearch);
  runTimeoutInput.addEventListener('change', saveResearch);

  _registerAiEndpointRefresh(function(nextEndpoints) {
    endpoints = nextEndpoints;
    _fillEndpointSelect(epSel, endpoints, epSel.value, true);
    refreshModels(modelSel.value);
  });
}

/* ── Deep Research Search (Search tab) ── */
async function initResearchSearchSettings() {
  var searchSel = el('set-researchSearch');
  var msg = el('set-researchSearchMsg');
  var logoEl = el('set-researchSearch-logo');

  function updateSearchLogo() {
    if (!logoEl) return;
    var opt = searchSel.selectedOptions[0];
    var key = opt && opt.dataset ? opt.dataset.searchLogo : '';
    logoEl.innerHTML = key ? (_SEARCH_PROVIDER_LOGOS[key] || '') : '';
  }

  function updateSearchOptions(settings) {
    var options = searchSel.querySelectorAll('option');
    options.forEach(function(opt) {
      var prov = opt.value;
      if (!prov) return;
      var kf = _searchKeyFields[prov];
      if (!kf) return;
      var hasKey = ((settings[kf] || '').trim() || (settings.search_api_key || '').trim());
      if (!hasKey) {
        opt.textContent = (_searchLabels[prov] || prov) + ' (no key)';
        opt.style.color = 'var(--red)';
      } else {
        opt.textContent = _searchLabels[prov] || prov;
        opt.style.color = '';
      }
    });
  }

  try {
    var settings = await readAccountSettings();
    if (settings.research_search_provider) searchSel.value = settings.research_search_provider;
    updateSearchOptions(settings);
    updateSearchLogo();
  } catch (e) { console.warn('Failed to load research search settings', e); }

  async function saveResearchSearch() {
    try {
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ research_search_provider: searchSel.value })
      });
      msg.textContent = 'Saved'; msg.style.color = 'var(--fg)';
      setTimeout(function() { msg.textContent = ''; }, 2000);
    } catch (e) { msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; }
  }

  searchSel.addEventListener('change', function() { updateSearchLogo(); saveResearchSearch(); });
}

/* ── Agent Settings (AI tab) ── */
async function initAgentSettings() {
  var toolsInput = el('set-agentMaxTools');
  var roundsInput = el('set-agentMaxRounds');
  var supInput = el('set-agentSupervisorLadder');
  var msg = el('set-agentMsg');
  if (!toolsInput && !el('set-agentNativeSave')) return;
  mountNativeSettingsReference({card:el('agent-native-settings-card'),openSettings:open});
  await mountNativeAgentSettings({ el, checkedFetch, onLoaded: settings => {
    if (toolsInput && settings.agent_max_tool_calls != null) toolsInput.value = settings.agent_max_tool_calls;
    if (roundsInput && settings.agent_max_rounds != null) roundsInput.value = settings.agent_max_rounds;
    if (supInput) supInput.checked = !!settings.agent_supervisor_ladder;
  }});

  // Clamp + coerce a raw input to an int in [lo, hi]; falls back to `dflt`
  // when blank/non-numeric. Mirrors the server-side validation.
  function clampInt(raw, lo, hi, dflt) {
    var n = parseInt(raw, 10);
    if (isNaN(n)) return dflt;
    return Math.max(lo, Math.min(n, hi));
  }

  async function save() {
    var tools = clampInt(toolsInput.value, 0, 1000, 0);
    var rounds = roundsInput ? clampInt(roundsInput.value, 1, 200, 20) : null;
    toolsInput.value = tools;                       // reflect the clamped value
    if (roundsInput) roundsInput.value = rounds;
    var payload = { agent_max_tool_calls: tools };
    if (rounds != null) payload.agent_max_rounds = rounds;
    if (supInput) payload.agent_supervisor_ladder = !!supInput.checked;
    try {
      await checkedFetch('/api/auth/settings', { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      msg.textContent = (tools > 0 ? 'Limit: ' + tools + ' tool calls' : 'Unlimited tool calls') +
        (rounds != null ? ' · ' + rounds + ' legacy rounds/message (not native agent steps)' : '') +
        (supInput && supInput.checked ? ' · supervisor on' : '');
      msg.style.color = 'var(--fg)';
    } catch (e) { msg.textContent = 'Failed to save'; msg.style.color = 'var(--red)'; }
  }

  if (!toolsInput) return;
  toolsInput.addEventListener('change', save);
  if (roundsInput) roundsInput.addEventListener('change', save);
  if (supInput) supInput.addEventListener('change', save);
  var cur = parseInt(toolsInput.value, 10) || 0;
  var curR = roundsInput ? (parseInt(roundsInput.value, 10) || 20) : null;
  msg.textContent = (cur > 0 ? 'Limit: ' + cur + ' tool calls' : 'Unlimited tool calls') +
    (curR != null ? ' · ' + curR + ' legacy rounds/message (not native agent steps)' : '') +
    (supInput && supInput.checked ? ' · supervisor on' : '');

}

/* ═══════════════════════════════════════════
   APPEARANCE TAB
   ═══════════════════════════════════════════ */
function initAppearance() {
  syncAppearanceCheckboxes();
  syncPrivacyCheckboxes();
  syncCopalNotesSettings();
  const contextMenuToggle = modalEl.querySelector('#set-custom-context-menu');
  if (contextMenuToggle) {
    contextMenuToggle.checked = localStorage.getItem('openclank-custom-context-menu') !== 'off';
    contextMenuToggle.addEventListener('change', () => {
      localStorage.setItem('openclank-custom-context-menu', contextMenuToggle.checked ? 'on' : 'off');
      window.dispatchEvent(new CustomEvent('odysseus-context-menu-changed'));
    });
  }

  modalEl.querySelectorAll('[data-ui-key]').forEach(function(chk) {
    chk.addEventListener('change', async function() {
      var key = chk.dataset.uiKey;

      if (window.UI_VIS_ADMIN_ONLY && window.UI_VIS_ADMIN_ONLY.has(key) && !chk.checked && !window._isAdmin) {
        chk.checked = true;
        if (uiModule && uiModule.showToast) {
          uiModule.showToast('Only admins can hide Settings.');
        }
        return;
      }

      // Hiding the Settings cog removes the only visible way to re-open this
      // panel. Warn the user and remind them about the `/settings` slash
      // command so they don't lock themselves out.
      if (key === 'sidebar-settings-btn' && !chk.checked) {
        var ok = true;
        try {
          ok = await (uiModule && uiModule.styledConfirm
            ? uiModule.styledConfirm(
                'Hide the Settings cog?\n\nYou can re-open this panel any time by typing /settings in the chat input.',
                { confirmText: 'Hide', cancelText: 'Cancel' }
              )
            : Promise.resolve(window.confirm('Hide the Settings cog?\n\nYou can re-open this panel any time by typing /settings in the chat input.')));
        } catch (_) { ok = false; }
        if (!ok) {
          chk.checked = true;
          return;
        }
        if (uiModule && uiModule.showToast) {
          uiModule.showToast('Settings cog hidden — type /settings to bring it back.', 5000);
        }
      }

      var s = window.loadUIVis();
      s[key] = chk.checked;
      window.saveUIVis(s);
      window.applyUIVis(s);
    });
  });

  modalEl.querySelectorAll('[data-privacy-key]').forEach(function(chk) {
    chk.addEventListener('change', function() {
      if (chk.dataset.privacyKey !== 'sensitive-blur') return;
      localStorage.setItem('openclank-sensitive-blur', chk.checked ? 'on' : 'off');
      window.dispatchEvent(new CustomEvent('odysseus-sensitive-blur-change', {
        detail: { enabled: chk.checked }
      }));
    });
  });

  modalEl.querySelectorAll('[data-copal-notes-setting]').forEach(function(control) {
    control.addEventListener('change', function() {
      if (!_copalModule?.updateNotesSettings) return;
      const key = control.dataset.copalNotesSetting;
      const value = control.type === 'checkbox'
        ? (key === 'completedVisibility' ? (control.checked ? 'hide' : 'show') : control.checked)
        : control.value;
      _copalModule.updateNotesSettings({ [key]:value });
      syncCopalNotesSettings();
    });
  });
  initCopalAppearanceControls();

  // Per-section reset buttons (arrow-circle-back icon in each card's h2).
  // Removes only the keys belonging to this section from the persisted
  // visibility map so other sections keep their user settings.
  modalEl.querySelectorAll('[data-vis-reset]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      var card = btn.closest('.admin-card');
      if (!card) return;
      var keys = Array.from(card.querySelectorAll('[data-ui-key]'))
        .map(function(c) { return c.dataset.uiKey; })
        .filter(Boolean);
      if (!keys.length) return;
      var s = window.loadUIVis ? window.loadUIVis() : {};
      keys.forEach(function(k) { delete s[k]; });
      if (window.saveUIVis) window.saveUIVis(s);
      syncAppearanceCheckboxes();
      syncPrivacyCheckboxes();
      if (window.applyUIVis) window.applyUIVis(s);
    });
  });
}

function syncCopalNotesSettings() {
  if (!modalEl || !_copalModule?.getNotesSettings) return;
  let settings;
  try { settings = _copalModule.getNotesSettings(); } catch (_) { return; }
  modalEl.querySelectorAll('[data-copal-notes-setting]').forEach(function(control) {
    const value = settings[control.dataset.copalNotesSetting];
    if (control.type === 'checkbox') control.checked = control.dataset.copalNotesSetting === 'completedVisibility' ? value === 'hide' : value === true;
    else if (value != null) control.value = String(value);
  });
}

function initCopalAppearanceControls() {
  if (_copalAppearanceRefresh) { _copalAppearanceRefresh(); return; }
  const entries = modalEl?.querySelector('#set-copal-navigation-entries');
  const panels = modalEl?.querySelector('#set-copal-notes-panels');
  const render = () => {
    if (!entries) return;
    let visibility;
    try { visibility = _copalModule?.getEntryVisibility?.(); } catch (_) { visibility = null; }
    entries.replaceChildren();
    if (!visibility) {
      const message = document.createElement('p'); message.textContent = 'Copal navigation is unavailable. Reopen Appearance to retry.'; entries.append(message);
      // Copal initializes its scoped appearance preference asynchronously.
      // Keep the normal Appearance tab live when it is opened during that
      // short window instead of requiring the user to close and reopen it.
      if (_copalModule?.whenReady && entries.dataset.copalReadyPending !== '1') {
        entries.dataset.copalReadyPending = '1';
        _copalModule.whenReady().then(() => {
          delete entries.dataset.copalReadyPending;
          _copalAppearanceRefresh?.();
        }).catch(() => { delete entries.dataset.copalReadyPending; });
      }
      return;
    }
    for (const entry of _copalModule.getAppearanceEntries()) {
      const input = document.createElement('input'); input.type = 'checkbox'; input.checked = visibility[entry.id] !== false; input.dataset.copalEntryId = entry.id;
      input.addEventListener('change', async () => { try { await _copalModule.updateEntryVisibility(entry.id, input.checked); } catch (error) { input.checked = !input.checked; window.uiModule?.showToast?.(error.message); } });
      const row = document.createElement('label'); row.className = 'vis-row'; row.append(document.createElement('span'), Object.assign(document.createElement('span'), { textContent: entry.label }), input, Object.assign(document.createElement('span'), { className: 'vis-switch' }));
      entries.append(row);
    }
  };
  el('set-copal-manage-journals')?.addEventListener('click', async () => {
    const status = el('set-copal-journal-status');
    status.textContent = '';
    status.hidden = true;
    try {
      if (!_copalModule?.manageJournals) throw new Error('Journal settings are unavailable. Select Manage journals to retry.');
      await _copalModule.manageJournals();
    } catch (error) {
      status.textContent = error.message || 'Could not open Manage journals.';
      status.hidden = false;
    }
  });
  modalEl?.querySelectorAll('[data-copal-entry-action]').forEach((button) => button.addEventListener('click', async () => {
    if (!_copalModule?.getEntryVisibility?.()) {
      window.uiModule?.showToast?.('Copal navigation is unavailable. Reopen Appearance to retry.');
      return;
    }
    try {
      if (button.dataset.copalEntryAction === 'show') await _copalModule.setAllEntryVisibility(true);
      else if (button.dataset.copalEntryAction === 'hide') await _copalModule.setAllEntryVisibility(false);
      else await _copalModule.resetEntryVisibility();
      render();
    } catch (error) { window.uiModule?.showToast?.(error.message); }
  }));
  const renderPanels = () => {
    if (!panels) return;
    panels.replaceChildren();
    let panelItems;
    try { panelItems = _copalModule?.getNotesPanels?.(); } catch (_) { panelItems = null; }
    if (!panelItems) {
      const message = document.createElement('p');
      message.className = 'admin-toggle-sub';
      message.textContent = 'Editor panel settings are unavailable. Reopen Appearance to retry.';
      panels.append(message);
      return;
    }
    const customize = document.createElement('button'); customize.type = 'button'; customize.className = 'copal-btn'; customize.textContent = 'Customize Explorer…';
    customize.addEventListener('click', () => { try { _copalModule.customizeExplorer(); } catch (error) { window.uiModule?.showToast?.(error.message); } });
    panels.append(customize);
    for (const item of panelItems) {
      if (['files', 'search'].includes(item.id)) continue;
      const row = document.createElement('div'); row.className = 'settings-row copal-panel-setting';
      const label = document.createElement('span'); label.className = 'settings-label'; label.textContent = item.label;
      const side = document.createElement('select'); side.className = 'settings-select'; side.setAttribute('aria-label', `${item.label} side`);
      for (const allowed of item.allowedSides) side.add(new Option(allowed === 'left' ? 'Left' : 'Right', allowed));
      side.value = item.side; side.disabled = item.allowedSides.length < 2;
      side.addEventListener('change', async () => { await _copalModule.updateNotesPanel(item.id, { side: side.value }); renderPanels(); });
      const visible = document.createElement('input'); visible.type = 'checkbox'; visible.checked = !item.hidden; visible.addEventListener('change', async () => { await _copalModule.updateNotesPanel(item.id, { hidden: !visible.checked }); renderPanels(); });
      const up = document.createElement('button'); up.type = 'button'; up.className = 'copal-btn'; up.innerHTML = uiIcon('chevron-up', 14); up.setAttribute('aria-label', 'Move panel up'); up.disabled = item.hidden; up.addEventListener('click', async () => { await _copalModule.updateNotesPanel(item.id, { move: 'up' }); renderPanels(); });
      const down = document.createElement('button'); down.type = 'button'; down.className = 'copal-btn'; down.innerHTML = uiIcon('chevron-down', 14); down.setAttribute('aria-label', 'Move panel down'); down.disabled = item.hidden; down.addEventListener('click', async () => { await _copalModule.updateNotesPanel(item.id, { move: 'down' }); renderPanels(); });
      row.append(label, side, visible, up, down); panels.append(row);
    }
  };
  _copalAppearanceRefresh = () => { render(); renderPanels(); };
  _copalAppearanceRefresh();
}

function syncAppearanceCheckboxes() {
  var s = window.loadUIVis ? window.loadUIVis() : {};
  var defaultOff = window.UI_VIS_DEFAULT_OFF || new Set();
  modalEl.querySelectorAll('[data-ui-key]').forEach(function(chk) {
    var key = chk.dataset.uiKey;
    chk.checked = key in s ? s[key] !== false : !defaultOff.has(key);
  });
}

function syncPrivacyCheckboxes() {
  modalEl.querySelectorAll('[data-privacy-key="sensitive-blur"]').forEach(function(chk) {
    chk.checked = localStorage.getItem('openclank-sensitive-blur') === 'on';
  });
}

/* ═══════════════════════════════════════════
   SHORTCUTS TAB
   ═══════════════════════════════════════════ */

const SHORTCUT_DEFAULTS = {
  search:         'ctrl+k',
  magic_box:      'f2',
  toggle_sidebar: 'ctrl+b',
  new_session:    'ctrl+alt+n',
  fav_session:    'ctrl+alt+f',
  delete_session: 'ctrl+alt+d',
  cancel:         'escape',
  tts:            'alt+shift+t',
  incognito:      'ctrl+alt+i',
  settings:       'ctrl+,',
  focus_input:    'ctrl+/',
  // Open-tool shortcuts. Calendar is bound by default; the rest are
  // unbound (empty) so the user can assign their own in the panel.
  open_calendar:  'ctrl+alt+c',
  open_compare:   '',
  open_cookbook:  '',
  open_research:  '',
  open_library:   '',
  open_memory:    '',
  open_notes:     '',
  open_tasks:     '',
  open_theme:     '',
  open_usage:     '',
};

const SHORTCUT_ICONS = {
  search:         uiIcon("sparkles",14,{"role":"inherit"}),
  magic_box:      uiIcon("sparkles",14,{"role":"inherit"}),
  toggle_sidebar: uiIcon("menu",14,{"role":"inherit"}),
  new_session:    uiIcon("add",14,{"role":"inherit"}),
  fav_session:    uiIcon("bookmark",14,{"role":"inherit"}),
  delete_session: uiIcon("trash",14,{"role":"inherit"}),
  cancel:         uiIcon("close",14,{"role":"inherit"}),
  tts:            uiIcon("audio",14,{"role":"inherit"}),
  incognito:      uiIcon("eye-off",14,{"role":"inherit"}),
  settings:       uiIcon("settings",14,{"role":"inherit"}),
  focus_input:    uiIcon("chat",14,{"role":"inherit"}),
  open_calendar:  uiIcon("calendar",14,{"role":"inherit"}),
  open_compare:   uiIcon("compare",14,{"role":"inherit"}),
  open_cookbook:  uiIcon("cookbook",14,{"role":"inherit"}),
  open_research:  uiIcon("research",14,{"role":"inherit"}),
  open_library:   uiIcon("library",14,{"role":"inherit"}),
  open_memory:    uiIcon("memory",14,{"role":"inherit"}),
  open_notes:     uiIcon("code",14,{"role":"inherit"}),
  open_tasks:     uiIcon("tasks",14,{"role":"inherit"}),
  open_theme:     uiIcon("hue",14,{"role":"inherit"}),
  open_usage:     uiIcon("usage",14,{"role":"inherit"}),
};

const SHORTCUT_LABELS = {
  search:         'Magic Box',
  magic_box:      'Magic Box (alternate)',
  toggle_sidebar: 'Toggle sidebar',
  new_session:    'New session',
  fav_session:    'Favorite session',
  delete_session: 'Delete session',
  cancel:         'Cancel / close',
  tts:            'Play/stop TTS',
  incognito:      'Toggle incognito',
  settings:       'Toggle Window',
  focus_input:    'Focus chat input',
  open_calendar:  'Open Calendar',
  open_compare:   'Open Compare',
  open_cookbook:  'Open Cookbook',
  open_research:  'Open Deep Research',
  open_library:   'Open Library',
  open_memory:    'Open Memory',
  open_notes:     'Open Editor',
  open_tasks:     'Open Clanker Tasks',
  open_theme:     'Open Theme',
  open_usage:     'Open Usage',
};

const SHORTCUT_CATEGORIES = [
  { name: 'Navigation', keys: ['search', 'magic_box', 'toggle_sidebar', 'focus_input', 'settings'] },
  { name: 'Sessions', keys: ['new_session', 'fav_session', 'delete_session'] },
  { name: 'Tools', keys: ['incognito', 'tts', 'cancel'] },
  { name: 'Open Tools', keys: ['open_calendar', 'open_compare', 'open_cookbook', 'open_research', 'open_library', 'open_memory', 'open_notes', 'open_tasks', 'open_theme', 'open_usage'] },
];

function _formatKeyCaps(combo) {
  return combo.split('+').map(p => {
    let label;
    if (p === 'ctrl') label = 'Ctrl';
    else if (p === 'alt') label = 'Alt';
    else if (p === 'shift') label = 'Shift';
    else if (p === 'meta') label = 'Cmd';
    else if (p === 'escape') label = 'Esc';
    else if (p === ',') label = ',';
    else if (p === '/') label = '/';
    else if (p === 'space') label = 'Space';
    else label = p.charAt(0).toUpperCase() + p.slice(1);
    return `<kbd>${label}</kbd>`;
  }).join('');
}

function _comboFromEvent(e) {
  // Drop a stray AltGr keystroke (e.g. AltGr+E to type €) so it isn't recorded
  // as a bogus ctrl+alt+<char> binding — onKey ignores empty combos. See
  // platform.js for the macOS carve-out and Windows trade-off.
  if (isAltGrEvent(e)) return '';
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  const key = e.key.toLowerCase();
  if (!['control', 'alt', 'shift', 'meta'].includes(key)) {
    parts.push(key === ' ' ? 'space' : key);
  }
  return parts.join('+');
}

async function initShortcuts() {
  const listEl = el('shortcuts-list');
  const resetBtn = el('shortcuts-reset-btn');
  if (!listEl) return;

  // Load saved keybinds
  let keybinds = { ...SHORTCUT_DEFAULTS };
  try {
    const settings = await readAccountSettings();
    if (settings.keybinds) keybinds = { ...keybinds, ...settings.keybinds };
  } catch (e) {}

  function _findConflicts() {
    const comboMap = {};
    for (const [action, combo] of Object.entries(keybinds)) {
      if (!comboMap[combo]) comboMap[combo] = [];
      comboMap[combo].push(action);
    }
    const conflicts = new Set();
    for (const actions of Object.values(comboMap)) {
      if (actions.length > 1) actions.forEach(a => conflicts.add(a));
    }
    return conflicts;
  }

  function render() {
    listEl.innerHTML = '';
    const conflicts = _findConflicts();

    for (const cat of SHORTCUT_CATEGORIES) {
      const catHeader = document.createElement('div');
      catHeader.className = 'shortcut-category';
      catHeader.textContent = cat.name;
      listEl.appendChild(catHeader);

      for (const action of cat.keys) {
        if (!(action in keybinds)) continue;
        const combo = keybinds[action];
        // Unbound shortcuts (empty combo) still render so the user can
        // assign one \u2014 they show a "Set" affordance instead of keycaps.
        const label = SHORTCUT_LABELS[action] || action;
        const icon = SHORTCUT_ICONS[action] || '';
        const isCustom = combo !== (SHORTCUT_DEFAULTS[action] || '');
        const hasConflict = combo && conflicts.has(action);
        const row = document.createElement('div');
        row.className = 'shortcut-row' + (hasConflict ? ' shortcut-conflict' : '');
        row.dataset.action = action;
        const keyContent = combo ? _formatKeyCaps(combo) : '<span class="shortcut-unset">Set</span>';
        row.innerHTML = `
          <span class="shortcut-label"><span class="shortcut-icon">${icon}</span>${esc(label)}${hasConflict ? '<span class="shortcut-warn" title="Duplicate shortcut">' + uiIcon("warning", 12, { role:"inherit" }) + '</span>' : ''}</span>
          <div class="shortcut-controls">
            <span class="shortcut-hint" hidden></span>
            <button class="shortcut-key${combo ? '' : ' shortcut-key-unset'}" data-action="${action}" title="Click to rebind">${keyContent}</button>
            <button class="shortcut-action-btn ${isCustom ? 'is-reset' : ''}" data-action="${action}" title="${isCustom ? 'Reset to default' : 'Confirm'}" style="${isCustom ? '' : 'visibility:hidden'}">
              ${isCustom
                ? uiIcon("restore",13,{"role":"inherit"})
                : uiIcon('check', 13, { role:'inherit' })}
            </button>
          </div>
        `;
        listEl.appendChild(row);
      }
    }

    listEl.querySelectorAll('.shortcut-key').forEach(btn => {
      btn.addEventListener('click', () => startRebind(btn));
    });

    listEl.querySelectorAll('.shortcut-action-btn.is-reset').forEach(btn => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        keybinds[action] = SHORTCUT_DEFAULTS[action];
        saveKeybinds();
        render();
      });
    });
  }

  function startRebind(btn) {
    const action = btn.dataset.action;
    const row = btn.closest('.shortcut-row');
    const actionBtn = row.querySelector('.shortcut-action-btn');
    const hintEl = row.querySelector('.shortcut-hint');

    // Remove any other active rebind
    listEl.querySelectorAll('.shortcut-key.listening').forEach(b => {
      b.classList.remove('listening');
      b.innerHTML = _formatKeyCaps(keybinds[b.dataset.action]);
      const otherRow = b.closest('.shortcut-row');
      const otherAction = otherRow.querySelector('.shortcut-action-btn');
      if (otherAction && !otherAction.classList.contains('is-reset')) otherAction.style.visibility = 'hidden';
    });

    btn.classList.add('listening');
    btn.textContent = 'Press keys...';
    // Show confirm button
    setControlMessage(actionBtn, '\u2713');
    actionBtn.classList.remove('is-reset');
    actionBtn.style.visibility = 'visible';
    actionBtn.title = 'Confirm';
    // Hint: tell the user how to commit / cancel the rebind.
    if (hintEl) {
      hintEl.hidden = false;
      hintEl.textContent = 'press a key';
    }

    let pendingCombo = null;

    // Wire confirm button
    const confirmHandler = () => {
      if (pendingCombo) {
        keybinds[action] = pendingCombo;
        saveKeybinds();
      }
      cleanup();
      render();
    };
    actionBtn.addEventListener('click', confirmHandler, { once: true });

    function onKey(e) {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        cleanup();
        btn.innerHTML = _formatKeyCaps(keybinds[action]);
        const isCustom = keybinds[action] !== SHORTCUT_DEFAULTS[action];
        if (isCustom) {
          actionBtn.innerHTML = uiIcon("restore",13,{"role":"inherit"});
          actionBtn.classList.add('is-reset');
          actionBtn.title = 'Reset to default';
        } else {
          actionBtn.style.visibility = 'hidden';
        }
        return;
      }

      // Enter commits the previewed combo (same as clicking \u2713). Only acts
      // as commit once a combo has been captured \u2014 otherwise it would just
      // try to bind Enter itself.
      if (e.key === 'Enter' && pendingCombo) {
        confirmHandler();
        return;
      }

      const combo = _comboFromEvent(e);
      if (!combo || combo === 'ctrl' || combo === 'alt' || combo === 'shift' || combo === 'ctrl+alt' || combo === 'ctrl+shift' || combo === 'alt+shift' || combo === 'ctrl+alt+shift') return;

      // Preview the combo, wait for confirm
      pendingCombo = combo;
      btn.innerHTML = _formatKeyCaps(combo);
      // Now that a combo is captured, prompt to commit with Enter.
      if (hintEl) setUiIconText(hintEl, 'enter', 'Enter to save', 11);
    }

    function cleanup() {
      btn.classList.remove('listening');
      if (hintEl) { hintEl.hidden = true; hintEl.textContent = ''; }
      document.removeEventListener('keydown', onKey, true);
      actionBtn.removeEventListener('click', confirmHandler);
    }

    document.addEventListener('keydown', onKey, true);
  }

  async function saveKeybinds() {
    try {
      await checkedFetch('/api/auth/settings', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keybinds }),
      });
      // Update global keybinds so they take effect immediately
      window._odysseusKeybinds = keybinds;
      if (uiModule && uiModule.showToast) uiModule.showToast('Shortcut saved');
    } catch (e) {
      console.error('Failed to save keybinds:', e);
    }
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      keybinds = { ...SHORTCUT_DEFAULTS };
      render();
      await saveKeybinds();
      if (uiModule && uiModule.showToast) uiModule.showToast('Shortcuts reset to defaults');
    });
  }

  render();
}

/* ═══════════════════════════════════════════
   INIT & REFRESH
   ═══════════════════════════════════════════ */
function initFullAccessSetting() {
  const profile = el('settings-account-role')?.closest('.admin-card');
  if (!profile) return null;
  const row = document.createElement('div');
  row.hidden = true;
  const label = document.createElement('label');
  label.className = 'settings-row';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.id = 'settings-full-access';
  checkbox.disabled = true;
  label.append('Full access', checkbox);
  const scope = document.createElement('p');
  scope.className = 'admin-toggle-sub';
  scope.textContent = 'Enable models and optional tools for this account. Files, approvals and provider credentials use their existing grants.';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = 'Retry access change';
  retry.hidden = true;
  row.append(label, scope, status, retry);
  profile.append(row);

  let accountId = '', epoch = 0, active = false, attempted;
  const currentAccount = () => document.body?.dataset?.accountId || window.currentAccountId || '';
  function show(data, publish) {
    if (data.authenticated === true) {
      const role = el('settings-account-role');
      const roleLabel = document.createElement('span');
      roleLabel.dataset.i18nKey = data.is_admin ? 'ui.admin' : 'ui.user';
      roleLabel.textContent = data.is_admin ? 'Admin' : 'User';
      role.replaceChildren(roleLabel);
      if (data.is_owner) {
        const owner = document.createElement('span');
        owner.dataset.i18nKey = 'ui.owner';
        owner.textContent = 'Owner';
        role.append(' · ', owner);
      }
      el('settings-account-username').textContent = data.username;
      el('settings-account-avatar').textContent = data.username.charAt(0).toUpperCase();
    }
    accountId = data.account_id || '';
    const eligible = Boolean(accountId && data.full_access?.eligible === true);
    _fullAccessEligible = eligible;
    row.hidden = !eligible;
    checkbox.checked = eligible && data.full_access.enabled === true;
    checkbox.disabled = !eligible;
    if (eligible && publish && data.privileges) {
      const detail = { accountId, privileges: data.privileges };
      document.dispatchEvent(new CustomEvent('openclank:account-privileges-changed', { detail }));
      document.dispatchEvent(new Event('openclank:file-policy-changed'));
      document.dispatchEvent(new Event('openclank:memory-policy-changed'));
    }
  }

  async function change(enabled) {
    if (!accountId || active || !profile.isConnected) return;
    const expected = accountId;
    const revision = epoch;
    const current = () => revision === epoch && profile.isConnected &&
      (!currentAccount() || currentAccount() === expected);
    active = true;
    attempted = enabled;
    checkbox.disabled = true;
    retry.hidden = true;
    status.textContent = 'Changing access…';
    try {
      const result = await fetch('/api/auth/full-access', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Openclank-Account': expected },
        body: JSON.stringify({ enabled }),
      });
      if (!result.ok) throw new Error('Access change unconfirmed');
      const data = await result.json();
      if (!current() || data.account_id !== expected) return;
      show(data, true);
      status.textContent = checkbox.checked ? 'Full access is on.' : 'Full access is off.';
    } catch {
      try {
        const result = await fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' });
        if (!result.ok) throw new Error('Account unavailable');
        const data = await result.json();
        if (!current() || data.account_id !== expected) return;
        show(data, true);
        status.textContent = checkbox.checked
          ? 'Full access is on. The transition could not be confirmed.'
          : 'Full access is off. The transition could not be confirmed.';
      } catch {
        if (!current()) return;
        checkbox.indeterminate = true;
        status.textContent = 'Could not confirm the current access mode.';
      }
      retry.hidden = false;
    } finally {
      if (revision === epoch) active = false;
    }
  }

  checkbox.addEventListener('change', () => {
    checkbox.indeterminate = false;
    void change(checkbox.checked);
  });
  retry.addEventListener('click', () => {
    checkbox.indeterminate = false;
    void change(attempted);
  });
  document.addEventListener('openclank:auth-context-changed', () => {
    for (const id of ['settings-account-username', 'settings-account-role', 'settings-account-avatar']) {
      el(id).replaceChildren();
    }
    epoch++;
    accountId = '';
    _fullAccessEligible = null;
    active = false;
    row.hidden = true;
    checkbox.disabled = true;
    checkbox.indeterminate = false;
    retry.hidden = true;
    status.textContent = '';
    const revision = epoch;
    void fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' })
      .then(result => result.ok ? result.json() : null)
      .then(data => {
        if (data && revision === epoch && (!currentAccount() || currentAccount() === data.account_id)) show(data, false);
      }).catch(() => {});
  });
  return data => {
    if (epoch === 0 && (!currentAccount() || currentAccount() === data.account_id)) show(data, false);
  };
}

async function initGoogleSignin(status) {
  const card = el('settings-google-signin');
  if (!card || !status.google_login_available || !status.account_id) return;
  const headers = { 'X-Openclank-Account': status.account_id };
  const currentAccount = () => !document.body.dataset.accountId || document.body.dataset.accountId === status.account_id;
  const response = await fetch('/api/auth/google/link', { credentials: 'same-origin', headers });
  if (!response.ok || !currentAccount()) return;
  const state = await response.json();
  const form = el('settings-google-form');
  const password = el('settings-google-password');
  const totp = el('settings-google-totp');
  const button = el('settings-google-submit');
  const message = el('settings-google-status');
  if (!currentAccount()) return;
  totp.hidden = el('settings-google-totp-label').hidden = !state.totp_enabled;
  totp.required = state.totp_enabled === true;
  const syncLinked = linked => {
    state.linked = linked;
    button.textContent = linked ? 'Unlink Google account' : 'Link Google account';
  };
  syncLinked(state.linked);
  const url = new URL(window.location.href);
  const outcome = url.searchParams.get('google_link');
  if (outcome) {
    url.searchParams.delete('google_link');
    history.replaceState(null, '', url);
    message.textContent = outcome === 'ok' ? 'Google account linked.' : 'Google account could not be linked.';
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (!currentAccount()) return;
    button.disabled = true;
    message.textContent = '';
    try {
      const action = state.linked ? 'unlink' : 'link';
      const result = await checkedFetch('/api/auth/google/' + action, {
        method: 'POST', credentials: 'same-origin', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password.value, totp_code: totp.value.trim() }),
      });
      const data = await result.json();
      if (!currentAccount()) return;
      if (!result.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Google sign-in update failed');
      if (action === 'link') {
        window.location.assign(data.url);
      } else {
        syncLinked(false);
        message.textContent = 'Google account unlinked.';
      }
    } catch (error) {
      message.textContent = error.message;
    } finally {
      form.reset();
      button.disabled = false;
    }
  };
  card.hidden = false;
}

function initAccount() {
  const showFullAccess = initFullAccessSetting();
  const emptyPasswordRow = el('settings-pw-empty-row');
  const emptyPasswordToggle = el('settings-pw-empty');
  const passwordNew = el('settings-pw-new');
  const passwordConfirm = el('settings-pw-confirm');

  const syncEmptyPasswordChoice = () => {
    const useEmpty = !!emptyPasswordToggle?.checked;
    if (passwordNew) {
      passwordNew.disabled = useEmpty;
      if (useEmpty) passwordNew.value = '';
    }
    if (passwordConfirm) {
      passwordConfirm.disabled = useEmpty;
      if (useEmpty) passwordConfirm.value = '';
    }
  };
  emptyPasswordToggle?.addEventListener('change', syncEmptyPasswordChoice);

  // Populate user info
  fetch('/api/auth/status', { credentials: 'same-origin' })
    .then(r => r.json())
    .then(d => {
      void initGoogleSignin(d).catch(() => {});
      showFullAccess?.(d);
      if (emptyPasswordRow) emptyPasswordRow.style.display = d.is_admin ? 'flex' : 'none';
      if (!d.is_admin && emptyPasswordToggle) {
        emptyPasswordToggle.checked = false;
        syncEmptyPasswordChoice();
      }
    }).catch(() => {});

  // Update password placeholder and policy from server
  fetch('/api/auth/policy', { credentials: 'same-origin' })
    .then(r => r.ok ? r.json() : null)
    .then(policy => {
      if (!policy) return;
      _authPolicy = policy;
      const pwNew = el('settings-pw-new');
      if (pwNew) pwNew.placeholder = `New password (min ${policy.password_min_length})`;
    }).catch(() => {});

  // Change password
  const saveBtn = el('settings-pw-save');
  const msgEl = el('settings-pw-msg');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const cur = el('settings-pw-current').value;
      const useEmpty = !!emptyPasswordToggle?.checked
        && emptyPasswordRow?.style.display !== 'none';
      const nw = useEmpty ? '' : el('settings-pw-new').value;
      const conf = useEmpty ? '' : el('settings-pw-confirm').value;
      msgEl.style.color = '';
      if (!useEmpty && !nw) { msgEl.textContent = 'Enter a new password'; msgEl.style.color = 'var(--red)'; return; }
      if (!useEmpty && nw.length < _authPolicy.password_min_length) { msgEl.textContent = `Min ${_authPolicy.password_min_length} characters`; msgEl.style.color = 'var(--red)'; return; }
      if (!useEmpty && nw !== conf) { msgEl.textContent = 'Passwords don\'t match'; msgEl.style.color = 'var(--red)'; return; }
      saveBtn.disabled = true;
      try {
        const res = await checkedFetch('/api/auth/change-password', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ current_password: cur, new_password: nw })
        });
        if (!res.ok) { const d = await res.json(); throw new Error(d.detail || 'Failed'); }
        msgEl.style.color = 'var(--green)';
        msgEl.textContent = useEmpty ? 'Password set to empty' : 'Password updated';
        el('settings-pw-current').value = '';
        el('settings-pw-new').value = '';
        el('settings-pw-confirm').value = '';
        if (emptyPasswordToggle) emptyPasswordToggle.checked = false;
        syncEmptyPasswordChoice();
      } catch (e) {
        msgEl.style.color = 'var(--red)';
        msgEl.textContent = e.message;
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  // ── Two-Factor Authentication ──
  const tfaContent = el('settings-2fa-content');
  if (tfaContent) {
    async function render2FA() {
      try {
        const res = await checkedFetch('/api/auth/2fa/status', { credentials: 'same-origin' });
        const data = await res.json();
        if (data.enabled) {
          // 2FA is ON — show disable option
          tfaContent.innerHTML = `
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
              <span style="color:var(--color-save-green, #4caf50);font-size:12px;font-weight:600;">${uiIcon("check", 12, { role:"inherit" })} Enabled</span>
              <span style="font-size:11px;opacity:0.5;">Authenticator app required on login</span>
            </div>
            <input id="tfa-disable-pw" type="password" placeholder="Enter password to disable" autocomplete="current-password" style="padding:6px 8px;background:var(--bg);border:1px solid var(--border);border-radius:4px;color:var(--fg);font-family:inherit;font-size:12px;width:100%;box-sizing:border-box;margin-bottom:6px;">
            <div class="settings-row" style="justify-content:flex-end;">
              <span id="tfa-msg" style="font-size:11px;margin-right:auto;"></span>
              <button class="admin-btn-add" id="tfa-disable-btn" style="opacity:0.7;">Disable 2FA</button>
            </div>`;
          el('tfa-disable-btn').addEventListener('click', async () => {
            const pw = el('tfa-disable-pw').value;
            const msg = el('tfa-msg');
            try {
              const r = await checkedFetch('/api/auth/2fa/disable', {
                method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: pw })
              });
              if (!r.ok) { const d = await r.json(); throw new Error(d.detail || 'Failed'); }
              render2FA();
            } catch (e) { msg.textContent = e.message; msg.style.color = 'var(--red)'; }
          });
        } else {
          // 2FA is OFF — show setup button
          tfaContent.innerHTML = `
            <div style="font-size:12px;opacity:0.6;margin-bottom:8px;">Add an extra layer of security with an authenticator app (Aegis, Google Authenticator, etc.)</div>
            <div class="settings-row" style="justify-content:flex-end;">
              <span id="tfa-msg" style="font-size:11px;margin-right:auto;"></span>
              <button class="admin-btn-add" id="tfa-setup-btn">Set Up 2FA</button>
            </div>`;
          el('tfa-setup-btn').addEventListener('click', async () => {
            const msg = el('tfa-msg');
            try {
              const r = await checkedFetch('/api/auth/2fa/setup', { method: 'POST', credentials: 'same-origin' });
              if (!r.ok) { const d = await r.json(); throw new Error(d.detail || 'Failed'); }
              const setup = await r.json();
              const qrCode = safeRasterDataUrl(setup.qr_code);
              // Show QR code + manual secret + verify input
              tfaContent.innerHTML = `
                <div style="text-align:center;margin-bottom:12px;">
                  ${qrCode ? `<img src="${esc(qrCode)}" alt="QR Code" style="border-radius:8px;max-width:200px;">` : ''}
                </div>
                <div style="font-size:11px;opacity:0.5;text-align:center;margin-bottom:8px;">
                  Scan with your authenticator app, or enter manually:
                </div>
                <div style="font-family:monospace;font-size:12px;text-align:center;padding:6px;background:var(--bg);border:1px solid var(--border);border-radius:4px;margin-bottom:12px;word-break:break-all;user-select:all;cursor:text;">${esc(setup.secret)}</div>
                <input id="tfa-verify-code" type="text" placeholder="Enter 6-digit code to verify" autocomplete="one-time-code" inputmode="numeric" maxlength="8" style="width:100%;padding:8px;background:var(--bg);border:1px solid var(--border);border-radius:4px;color:var(--fg);font-family:inherit;font-size:13px;box-sizing:border-box;text-align:center;letter-spacing:3px;margin-bottom:6px;">
                <div class="settings-row" style="justify-content:flex-end;">
                  <span id="tfa-msg" style="font-size:11px;margin-right:auto;"></span>
                  <button class="admin-btn-add" id="tfa-cancel-btn" style="opacity:0.5;">Cancel</button>
                  <button class="admin-btn-add" id="tfa-verify-btn">Verify & Enable</button>
                </div>`;
              el('tfa-verify-code').focus();
              el('tfa-cancel-btn').addEventListener('click', () => render2FA());
              el('tfa-verify-btn').addEventListener('click', async () => {
                const code = el('tfa-verify-code').value.trim();
                const vmsg = el('tfa-msg');
                if (!code) { vmsg.textContent = 'Enter the code'; vmsg.style.color = 'var(--red)'; return; }
                try {
                  const vr = await checkedFetch('/api/auth/2fa/confirm', {
                    method: 'POST', credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ code })
                  });
                  if (!vr.ok) { const d = await vr.json(); throw new Error(d.detail || 'Invalid code'); }
                  const result = await vr.json();
                  // Show backup codes
                  const codes = result.backup_codes || [];
                  tfaContent.innerHTML = `
                    <div style="color:var(--color-save-green, #4caf50);font-size:13px;font-weight:600;margin-bottom:8px;">${uiIcon("check", 12, { role:"inherit" })} 2FA Enabled!</div>
                    <div style="font-size:12px;opacity:0.7;margin-bottom:8px;">Save these backup codes somewhere safe. Each can be used once if you lose your authenticator:</div>
                    <div style="font-family:monospace;font-size:12px;padding:8px;background:var(--bg);border:1px solid var(--border);border-radius:4px;columns:2;column-gap:16px;margin-bottom:8px;">${codes.map(c => '<div style="margin-bottom:2px;">' + c + '</div>').join('')}</div>
                    <button class="admin-btn-add" id="tfa-done-btn">Done</button>`;
                  el('tfa-done-btn').addEventListener('click', () => render2FA());
                } catch (e) { vmsg.textContent = e.message; vmsg.style.color = 'var(--red)'; }
              });
            } catch (e) { msg.textContent = e.message; msg.style.color = 'var(--red)'; }
          });
        }
      } catch (_) {
        tfaContent.innerHTML = '<div style="font-size:11px;opacity:0.4;">Could not load 2FA status</div>';
      }
    }
    render2FA();
  }

  // Logout
  const logoutBtn = el('settings-logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('mouseenter', () => { logoutBtn.style.opacity = '1'; logoutBtn.style.borderColor = 'var(--red)'; logoutBtn.style.color = 'var(--red)'; });
    logoutBtn.addEventListener('mouseleave', () => { logoutBtn.style.opacity = ''; logoutBtn.style.borderColor = ''; logoutBtn.style.color = ''; });
    logoutBtn.addEventListener('click', async () => {
      try { await checkedFetch('/api/auth/logout', { method: 'POST' }); } catch (_) {}
      // SECURITY: wipe unscoped client-side state on logout so the next user
      // doesn't inherit the previous account's session id, last-used model,
      // draft chat input, or cached lists. Owner-namespaced browser preferences
      // remain available when their account signs in again.
      // Keep "openclank-last-user" so the login form remembers the username
      // (if "Remember me" was on). Without this the chat composer pre-loaded
      // the previous user's last model into a fresh session, which read as
      // cross-account leakage.
      try {
        const _keepKeys = new Set(['openclank-last-user']);
        const _toRemove = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          const scopedOwnerState = k?.includes(':scope:');
          if (k && !_keepKeys.has(k) && !scopedOwnerState) _toRemove.push(k);
        }
        _toRemove.forEach(k => localStorage.removeItem(k));
        sessionStorage.clear();
      } catch (_) {}
      window.location.href = '/login';
    });
  }
}

function initAll() {
  modalEl = el('settings-modal');
  // These panels have no controls owned by the shell. Parse their static
  // markup on first Settings open, before binding controls or indexing labels.
  for (const source of modalEl.querySelectorAll('script[data-settings-markup]')) {
    const content = document.createElement('template');
    content.innerHTML = source.textContent;
    mountUiIcons(content.content);
    source.replaceWith(content.content);
  }
  mountAnnotatorSettings(el('settings-annotator'));
  applyOwnershipManifest();
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) applyControlOwnership(node);
      }
    }
  }).observe(modalEl, { childList: true, subtree: true });
  initTabs();
  initHelpLinks();
  initSettingsFinder();
  providerControl.init({
    onCatalogChanged: async () => {
      const picker = Promise.resolve(window.modelsModule?.refreshModels?.(true)).then(() => window.sessionModule?.updateModelPicker?.());
      // The AI model cards are lazy. Until somebody opens that tab there are
      // no controls to refresh, and fetching their endpoint projection here
      // would duplicate providerControl's own connection/model reload.
      const settings = Promise.allSettled([
        _aiEndpointRefreshInFlight, _modelEndpointFetchInFlight, _ownerModelCatalogFetchInFlight,
      ]).then(() => {
        _modelEndpointSnapshotAt = _ownerModelCatalogSnapshotAt = 0;
        if (_aiSettingsInitialized || _aiEndpointRefreshers.size) return refreshAiModelEndpoints();
      });
      await Promise.all([picker, settings]);
    },
  });
  initDrag();
  initClose();
  initOpenPromptModalLink();
  initOpacityToggle();
  initialized = true;
  initSearchSettings();
  initResearchSearchSettings();
  // Agent settings are owner-scoped runtime policy, so regular authenticated
  // users must receive the same load/save/readback path as administrators.
  window.__agentSettingsReady = initAgentSettings();
  initAppearance();
  initShortcuts();
  initAccount();
  initIntegrations();
  initEmailSettings();
  initEmailAccountsSettings();
  initReminderSettings();
  initUnifiedIntegrations();
}

function initAiSettingsOnce() {
  if (_aiSettingsInitialized) return false;
  _aiSettingsInitialized = true;
  // These initializers share _fetchModelEndpoints' in-flight request. Keeping
  // them behind the AI tab means opening Add Models performs only the two
  // providerControl core reads it actually needs.
  initDefaultChat();
  initTeacherModel();
  initUtilityModel();
  initMemoryModel();
  initImageSettings();
  initVisionSettings();
  initTtsSettings();
  initSttSettings();
  if (window._isAdmin) initResearchSettings();
  return true;
}

function activateAiSettings() {
  const initializedNow = initAiSettingsOnce();
  // Each initializer populates itself from the shared first snapshot. On a
  // later visit retain the previous behavior of refreshing every registered
  // AI model picker from the provider API.
  if (!initializedNow) refreshAiModelEndpoints();
  loadDefaultPersonaPanel();
}

function notifyIntegrationsChanged() {
  try {
    window.dispatchEvent(new CustomEvent('odysseus-integrations-changed'));
  } catch (_) {}
}

async function initReminderSettings() {
  const root = el('settings-modal');
  if (!root || !root.querySelector('[data-settings-panel="reminders"]')) return;

  // Public URL field (used for deep-links in outgoing alert emails)
  const pubUrlIn = el('set-app-public-url');
  const pubUrlMsg = el('set-app-public-url-msg');
  if (pubUrlIn) {
    try {
      const s = await readAccountSettings();
      pubUrlIn.value = s.app_public_url || '';
    } catch (_) {}
    let pubDebounce;
    pubUrlIn.addEventListener('input', () => {
      clearTimeout(pubDebounce);
      pubDebounce = setTimeout(async () => {
        try {
          const val = pubUrlIn.value.trim().replace(/\/+$/, '');
          await checkedFetch('/api/auth/settings', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ app_public_url: val }),
          });
          if (pubUrlMsg) {
            pubUrlMsg.textContent = val ? 'Saved' : 'Cleared (deep-links disabled)';
            pubUrlMsg.style.color = 'var(--green,#50fa7b)';
            setTimeout(() => { pubUrlMsg.textContent = ''; }, 2000);
          }
        } catch (_) {
          if (pubUrlMsg) { pubUrlMsg.textContent = 'Save failed'; pubUrlMsg.style.color = 'var(--red)'; }
        }
      }, 600);
    });
  }

  const channelSel = el('set-reminder-channel');
  const emailOpt = el('set-reminder-channel-email-opt');
  const ntfyOpt = el('set-reminder-channel-ntfy-opt');
  const webhookOpt = el('set-reminder-channel-webhook-opt');
  const hint = el('set-reminder-channel-hint');
  const llmToggle = el('set-reminder-llm-toggle');
  // "Integrations" link in the channel-hint copy. Jumps to the
  // Integrations tab so the user can configure the underlying accounts
  // (email, ntfy server) the channel dropdown depends on. Idempotent.
  const openIntgBtn = el('set-reminders-open-integrations');
  if (openIntgBtn && !openIntgBtn.dataset.wired) {
    openIntgBtn.dataset.wired = '1';
    openIntgBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const target = modalEl?.querySelector('[data-settings-tab="integrations"]');
      if (target) target.click();
    });
  }
  if (!channelSel || !llmToggle) return;

  // Detect configured email accounts. The legacy single-account
  // `/api/email/config` endpoint was a no-op stub for most installs;
  // the real per-account list lives at `/api/email/accounts` and is
  // what the Integrations panel manages. Treat the email channel as
  // configured if there's at least one account with SMTP set.
  let emailAccounts = [];
  const smtpAccountReady = (account) => !!(
    account.smtp_host
    && account.smtp_user
    && (account.has_smtp_password || account.oauth_provider === 'google')
  );
  try {
    const res = await checkedFetch('/api/email/accounts', { credentials: 'same-origin' });
    if (res.ok) {
      const d = await res.json();
      emailAccounts = (d.accounts || []).filter(smtpAccountReady);
    }
  } catch (_) {}
  let smtpConfigured = emailAccounts.length > 0;

  if (!smtpConfigured && emailOpt) {
    emailOpt.disabled = true;
    emailOpt.textContent = 'Email (add an account in Integrations)';
  }

  // Detect whether ntfy integration exists — try admin endpoint, fall back to
  // checking if an ntfy integration was saved in settings (non-admin users).
  let ntfyConfigured = false;
  try {
    const res = await checkedFetch('/api/auth/integrations', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      ntfyConfigured = (data.integrations || []).some(
        i => (i.preset === 'ntfy' || (i.name || '').toLowerCase() === 'ntfy') && i.enabled !== false && i.base_url
      );
    }
  } catch (_) {}
  // If admin check failed, check if ntfy was previously selected (trust the saved setting)
  if (!ntfyConfigured) {
    try {
      const s = await readAccountSettings();
      if (s.reminder_channel === 'ntfy') ntfyConfigured = true;
    } catch (_) {}
  }

  if (!ntfyConfigured && ntfyOpt) {
    ntfyOpt.disabled = true;
    ntfyOpt.textContent = 'ntfy (add in Integrations first)';
  }

  // Webhook: available whenever at least one integration with a base_url exists.
  // The user picks which integration to target and supplies a payload template.
  let allIntegrations = [];
  let webhookConfigured = false;
  try {
    const res = await checkedFetch('/api/auth/integrations', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      allIntegrations = (data.integrations || []).filter(i => i.base_url && i.enabled !== false);
      webhookConfigured = allIntegrations.length > 0;
    }
  } catch (_) {}
  if (!webhookConfigured && webhookOpt) {
    webhookOpt.disabled = true;
    webhookOpt.textContent = 'Webhook (add an Integration first)';
  }

  const emailFromRow = el('set-reminder-email-from-row');
  const emailAcctSel = el('set-reminder-email-account');
  const emailToRow = el('set-reminder-email-to-row');
  const emailToIn = el('set-reminder-email-to');
  const ntfyTopicRow = el('set-reminder-ntfy-topic-row');
  const ntfyTopicIn = el('set-reminder-ntfy-topic');
  const webhookIntgRow = el('set-reminder-webhook-intg-row');
  const webhookIntgSel = el('set-reminder-webhook-intg');
  const webhookTemplateRow = el('set-reminder-webhook-template-row');
  const webhookTemplateIn = el('set-reminder-webhook-template');
  const endpointsIn = el('set-reminder-endpoints');
  const endpointsMsg = el('set-reminder-endpoints-msg');
  const endpointsList = el('set-reminder-endpoints-list');
  const addEndpointBtn = el('set-reminder-add-endpoint');
  let endpointDraft = [];

  function endpointValue(row) {
    const channel = String(row.channel || 'browser');
    if (channel === 'email') return row.email_to || '';
    if (channel === 'ntfy') return row.ntfy_topic || '';
    if (channel === 'webhook') return row.webhook_integration_id || '';
    return '';
  }
  const ntfyIntegrations = () => allIntegrations.filter(i =>
    String(i.preset || i.name || '').toLowerCase() === 'ntfy'
  );
  function renderReminderEndpoints() {
    if (!endpointsList) return;
    endpointsList.innerHTML = '';
    endpointDraft.forEach((row, index) => {
      const item = document.createElement('div');
      item.className = 'reminder-endpoint-row';
      item.dataset.index = String(index);
      const channel = document.createElement('select');
      channel.className = 'settings-select reminder-endpoint-channel';
      channel.innerHTML = '<option value="browser">Browser</option><option value="email">Email</option><option value="ntfy">ntfy</option><option value="webhook">Webhook</option>';
      channel.value = row.channel || 'browser';
      const value = document.createElement('input');
      value.className = 'settings-select reminder-endpoint-value';
      value.type = channel.value === 'email' ? 'email' : 'text';
      value.placeholder = channel.value === 'email' ? 'you@example.com' : channel.value === 'ntfy' ? 'topic' : channel.value === 'webhook' ? 'Integration' : 'In-app browser notification';
      value.value = endpointValue(row);
      value.disabled = channel.value === 'browser';
      value.style.display = channel.value === 'email' || channel.value === 'ntfy' ? '' : 'none';
      const account = document.createElement('select');
      account.className = 'settings-select reminder-endpoint-account';
      account.innerHTML = '<option value="">Default account</option>' + emailAccounts.map(a => `<option value="${esc(a.id)}">${esc(a.name || a.from_address || a.imap_user || 'Email account')}</option>`).join('');
      account.value = row.email_account_id || '';
      account.style.display = channel.value === 'email' ? '' : 'none';
      const ntfySelect = document.createElement('select');
      ntfySelect.className = 'settings-select reminder-endpoint-ntfy-integration';
      const ntfyOptions = ntfyIntegrations();
      ntfySelect.innerHTML = '<option value="">Default ntfy server</option>' + ntfyOptions.map(i => `<option value="${esc(i.id)}">${esc(i.name || i.id)}</option>`).join('');
      if (row.ntfy_integration_id && !ntfyOptions.some(i => i.id === row.ntfy_integration_id)) {
        ntfySelect.insertAdjacentHTML('beforeend', `<option value="${esc(row.ntfy_integration_id)}">Unavailable integration</option>`);
      }
      ntfySelect.value = row.ntfy_integration_id || '';
      ntfySelect.style.display = channel.value === 'ntfy' ? '' : 'none';
      const webhookSelect = document.createElement('select');
      webhookSelect.className = 'settings-select reminder-endpoint-webhook-integration';
      webhookSelect.innerHTML = allIntegrations.length
        ? '<option value="">Select integration</option>' + allIntegrations.map(i => `<option value="${esc(i.id)}">${esc(i.name || i.id)}</option>`).join('')
        : '<option value="">No integrations configured</option>';
      if (row.webhook_integration_id && !allIntegrations.some(i => i.id === row.webhook_integration_id)) {
        webhookSelect.insertAdjacentHTML('beforeend', `<option value="${esc(row.webhook_integration_id)}">Unavailable integration</option>`);
      }
      webhookSelect.value = row.webhook_integration_id || '';
      webhookSelect.style.display = channel.value === 'webhook' ? '' : 'none';
      const advanced = document.createElement('details');
      advanced.className = 'reminder-endpoint-advanced';
      advanced.style.display = channel.value === 'webhook' ? '' : 'none';
      const advancedSummary = document.createElement('summary');
      advancedSummary.textContent = 'Advanced payload template (optional)';
      const payload = document.createElement('textarea');
      payload.className = 'settings-select reminder-endpoint-payload';
      payload.rows = 2;
      payload.placeholder = '{"content":"{{title}}: {{message}}"}';
      payload.value = row.webhook_payload_template || '';
      payload.setAttribute('aria-label', 'Optional webhook payload template');
      advanced.append(advancedSummary, payload);
      const enabledLabel = document.createElement('label');
      enabledLabel.className = 'reminder-endpoint-enabled';
      enabledLabel.innerHTML = '<input type="checkbox"> Enabled';
      enabledLabel.querySelector('input').checked = row.enabled !== false;
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'admin-btn-sm reminder-endpoint-remove';
      remove.textContent = 'Remove';
      const moveUp = document.createElement('button');
      moveUp.type = 'button'; moveUp.className = 'admin-btn-sm reminder-endpoint-up';
      moveUp.innerHTML = uiIcon('chevron-up', 14); moveUp.setAttribute('aria-label', 'Move endpoint up'); moveUp.title = 'Move endpoint up'; moveUp.disabled = index === 0;
      const moveDown = document.createElement('button');
      moveDown.type = 'button'; moveDown.className = 'admin-btn-sm reminder-endpoint-down';
      moveDown.innerHTML = uiIcon('chevron-down', 14); moveDown.setAttribute('aria-label', 'Move endpoint down'); moveDown.title = 'Move endpoint down'; moveDown.disabled = index === endpointDraft.length - 1;
      const test = document.createElement('button');
      test.type = 'button'; test.className = 'admin-btn-sm reminder-endpoint-test';
      test.textContent = 'Test';
      const status = document.createElement('span');
      status.className = 'reminder-endpoint-status';
      status.setAttribute('role', 'status');
      item.append(channel, value, account, ntfySelect, webhookSelect, advanced, enabledLabel, moveUp, moveDown, test, remove, status);
      const sync = () => {
        const next = { ...endpointDraft[index], channel: channel.value, enabled: enabledLabel.querySelector('input').checked };
        if (channel.value === 'email') next.email_to = value.value.trim();
        if (channel.value === 'email') next.email_account_id = account.value || '';
        if (channel.value === 'ntfy') next.ntfy_topic = value.value.trim();
        if (channel.value === 'ntfy') next.ntfy_integration_id = ntfySelect.value || '';
        if (channel.value === 'webhook') next.webhook_integration_id = webhookSelect.value || '';
        if (channel.value === 'webhook') next.webhook_payload_template = payload.value.trim();
        endpointDraft[index] = next;
        value.type = channel.value === 'email' ? 'email' : 'text';
        value.disabled = channel.value === 'browser';
        value.style.display = channel.value === 'email' || channel.value === 'ntfy' ? '' : 'none';
        account.style.display = channel.value === 'email' ? '' : 'none';
        ntfySelect.style.display = channel.value === 'ntfy' ? '' : 'none';
        webhookSelect.style.display = channel.value === 'webhook' ? '' : 'none';
        advanced.style.display = channel.value === 'webhook' ? '' : 'none';
        value.placeholder = channel.value === 'email' ? 'you@example.com' : channel.value === 'ntfy' ? 'topic' : channel.value === 'webhook' ? 'Integration' : 'In-app browser notification';
        scheduleEndpointSave(status);
      };
      channel.addEventListener('change', sync);
      value.addEventListener('input', sync);
      account.addEventListener('change', sync);
      ntfySelect.addEventListener('change', sync);
      webhookSelect.addEventListener('change', sync);
      payload.addEventListener('input', sync);
      enabledLabel.querySelector('input').addEventListener('change', sync);
      moveUp.addEventListener('click', () => { if (index > 0) { [endpointDraft[index - 1], endpointDraft[index]] = [endpointDraft[index], endpointDraft[index - 1]]; renderReminderEndpoints(); scheduleEndpointSave(); } });
      moveDown.addEventListener('click', () => { if (index < endpointDraft.length - 1) { [endpointDraft[index + 1], endpointDraft[index]] = [endpointDraft[index], endpointDraft[index + 1]]; renderReminderEndpoints(); scheduleEndpointSave(); } });
      remove.addEventListener('click', () => { endpointDraft.splice(index, 1); renderReminderEndpoints(); scheduleEndpointSave(); });
      test.addEventListener('click', async () => {
        test.disabled = true;
        status.textContent = 'Testing…';
        try {
          const personaSel = el('set-reminder-llm-persona');
          const draft = { ...endpointDraft[index], channel: channel.value };
          const testBody = {
            note_id: 'test-' + Date.now(), title: 'Test Reminder',
            body: 'This is a test reminder to verify this endpoint.',
            channel: draft.channel, llm_synthesis: !!llmToggle.checked,
            llm_persona: personaSel?.value || '',
            ...(draft.channel === 'email' ? { email_to: value.value.trim(), email_account_id: account.value || '' } : {}),
            ...(draft.channel === 'ntfy' ? { ntfy_topic: value.value.trim(), ntfy_integration_id: ntfySelect.value || '' } : {}),
            ...(draft.channel === 'webhook' ? { webhook_integration_id: webhookSelect.value || '', webhook_payload_template: payload.value.trim() } : {}),
          };
          const response = await checkedFetch('/api/notes/fire-reminder', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(testBody) });
          const data = await response.json();
          if (!response.ok) throw new Error(data.detail || 'Test failed');
          const sent = draft.channel === 'email' ? data.email_sent : draft.channel === 'ntfy' ? data.ntfy_sent : draft.channel === 'webhook' ? data.webhook_sent : true;
          if (!sent) throw new Error(data.email_error || data.ntfy_error || data.webhook_error || 'Endpoint did not report delivery');
          status.textContent = 'Test sent'; status.style.color = 'var(--green,#50fa7b)';
        } catch (error) {
          status.textContent = error?.message || 'Test failed'; status.style.color = 'var(--red)';
        } finally { test.disabled = false; }
      });
      endpointsList.append(item);
    });
    if (endpointsIn) endpointsIn.value = JSON.stringify(endpointDraft);
  }
  let endpointSaveTimer;
  function scheduleEndpointSave(statusEl) {
    clearTimeout(endpointSaveTimer);
    if (endpointsMsg) { endpointsMsg.textContent = 'Saving…'; endpointsMsg.style.color = 'var(--fg)'; }
    endpointSaveTimer = setTimeout(async () => {
      const submitted = JSON.stringify(endpointDraft);
      try {
        const response = await save({ reminder_endpoints: { version: 1, endpoints: endpointDraft } });
        // The server assigns deterministic IDs during migration. Adopt them
        // only when no newer edit landed while this save was in flight.
        if (JSON.stringify(endpointDraft) === submitted) {
          const saved = await response.clone().json().catch(() => null);
          const rows = saved?.reminder_endpoints?.endpoints;
          if (Array.isArray(rows)) {
            endpointDraft = rows.map(row => ({ ...row }));
            renderReminderEndpoints();
          }
        }
        if (endpointsMsg) { endpointsMsg.textContent = 'Saved'; endpointsMsg.style.color = 'var(--green,#50fa7b)'; }
        if (statusEl) statusEl.textContent = '';
      } catch (error) {
        if (statusEl) statusEl.textContent = 'Save failed';
      }
    }, 450);
  }
  addEndpointBtn?.addEventListener('click', () => {
    endpointDraft.push({ channel: 'browser', enabled: true });
    renderReminderEndpoints();
    scheduleEndpointSave();
  });

  function populateReminderEmailAccounts(selectedId = '') {
    if (!emailAcctSel) return;
    emailAcctSel.innerHTML = emailAccounts.map(a =>
      `<option value="${a.id}">${esc(a.name || a.from_address || a.imap_user || 'Unnamed')}${a.is_default ? ' (default)' : ''}</option>`
    ).join('');
    const fallback = (emailAccounts.find(a => a.is_default) || emailAccounts[0] || {}).id || '';
    emailAcctSel.value = (selectedId && emailAccounts.some(a => a.id === selectedId)) ? selectedId : fallback;
  }

  function populateWebhookIntegrations(selectedId = '') {
    if (!webhookIntgSel) return;
    webhookIntgSel.innerHTML = allIntegrations.length
      ? allIntegrations.map(i => `<option value="${esc(i.id)}">${esc(i.name || i.id)}</option>`).join('')
      : '<option value="">No integrations configured</option>';
    if (selectedId && allIntegrations.some(i => i.id === selectedId)) webhookIntgSel.value = selectedId;
  }

  function applyReminderChannelAvailability() {
    if (emailOpt) {
      emailOpt.disabled = !smtpConfigured;
      emailOpt.textContent = smtpConfigured ? 'Email' : 'Email (add an account in Integrations)';
    }
    if (ntfyOpt) {
      ntfyOpt.disabled = !ntfyConfigured;
      ntfyOpt.textContent = ntfyConfigured ? 'ntfy' : 'ntfy (add in Integrations first)';
    }
    if (webhookOpt) {
      webhookOpt.disabled = !webhookConfigured;
      webhookOpt.textContent = webhookConfigured ? 'Webhook' : 'Webhook (add an Integration first)';
    }
  }

  async function refreshReminderChannelAvailability() {
    const currentChannel = channelSel.value || 'browser';
    const currentEmailAccount = emailAcctSel?.value || '';
    const currentWebhookIntg = webhookIntgSel?.value || '';
    try {
      const res = await checkedFetch('/api/email/accounts', { credentials: 'same-origin' });
      if (res.ok) {
        const d = await res.json();
        emailAccounts = (d.accounts || []).filter(smtpAccountReady);
      }
    } catch (_) {}
    smtpConfigured = emailAccounts.length > 0;

    ntfyConfigured = false;
    try {
      const res = await checkedFetch('/api/auth/integrations', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        ntfyConfigured = (data.integrations || []).some(
          i => (i.preset === 'ntfy' || (i.name || '').toLowerCase() === 'ntfy') && i.enabled !== false && i.base_url
        );
        allIntegrations = (data.integrations || []).filter(i => i.base_url && i.enabled !== false);
        webhookConfigured = allIntegrations.length > 0;
      }
    } catch (_) {}
    if (!ntfyConfigured) {
      try {
        const s = await readAccountSettings();
        if (s.reminder_channel === 'ntfy') ntfyConfigured = true;
      } catch (_) {}
    }

    applyReminderChannelAvailability();
    populateReminderEmailAccounts(currentEmailAccount);
    populateWebhookIntegrations(currentWebhookIntg);
    if (currentChannel === 'email' && !smtpConfigured) channelSel.value = 'browser';
    else if (currentChannel === 'ntfy' && !ntfyConfigured) channelSel.value = 'browser';
    else if (currentChannel === 'webhook' && !webhookConfigured) channelSel.value = 'browser';
    else channelSel.value = currentChannel;
    if (hint) hint.textContent = CHANNEL_HINTS[channelSel.value] || '';
    syncChannelRows();
  }

  // Populate the "Send from" picker with all configured email accounts.
  populateReminderEmailAccounts();

  function syncChannelRows() {
    const isEmail = channelSel.value === 'email';
    const isWebhook = channelSel.value === 'webhook';
    if (emailFromRow) emailFromRow.style.display = (isEmail && emailAccounts.length > 1) ? 'flex' : 'none';
    if (emailToRow) emailToRow.style.display = isEmail ? 'flex' : 'none';
    if (ntfyTopicRow) ntfyTopicRow.style.display = channelSel.value === 'ntfy' ? 'flex' : 'none';
    if (webhookIntgRow) webhookIntgRow.style.display = isWebhook ? 'flex' : 'none';
    if (webhookTemplateRow) webhookTemplateRow.style.display = isWebhook ? 'flex' : 'none';
  }

  // Browser notifications fire on EVERY reminder (see
  // routes/note_routes.py — the in-app notif is always queued
  // regardless of channel). The hint should make that clear so
  // users don't think they have to choose between channels.
  const CHANNEL_HINTS = {
    browser: 'Reminders appear as browser notifications inside Open Clank.',
    email: 'Reminders are emailed and shown as a browser notification.',
    ntfy: 'Reminders are pushed via ntfy AND shown as a browser notification.',
    webhook: 'Reminders are POSTed to the selected integration AND shown as a browser notification. Use {{title}} and {{message}} in the payload template.',
  };

  applyReminderChannelAvailability();
  if (!channelSel.dataset.integrationRefreshWired) {
    channelSel.dataset.integrationRefreshWired = '1';
    window.addEventListener('odysseus-integrations-changed', () => {
      refreshReminderChannelAvailability().catch(e => console.warn('Failed to refresh reminder channels', e));
    });
  }

  // Default payload templates for known presets — auto-filled when the user
  // picks a matching integration so they don't have to write JSON from scratch.
  // Defined here (before the load block) so both the load path and the change
  // handler can reference it.
  const WEBHOOK_PRESET_TEMPLATES = {
    discord_webhook: '{"embeds": [{"title": "{{title}}", "description": "{{message}}", "color": 5793266}]}',
  };

  try {
    const s = await readAccountSettings();
    let savedChannel = s.reminder_channel || 'browser';
    if (savedChannel === 'email' && !smtpConfigured) savedChannel = 'browser';
    if (savedChannel === 'ntfy' && !ntfyConfigured) savedChannel = 'browser';
    if (savedChannel === 'webhook' && !webhookConfigured) savedChannel = 'browser';
    channelSel.value = savedChannel;
    llmToggle.checked = !!s.reminder_llm_synthesis;
    // Persona dropdown — populate from built-in PROMPT_TEMPLATES (characters)
    // plus any custom character preset. Selected value persists to
    // reminder_llm_persona (backend hook lives in src/notes.py once
    // /api/notes/fire-reminder lands).
    const personaSel = el('set-reminder-llm-persona');
    if (personaSel) {
      try {
        const presetsMod = await import('./presets.js');
        const tpl = presetsMod.PROMPT_TEMPLATES || [];
        const chars = tpl.filter(t => t.isCharacter);
        for (const c of chars) {
          const opt = document.createElement('option');
          opt.value = c.id;
          opt.textContent = c.name;
          personaSel.appendChild(opt);
        }
        // Custom character (single-slot preset)
        try {
          const all = (presetsMod.getAllPresets && presetsMod.getAllPresets()) || {};
          if (all.custom && all.custom.character_name) {
            const opt = document.createElement('option');
            opt.value = 'custom';
            opt.textContent = all.custom.character_name + ' (custom)';
            personaSel.appendChild(opt);
          }
        } catch (_) {}
      } catch (_) {}
      personaSel.value = s.reminder_llm_persona || '';
      personaSel.addEventListener('change', () => {
        save({ reminder_llm_persona: personaSel.value });
      });
    }
    if (emailToIn) emailToIn.value = s.reminder_email_to || '';
    if (ntfyTopicIn) ntfyTopicIn.value = s.reminder_ntfy_topic || 'Reminders';
    populateWebhookIntegrations(s.reminder_webhook_integration_id || '');
    if (webhookTemplateIn) {
      webhookTemplateIn.value = s.reminder_webhook_payload_template || '';
      // If an integration is already selected but no template was ever saved,
      // auto-fill with the preset default so the first test works out of the box.
      if (!webhookTemplateIn.value && webhookIntgSel?.value) {
        const intg = allIntegrations.find(i => i.id === webhookIntgSel.value);
        const tpl = WEBHOOK_PRESET_TEMPLATES[intg?.preset] || '';
        if (tpl) { webhookTemplateIn.value = tpl; save({ reminder_webhook_payload_template: tpl }); }
      }
    }
    if (endpointsIn) {
      const saved = s.reminder_endpoints;
      endpointDraft = Array.isArray(saved)
        ? saved.map(row => ({ ...row }))
        : (saved && Array.isArray(saved.endpoints) ? saved.endpoints.map(row => ({ ...row })) : []);
      renderReminderEndpoints();
      const invalid = saved && Array.isArray(saved.errors) ? saved.errors : [];
      if (invalid.length && endpointsMsg) {
        endpointsMsg.textContent = invalid.join('; ');
        endpointsMsg.style.color = 'var(--red)';
      }
    }
    // Restore the previously-picked email account (if any), otherwise
    // default to the account flagged is_default in the integrations
    // list. Falls through to the first option if neither exists.
    if (emailAcctSel) {
      const savedId = s.reminder_email_account_id;
      populateReminderEmailAccounts(savedId || '');
      if (emailAcctSel.value && emailAcctSel.value !== (savedId || '')) {
        save({ reminder_email_account_id: emailAcctSel.value || null });
      }
    }
    if (hint) hint.textContent = CHANNEL_HINTS[channelSel.value] || '';
    syncChannelRows();
  } catch (e) { console.warn('Failed to load reminder settings', e); }

  async function save(patch) {
    try {
      const response = await checkedFetch('/api/auth/settings', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        let detail = 'Settings save failed';
        try { const payload = await response.json(); detail = payload.detail || detail; } catch (_) {}
        throw new Error(detail);
      }
      return response;
    } catch (e) { console.warn('Failed to save reminder settings', e); throw e; }
  }

  channelSel.addEventListener('change', () => {
    if (hint) hint.textContent = CHANNEL_HINTS[channelSel.value] || '';
    syncChannelRows();
    save({ reminder_channel: channelSel.value });
    // Email reminder bell visibility tracks this — broadcast so the
    // email library can re-evaluate without waiting for a re-open.
    try { window.dispatchEvent(new CustomEvent('odysseus-reminder-channel-changed', { detail: { channel: channelSel.value } })); } catch (_) {}
  });
  if (emailToIn) {
    let emailDebounce;
    emailToIn.addEventListener('input', () => {
      clearTimeout(emailDebounce);
      emailDebounce = setTimeout(() => save({ reminder_email_to: emailToIn.value.trim() }), 600);
    });
  }
  if (emailAcctSel) {
    emailAcctSel.addEventListener('change', () => {
      save({ reminder_email_account_id: emailAcctSel.value || null });
    });
  }
  if (ntfyTopicIn) {
    let topicDebounce;
    ntfyTopicIn.addEventListener('input', () => {
      clearTimeout(topicDebounce);
      topicDebounce = setTimeout(() => save({ reminder_ntfy_topic: ntfyTopicIn.value.trim() || 'reminders' }), 600);
    });
  }
  if (webhookIntgSel) {
    webhookIntgSel.addEventListener('change', () => {
      save({ reminder_webhook_integration_id: webhookIntgSel.value || '' });
      // If the template is empty and we recognise the integration's preset,
      // pre-fill with a sensible default so users can test immediately.
      if (webhookTemplateIn && !webhookTemplateIn.value.trim()) {
        const intg = allIntegrations.find(i => i.id === webhookIntgSel.value);
        const tpl = WEBHOOK_PRESET_TEMPLATES[intg?.preset] || '';
        if (tpl) {
          webhookTemplateIn.value = tpl;
          save({ reminder_webhook_payload_template: tpl });
        }
      }
    });
  }
  if (webhookTemplateIn) {
    let templateDebounce;
    webhookTemplateIn.addEventListener('input', () => {
      clearTimeout(templateDebounce);
      templateDebounce = setTimeout(() => save({ reminder_webhook_payload_template: webhookTemplateIn.value.trim() }), 600);
    });
  }
  // Dim the whole AI Synthesis card when off (matches Vision/Utility/etc.).
  function syncSynthesisDim() {
    const card = llmToggle.closest('.admin-card');
    if (card) card.style.opacity = llmToggle.checked ? '' : '0.45';
  }
  syncSynthesisDim();
  llmToggle.addEventListener('change', () => {
    syncSynthesisDim();
    save({ reminder_llm_synthesis: llmToggle.checked });
  });

  // Test button
  const testBtn = el('set-reminder-test-btn');
  const testMsg = el('set-reminder-test-msg');
  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      if (testMsg) { testMsg.textContent = 'Sending'; testMsg.style.color = 'var(--fg)'; }
      // Whirlpool loader right next to the "Sending" text while it sends.
      let _testSpin = null;
      try {
        const _sp = (await import('./spinner.js')).default;
        _testSpin = _sp.createWhirlpool(14);
        _testSpin.element.style.cssText = 'width:14px;height:14px;margin:0 0 0 7px;display:inline-block;vertical-align:middle;';
        (testMsg || testBtn).insertAdjacentElement('afterend', _testSpin.element);
      } catch (_) {}
      const _stopTestSpin = () => { try { _testSpin && _testSpin.stop(); _testSpin && _testSpin.element.remove(); } catch (_) {} };
      try {
        // Persona picker is in a different scope (Reminders init), look it up
        // by id so we can pass whatever is currently selected on screen.
        const personaSel = el('set-reminder-llm-persona');
        const res = await checkedFetch('/api/notes/fire-reminder', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            note_id: 'test-' + Date.now(),
            title: 'Test Reminder',
            body: 'This is a test reminder to verify your settings are working.',
            channel: channelSel.value,
            // Mirror the in-UI AI Synthesis toggle + persona so the test never
            // races a pending save and lets the user preview changes before
            // hitting Save.
            llm_synthesis: !!(llmToggle && llmToggle.checked),
            llm_persona: (personaSel && personaSel.value) || '',
            ...(channelSel.value === 'webhook' ? {
              webhook_integration_id: webhookIntgSel?.value || '',
              webhook_payload_template: webhookTemplateIn?.value.trim() || '',
            } : {}),
            ...(channelSel.value === 'email' ? {
              email_to: emailToIn?.value.trim() || '',
              email_account_id: emailAcctSel?.value || '',
            } : {}),
            ...(channelSel.value === 'ntfy' ? {
              ntfy_topic: ntfyTopicIn?.value.trim() || '',
            } : {}),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Server error');
        if (channelSel.value === 'email' && !data.email_sent) {
          throw new Error(data.email_error || 'Email reminder was not sent');
        }
        if (channelSel.value === 'ntfy' && !data.ntfy_sent) {
          throw new Error(data.ntfy_error || 'ntfy reminder was not sent');
        }
        if (channelSel.value === 'webhook' && !data.webhook_sent) {
          const activeChannel = data.channel ? ` (server used channel: "${data.channel}")` : '';
          throw new Error((data.webhook_error || 'Webhook reminder was not sent') + activeChannel);
        }
        let status = 'Delivered via ' + channelSel.value;
        if (data.synthesis) status += ' (AI: "' + data.synthesis.slice(0, 60) + '...")';
        if (data.email_sent) status += ' — email sent';
        if (data.ntfy_sent) status += ' — ntfy sent';
        if (data.webhook_sent) status += ' — webhook sent';
        if (testMsg) { testMsg.textContent = status; testMsg.style.color = 'var(--green, #50fa7b)'; }
        // Also fire a browser notification so user can see it
        if ('Notification' in window && Notification.permission === 'granted') {
          try {
            const translate = text => window.openClankI18n?.t(text) ?? text;
            new Notification(translate('Test Reminder'), {
              body: data.synthesis || translate('This is a test reminder.'),
              tag: 'reminder-test',
              icon: '/static/icons/icon-192.png',
            });
          } catch {}
        }
      } catch (e) {
        if (testMsg) { testMsg.textContent = 'Failed: ' + e.message; testMsg.style.color = 'var(--red)'; }
      } finally {
        _stopTestSpin();
        testBtn.disabled = false;
      }
    });
  }
}

async function initEmailAccountsSettings() {
  const root = el('settings-modal');
  if (!root || !root.querySelector('#set-email-open-library-settings')) return;

  el('set-email-open-library-settings')?.addEventListener('click', async () => {
    try {
      const mod = await import('./emailLibrary.js?v=20260722emailfastindex1');
      if (typeof mod.openEmailLibrarySettings === 'function') {
        await mod.openEmailLibrarySettings();
      }
    } catch (e) {
      console.warn('Failed to open Email settings page', e);
    }
  });
  const manageBtn = el('set-email-open-integrations');
  if (manageBtn && manageBtn.dataset.bound !== '1') {
    manageBtn.dataset.bound = '1';
    manageBtn.addEventListener('click', () => { el('unified-intg-add-btn')?.scrollIntoView({block:'center'}); el('unified-intg-add-btn')?.focus({preventScroll:true}); });
  }
  const tasksBtn = el('set-email-open-tasks');
  if (tasksBtn && tasksBtn.dataset.bound !== '1') {
    tasksBtn.dataset.bound = '1';
    tasksBtn.addEventListener('click', async () => {
      try {
        const mod = await import('./tasks.js');
        const openTasks = mod.openTasks || (mod.default && mod.default.openTasks);
        if (typeof openTasks === 'function') openTasks(null, { filter: 'Email' });
        else document.getElementById('tool-tasks-btn')?.click();
      } catch (_) {
        document.getElementById('tool-tasks-btn')?.click();
      }
    });
  }
  const listEl = el('set-email-accounts-list');
  const msgEl = el('set-email-accounts-msg');
  const formEl = el('set-email-accounts-form');
  const addBtn = el('set-email-accounts-add-btn');
  if (!listEl || !addBtn || !formEl) return;

  const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  async function fetchAccounts() {
    const r = await checkedFetch('/api/email/accounts', { credentials: 'same-origin' });
    const d = await r.json();
    return d.accounts || [];
  }

  function renderRow(a) {
    const imap = a.imap_host ? `${a.imap_host}:${a.imap_port}` : '<no IMAP>';
    const badge = a.is_default
      ? '<span style="font-size:9px;text-transform:uppercase;letter-spacing:0.5px;padding:1px 6px;border-radius:3px;background:color-mix(in srgb, var(--accent,#50fa7b) 15%, transparent);color:var(--accent,#50fa7b)">Default</span>'
      : (a.enabled ? '' : '<span style="font-size:9px;text-transform:uppercase;letter-spacing:0.5px;padding:1px 6px;border-radius:3px;opacity:0.4">Disabled</span>');
    return `<div class="email-account-row" data-acc-id="${esc(a.id)}" style="display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border);border-radius:6px">
      <div style="flex:1;min-width:0">
        <div style="font-size:12px;font-weight:600;display:flex;align-items:center;gap:6px">${esc(a.name)} ${badge}</div>
        <div style="font-size:11px;opacity:0.6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(a.imap_user || a.from_address || '')} — ${esc(imap)}</div>
      </div>
      ${a.is_default ? '' : `<button class="admin-btn-sm email-acc-default-btn" style="font-size:10px">Make Default</button>`}
      <button class="admin-btn-sm email-acc-edit-btn" style="font-size:10px">Edit</button>
      <button class="admin-btn-sm email-acc-del-btn" style="font-size:10px;opacity:0.6">Delete</button>
    </div>`;
  }

  async function renderList() {
    const accs = await fetchAccounts();
    if (!accs.length) {
      listEl.innerHTML = '<div style="padding:12px;opacity:0.5;font-size:12px;text-align:center">No email accounts configured</div>';
      return;
    }
    listEl.innerHTML = accs.map(renderRow).join('');
    listEl.querySelectorAll('.email-account-row').forEach(row => {
      const id = row.dataset.accId;
      row.querySelector('.email-acc-default-btn')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        await checkedFetch(`/api/email/accounts/${id}/set-default`, { method: 'POST', credentials: 'same-origin' });
        renderList();
      });
      row.querySelector('.email-acc-edit-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        showForm(accs.find(a => a.id === id));
      });
      row.querySelector('.email-acc-del-btn')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!await window.styledConfirm(`Delete account "${accs.find(a => a.id === id)?.name}"?`, { confirmText: 'Delete', danger: true })) return;
        await checkedFetch(`/api/email/accounts/${id}`, { method: 'DELETE', credentials: 'same-origin' });
        renderList();
      });
    });
  }

  function showForm(existing) {
    const a = existing || {};
    const isEdit = !!existing;
    formEl.style.display = '';
    // Small `?` indicator next to each label. Hover/focus to read the
    // hint via the native `title` tooltip. tabindex makes it
    // keyboard-focusable too.
    const _hint = (tip) =>
      `<span class="eaf-hint" title="${esc(tip)}" aria-label="${esc(tip)}" tabindex="0" `
      + `style="display:inline-block;width:13px;height:13px;border-radius:50%;`
      + `border:1px solid currentColor;font-size:9px;line-height:11px;text-align:center;`
      + `opacity:0.45;margin-left:5px;cursor:help;vertical-align:1px;font-weight:600;">?</span>`;
    // Provider presets — picking one fills host/port/STARTTLS for both
    // IMAP and SMTP. Dovecot is IMAP-only here; the host is intentionally
    // blank because it may live on another machine (DNS, LAN, Tailscale).
    const PROVIDERS = {
      gmail:             { label: 'Gmail',                       imap: { host: 'imap.gmail.com',        port: 993, starttls: false }, smtp: { host: 'smtp.gmail.com',        port: 465 } },
      google_workspace:  { label: 'Google Workspace / .edu',   imap: { host: 'imap.gmail.com',        port: 993, starttls: false }, smtp: { host: 'smtp.gmail.com',        port: 587 }, oauth: 'google' },
      migadu:            { label: 'Migadu',                     imap: { host: 'imap.migadu.com',       port: 993, starttls: false }, smtp: { host: 'smtp.migadu.com',       port: 465 } },
      icloud:            { label: 'iCloud',                     imap: { host: 'imap.mail.me.com',      port: 993, starttls: false }, smtp: { host: 'smtp.mail.me.com',      port: 587 } },
      outlook:           { label: 'Outlook / Office 365',       imap: { host: 'outlook.office365.com', port: 993, starttls: false }, smtp: { host: 'smtp.office365.com',    port: 587 } },
      fastmail:          { label: 'Fastmail',                   imap: { host: 'imap.fastmail.com',     port: 993, starttls: false }, smtp: { host: 'smtp.fastmail.com',     port: 465 } },
      yahoo:             { label: 'Yahoo',                      imap: { host: 'imap.mail.yahoo.com',   port: 993, starttls: false }, smtp: { host: 'smtp.mail.yahoo.com',   port: 465 } },
      dovecot:           { label: 'Dovecot IMAP (no SMTP)',     imap: { host: '',                      port: 31143, starttls: false }, smtp: { host: '',                     port: 465 } },
    };
    const _providerOptions = Object.entries(PROVIDERS)
      .map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`)
      .join('');
    const _smtpSecurity = (acct) => acct?.smtp_security || ((parseInt(acct?.smtp_port || 465) === 587) ? 'starttls' : 'ssl');
    formEl.innerHTML = `
      <h3 style="font-size:12px;margin:0 0 8px">${isEdit ? 'Edit Account' : 'New Account'}</h3>
      <div class="settings-col">
        <div class="settings-row"><label class="settings-label">Provider${_hint('Pick a known provider to auto-fill the IMAP and SMTP host/port. Choose Custom to type your own.')}</label><select id="eaf-provider" class="settings-select"><option value="">Custom…</option>${_providerOptions}</select></div>
        <div id="eaf-provider-note" style="display:none;font-size:11px;line-height:1.5;padding:8px 10px;margin:2px 0 4px;border:1px solid color-mix(in srgb, var(--fg) 15%, transparent);border-left:3px solid var(--accent, var(--red));border-radius:4px;background:color-mix(in srgb, var(--fg) 4%, transparent);"></div>
        <div class="settings-row"><label class="settings-label">Name${_hint('Optional label for this account (e.g. “Work” or “Personal”). Leave blank to use the email address.')}</label><input id="eaf-name" class="settings-input" placeholder="(optional — leave blank to use email)" value="${esc(a.name || '')}"></div>
        <div class="settings-row"><label class="settings-label">Email${_hint('Your email address. Used as the From: header on outgoing mail and as the display label when Name is blank.')}</label><input id="eaf-from" class="settings-input" placeholder="you@example.com" value="${esc(a.from_address || '')}"></div>
        <div class="settings-row"><label class="settings-label">Display Name${_hint('Your name as it appears in the From: field of emails you send, e.g. Jane Smith. Auto-filled from Google during OAuth.')}</label><input id="eaf-display-name" class="settings-input" placeholder="Your Name" value="${esc(a.display_name || '')}"></div>
        <div id="eaf-oauth-section" style="display:none;margin:8px 0;padding:10px;border:1px solid var(--border);border-radius:6px;background:color-mix(in srgb,var(--accent,#50fa7b) 6%,transparent)">
          <div style="font-size:11px;font-weight:600;margin-bottom:6px">Google OAuth2 — required for Workspace / .edu accounts</div>
          <div id="eaf-oauth-status" style="font-size:11px;opacity:0.7;margin-bottom:6px">${a.oauth_provider === 'google' ? uiIcon("check", 12, { role:"inherit" }) + "Connected via Google OAuth" : 'Not connected — click below to authorize'}</div>
          <button type="button" id="eaf-oauth-btn" class="admin-btn-add" style="font-size:11px">${a.oauth_provider === 'google' ? 'Reconnect with Google' : 'Connect with Google'}</button>
        </div>
        <div style="font-size:11px;font-weight:600;opacity:0.6;margin:6px 0 2px">IMAP (Receiving)</div>
        <div class="settings-row"><label class="settings-label">Host${_hint('Your IMAP server, e.g. imap.gmail.com, imap.migadu.com, a LAN host, or a Tailscale IP for Dovecot.')}</label><input id="eaf-imap-host" class="settings-input" value="${esc(a.imap_host || '')}"></div>
        <div class="settings-row"><label class="settings-label">Port${_hint('993 for IMAPS (most providers), 143 for plain or STARTTLS. Local servers often use a custom port like 31143.')}</label><input id="eaf-imap-port" class="settings-input" type="number" value="${esc(a.imap_port || 993)}" style="max-width:100px"></div>
        <div class="settings-row"><label class="settings-label">Username${_hint('Usually your full email address.')}</label><input id="eaf-imap-user" class="settings-input" value="${esc(a.imap_user || '')}"></div>
        <div class="eaf-password-section"><div class="settings-row"><label class="settings-label">Password${_hint('Your IMAP login password. Use an app-specific password if your provider requires 2FA. Outlook / Office 365 generally requires OAuth and will not work with a normal password here.')}</label><input id="eaf-imap-pass" class="settings-input" type="password" placeholder="${isEdit && a.has_imap_password ? '(unchanged)' : ''}"></div></div>
        <div class="settings-row"><label class="settings-label">STARTTLS${_hint('Turn ON for port 143/587 to upgrade plain to TLS. Turn OFF for port 993 (IMAPS — already encrypted) or a local server with no TLS configured.')}</label><label class="admin-switch"><input type="checkbox" id="eaf-imap-starttls" ${a.imap_starttls !== false ? 'checked' : ''}><span class="admin-slider"></span></label></div>
        <div style="font-size:11px;font-weight:600;opacity:0.6;margin:8px 0 2px">SMTP (Sending) <span style="font-weight:normal;opacity:0.7">— optional, leave blank for read-only</span></div>
        <div class="settings-row"><label class="settings-label">Host${_hint('Your outgoing-mail server, e.g. smtp.gmail.com, smtp.migadu.com. Leave blank to make this account read-only.')}</label><input id="eaf-smtp-host" class="settings-input" value="${esc(a.smtp_host || '')}"></div>
        <div class="settings-row"><label class="settings-label">Port${_hint('465 for SSL/SMTPS, 587 for STARTTLS. 25 is usually blocked by ISPs.')}</label><input id="eaf-smtp-port" class="settings-input" type="number" value="${esc(a.smtp_port || 465)}" style="max-width:100px"></div>
        <div class="settings-row"><label class="settings-label">Security${_hint('SSL for port 465, STARTTLS for port 587, or None for local SMTP bridges such as Proton Mail Bridge.')}</label><select id="eaf-smtp-security" class="settings-select"><option value="ssl">SSL</option><option value="starttls">STARTTLS</option><option value="none">None</option></select></div>
        <div class="settings-row"><label class="settings-label">Same as IMAP${_hint('Use the IMAP username and password for SMTP too (this is right for almost every provider). Turn off to enter separate SMTP credentials.')}</label><label class="admin-switch"><input type="checkbox" id="eaf-smtp-same" ${(!isEdit || (a.smtp_user && a.imap_user && a.smtp_user === a.imap_user)) ? 'checked' : ''}><span class="admin-slider"></span></label></div>
        <div class="settings-row eaf-smtp-creds"><label class="settings-label">Username${_hint('Usually the same as your IMAP username (your email address).')}</label><input id="eaf-smtp-user" class="settings-input" value="${esc(a.smtp_user || '')}"></div>
        <div class="settings-row eaf-smtp-creds"><label class="settings-label">Password${_hint('Your SMTP password — often the same as your IMAP password. Outlook / Office 365 generally requires OAuth and will not work with a normal password here.')}</label><input id="eaf-smtp-pass" class="settings-input" type="password" placeholder="${isEdit && a.has_smtp_password ? '(unchanged)' : ''}"></div>
        <div class="settings-row" style="margin-top:10px;align-items:center;">
          <button class="admin-btn-add" id="eaf-save" style="background:var(--red);border-color:var(--red);color:#fff;display:inline-flex;align-items:center;gap:5px;font-weight:600;">
            ${uiIcon("check",11,{"role":"inherit"})}
            ${isEdit ? 'Save' : 'Create'}
          </button>
          <span id="eaf-msg" style="font-size:11px;flex:1;margin-left:8px;"></span>
          <button class="admin-btn-add" id="eaf-cancel" style="opacity:0.7;display:inline-flex;align-items:center;gap:5px;position:relative;top:1px;margin-left:auto;">
            ${uiIcon("close",11,{"role":"inherit"})}
            Cancel
          </button>
        </div>
      </div>
    `;

    // Show/hide OAuth section and password fields based on provider selection.
    function _syncOauthUI(providerKey) {
      const p = PROVIDERS[providerKey];
      const isOauth = !!(p && p.oauth);
      el('eaf-oauth-section').style.display = isOauth ? '' : 'none';
      formEl.querySelectorAll('.eaf-password-section').forEach(r => {
        r.style.display = isOauth ? 'none' : '';
      });
    }

    const eafProviderNotes = {
      outlook: {
        title: 'Outlook / Office 365 needs OAuth',
        body: 'Microsoft disables normal password login for IMAP/SMTP in most Outlook and Microsoft 365 accounts. Open Clank does not support Microsoft OAuth/Graph mail yet, so this preset is only a placeholder for future support.',
      },
    };
    const eafNoteEl = el('eaf-provider-note');
    const _renderEafProviderNote = (key) => {
      const n = eafProviderNotes[key];
      if (!eafNoteEl || !n) {
        if (eafNoteEl) {
          eafNoteEl.style.display = 'none';
          eafNoteEl.innerHTML = '';
        }
        return;
      }
      eafNoteEl.style.display = '';
      eafNoteEl.innerHTML = `<div style="font-weight:600;margin-bottom:3px;">${esc(n.title)}</div><div style="opacity:0.8;">${esc(n.body)}</div>`;
    };

    // Provider preset → autofill host/port/STARTTLS for both halves.
    el('eaf-provider').addEventListener('change', (e) => {
      _renderEafProviderNote(e.target.value);
      const p = PROVIDERS[e.target.value];
      if (!p) { _syncOauthUI(''); return; }
      el('eaf-imap-host').value = p.imap.host;
      el('eaf-imap-port').value = p.imap.port;
      el('eaf-imap-starttls').checked = !!p.imap.starttls;
      el('eaf-smtp-host').value = p.smtp.host;
      el('eaf-smtp-port').value = p.smtp.port;
      el('eaf-smtp-security').value = p.smtp.security || ((parseInt(p.smtp.port || 465) === 587) ? 'starttls' : 'ssl');
      _syncOauthUI(e.target.value);
    });

    // Init OAuth UI for accounts already connected via OAuth.
    if (a.oauth_provider === 'google') _syncOauthUI('google_workspace');

    // "Connect with Google" button — save the account first, then redirect to OAuth.
    el('eaf-oauth-btn').addEventListener('click', async () => {
      // Must save the account first to get an account_id to pass to the OAuth flow.
      const body = {
        name: el('eaf-name').value.trim() || el('eaf-from').value.trim(),
        from_address: el('eaf-from').value.trim(),
        imap_host: el('eaf-imap-host').value.trim(),
        imap_port: parseInt(el('eaf-imap-port').value) || 993,
        imap_user: el('eaf-imap-user').value.trim(),
        imap_starttls: el('eaf-imap-starttls').checked,
        smtp_host: el('eaf-smtp-host').value.trim(),
        smtp_port: parseInt(el('eaf-smtp-port').value) || 587,
        smtp_user: el('eaf-imap-user').value.trim(),
      };
      if (!body.name) { el('eaf-msg').textContent = 'Enter a Name or Email first'; el('eaf-msg').style.color = 'var(--red)'; return; }
      const url = isEdit ? `/api/email/accounts/${a.id}` : '/api/email/accounts';
      const method = isEdit ? 'PUT' : 'POST';
      const r = await checkedFetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json();
      if (!d.ok) { el('eaf-msg').textContent = d.error || 'Save failed'; el('eaf-msg').style.color = 'var(--red)'; return; }
      const accId = isEdit ? a.id : d.id;
      window.location.href = `/api/email/oauth/google/authorize?account_id=${encodeURIComponent(accId)}`;
    });
    el('eaf-smtp-security').value = _smtpSecurity(a);

    // "Same as IMAP" toggle — hide the SMTP creds rows when on. The save
    // handler copies the IMAP user/password into SMTP at submit time.
    const _syncSmtpSame = () => {
      const same = el('eaf-smtp-same').checked;
      formEl.querySelectorAll('.eaf-smtp-creds').forEach(r => {
        r.style.display = same ? 'none' : '';
      });
    };
    el('eaf-smtp-same').addEventListener('change', _syncSmtpSame);
    _syncSmtpSame();

    el('eaf-cancel').addEventListener('click', () => { formEl.style.display = 'none'; });
    el('eaf-save').addEventListener('click', async () => {
      const body = {
        name: el('eaf-name').value.trim(),
        from_address: el('eaf-from').value.trim(),
        display_name: el('eaf-display-name').value.trim(),
        imap_host: el('eaf-imap-host').value.trim(),
        imap_port: parseInt(el('eaf-imap-port').value) || 993,
        imap_user: el('eaf-imap-user').value.trim(),
        imap_starttls: el('eaf-imap-starttls').checked,
        smtp_host: el('eaf-smtp-host').value.trim(),
        smtp_port: parseInt(el('eaf-smtp-port').value) || 465,
        smtp_security: el('eaf-smtp-security').value,
        smtp_user: el('eaf-smtp-user').value.trim(),
      };
      if (el('eaf-imap-pass').value) body.imap_password = el('eaf-imap-pass').value;
      if (el('eaf-smtp-pass').value) body.smtp_password = el('eaf-smtp-pass').value;
      // "Same as IMAP" toggle — copy IMAP username/password into SMTP at
      // save time, so the hidden SMTP-creds rows don't matter. We only
      // mirror the password if the user actually typed an IMAP one
      // (otherwise SMTP keeps whatever it already had on the server).
      if (el('eaf-smtp-same').checked) {
        body.smtp_user = body.imap_user;
        if (body.imap_password) body.smtp_password = body.imap_password;
      }
      // Name is optional — fall back to the From address so the list view
      // still has a label to render. Only refuse if both are blank.
      if (!body.name) body.name = body.from_address;
      if (!body.name) { el('eaf-msg').textContent = 'Need at least a Name or Email'; el('eaf-msg').style.color = 'var(--red)'; return; }

      try {
        const url = isEdit ? `/api/email/accounts/${a.id}` : '/api/email/accounts';
        const method = isEdit ? 'PUT' : 'POST';
        const r = await checkedFetch(url, {
          method, credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const d = await r.json();
        if (d.ok || d.id) {
          el('eaf-msg').textContent = 'Saved';
          el('eaf-msg').style.color = 'var(--green,#50fa7b)';
          setTimeout(() => { formEl.style.display = 'none'; renderList(); }, 400);
        } else {
          el('eaf-msg').textContent = d.error || 'Save failed';
          el('eaf-msg').style.color = 'var(--red)';
        }
      } catch (e) {
        el('eaf-msg').textContent = 'Error: ' + e.message;
        el('eaf-msg').style.color = 'var(--red)';
      }
    });
  }

  addBtn.addEventListener('click', () => showForm(null));
  await renderList();
}

async function initEmailSettings() {
  const root = el('settings-modal');
  if (!root || !root.querySelector('#set-email-open-library-settings')) return;

  const styleKey = () => {
    const account = String(window.__odysseusActiveEmailAccount || '').trim();
    return account ? `openclank-email-writing-style:${account}` : 'openclank-email-writing-style';
  };
  const styleEl = el('set-email-style');
  const emailAccountSuffix = () => {
    const account = String(window.__odysseusActiveEmailAccount || '').trim();
    return account ? `?account_id=${encodeURIComponent(account)}` : '';
  };

  // The account/CardDAV config endpoints can be slow when remote mail servers
  // are cold. Populate the Writing Style box independently so saved prose does
  // not appear seconds after the panel opens.
  try {
    const cachedStyle = localStorage.getItem(styleKey());
    if (styleEl && cachedStyle !== null && !styleEl.value) styleEl.value = cachedStyle;
  } catch (_) {}

  const loadWritingStyle = async () => {
    try {
      const res = await checkedFetch('/api/email/style');
      const data = await res.json();
      const style = data.style || '';
      if (styleEl) styleEl.value = style;
      try { localStorage.setItem(styleKey(), style); } catch (_) {}
    } catch (_) {}
  };
  loadWritingStyle();

  // Load current email config
  try {
    const res = await checkedFetch('/api/email/config');
    const cfg = await res.json();
    if (el('set-email-imap-host')) el('set-email-imap-host').value = cfg.imap_host || '';
    if (el('set-email-imap-port')) el('set-email-imap-port').value = cfg.imap_port || '';
    if (el('set-email-imap-user')) el('set-email-imap-user').value = cfg.imap_user || '';
    if (el('set-email-imap-pass')) el('set-email-imap-pass').value = ''; // never prefill
    if (el('set-email-smtp-host')) el('set-email-smtp-host').value = cfg.smtp_host || '';
    if (el('set-email-smtp-port')) el('set-email-smtp-port').value = cfg.smtp_port || '';
    if (el('set-email-smtp-user')) el('set-email-smtp-user').value = cfg.smtp_user || '';
    if (el('set-email-smtp-pass')) el('set-email-smtp-pass').value = '';
    if (el('set-email-from')) el('set-email-from').value = cfg.from_address || '';
  } catch (_) {}

  // Load contacts config
  try {
    const res = await checkedFetch('/api/contacts/config');
    const cfg = await res.json();
    if (el('set-carddav-url')) el('set-carddav-url').value = cfg.url || '';
    if (el('set-carddav-user')) el('set-carddav-user').value = cfg.username || '';
    if (el('set-carddav-pass')) el('set-carddav-pass').value = '';
  } catch (_) {}

  // Save email config
  el('set-email-save')?.addEventListener('click', async () => {
    const msg = el('set-email-msg');
    if (msg) msg.textContent = 'Saving...';
    const data = {
      imap_host: el('set-email-imap-host').value,
      imap_port: parseInt(el('set-email-imap-port').value) || 0,
      imap_user: el('set-email-imap-user').value,
      smtp_host: el('set-email-smtp-host').value,
      smtp_port: parseInt(el('set-email-smtp-port').value) || 0,
      smtp_user: el('set-email-smtp-user').value,
      email_from: el('set-email-from').value,
    };
    const imapPass = el('set-email-imap-pass').value;
    const smtpPass = el('set-email-smtp-pass').value;
    if (imapPass) data.imap_password = imapPass;
    if (smtpPass) data.smtp_password = smtpPass;
    try {
      const res = await checkedFetch('/api/email/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      const result = await res.json();
      if (msg) setControlMessage(msg, result.success ? '✓ Saved' : (result.error || 'Failed'));
      setTimeout(() => { if (msg) msg.textContent = ''; }, 3000);
    } catch (e) {
      if (msg) msg.textContent = 'Failed';
    }
  });

  // Save CardDAV config
  el('set-carddav-save')?.addEventListener('click', async () => {
    const msg = el('set-carddav-msg');
    if (msg) msg.textContent = 'Saving...';
    const data = {
      carddav_url: el('set-carddav-url').value,
      carddav_username: el('set-carddav-user').value,
    };
    const pass = el('set-carddav-pass').value;
    if (pass) data.carddav_password = pass;
    try {
      const res = await checkedFetch('/api/contacts/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      const result = await res.json();
      if (msg) setControlMessage(msg, result.success ? '✓ Saved' : (result.error || 'Failed'));
      setTimeout(() => { if (msg) msg.textContent = ''; }, 3000);
    } catch (e) {
      if (msg) msg.textContent = 'Failed';
    }
  });

  // Extract writing style
  el('set-email-style-extract')?.addEventListener('click', async () => {
    const btn = el('set-email-style-extract');
    const msg = el('set-email-style-msg');
    btn.disabled = true;
    // Render whirlpool + label inside the status area (same pattern as
    // the "Find" / network-discover button in Add Models).
    let wp = null;
    if (msg) {
      msg.className = '';
      msg.innerHTML = '';
      try {
        const sp = window.spinnerModule || (await import('./spinner.js')).default;
        wp = sp.createWhirlpool(16);
        wp.element.style.cssText = 'display:inline-block;vertical-align:middle;margin:0 8px 0 0;';
        const wrap = document.createElement('span');
        wrap.style.cssText = 'display:inline-flex;align-items:center;';
        wrap.appendChild(wp.element);
        const txt = document.createElement('span');
        txt.textContent = 'Analyzing your sent emails…';
        txt.style.cssText = 'font-size:12px;opacity:0.7;';
        wrap.appendChild(txt);
        msg.appendChild(wrap);
      } catch (_) {
        msg.textContent = 'Analyzing your sent emails…';
      }
    }
    try {
      const res = await checkedFetch('/api/email/extract-style', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sample_count: 15 }),
      });
      const data = await res.json();
      if (data.success && data.style) {
        if (styleEl) styleEl.value = data.style;
        try { localStorage.setItem(styleKey(), data.style); } catch (_) {}
        if (msg) setControlMessage(msg, '✓ Style extracted');
      } else {
        if (msg) msg.textContent = data.error || 'Failed';
      }
    } catch (e) {
      if (msg) msg.textContent = 'Failed to extract';
    } finally {
      if (wp && wp.destroy) { try { wp.destroy(); } catch (_) {} }
      btn.disabled = false;
      setTimeout(() => { if (msg) msg.textContent = ''; }, 5000);
    }
  });

  // Save writing style manually
  el('set-email-style-save')?.addEventListener('click', async () => {
    const msg = el('set-email-style-msg');
    if (msg) msg.textContent = 'Saving...';
    try {
      const style = styleEl ? styleEl.value : '';
      const res = await checkedFetch('/api/email/style', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ style }),
      });
      const result = await res.json();
      if (result.success) {
        try { localStorage.setItem(styleKey(), style); } catch (_) {}
      }
      if (msg) setControlMessage(msg, result.success ? '✓ Saved' : 'Failed');
      setTimeout(() => { if (msg) msg.textContent = ''; }, 3000);
    } catch (e) {
      if (msg) msg.textContent = 'Failed';
    }
  });
}

async function initIntegrations() {
  const listEl = el('integrations-list');
  const formCard = el('integration-form-card');
  const addBtn = el('intg-add-btn');
  if (!listEl || !formCard) return;

  const presetSel = el('intg-preset');
  const nameIn = el('intg-name');
  const urlIn = el('intg-url');
  const authTypeSel = el('intg-auth-type');
  const authHeaderRow = el('intg-auth-header-row');
  const authHeaderIn = el('intg-auth-header');
  const keyIn = el('intg-key');
  const descIn = el('intg-description');
  const saveBtn = el('intg-save-btn');
  const cancelBtn = el('intg-cancel-btn');
  const testBtn = el('intg-test-btn');
  const statusEl = el('intg-status');
  const formTitle = el('integration-form-title');

  let editingId = null;
  let presets = {};

  // Presets where the secret is embedded in the URL — no separate key or
  // auth header is used, so hiding those fields avoids confusion.
  const URL_AUTH_PRESETS = ['discord_webhook'];

  // Toggle auth header + key row visibility based on auth type and preset.
  function syncAuthRow() {
    const v = authTypeSel.value;
    authHeaderRow.style.display = (v === 'header' || v === 'query') ? 'flex' : 'none';
    if (v === 'query') authHeaderIn.placeholder = 'api_key';
    else authHeaderIn.placeholder = 'X-Auth-Token';
    const keyRow = keyIn?.closest('.settings-row');
    if (keyRow) keyRow.style.display = URL_AUTH_PRESETS.includes(presetSel?.value) ? 'none' : '';
  }
  authTypeSel.addEventListener('change', syncAuthRow);

  // Load presets
  try {
    const res = await checkedFetch('/api/auth/integrations/presets', { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      presets = data.presets || {};
      for (const [key, preset] of Object.entries(presets)) {
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = preset.name || key;
        presetSel.appendChild(opt);
      }
    }
  } catch (e) {}

  // Preset auto-fill
  presetSel.addEventListener('change', () => {
    const p = presets[presetSel.value];
    if (!p) return;
    nameIn.value = p.name || '';
    authTypeSel.value = p.auth_type || 'none';
    authHeaderIn.value = p.auth_header || '';
    descIn.value = p.description || '';
    syncAuthRow();
  });

  // Render list
  async function renderList() {
    try {
      const res = await checkedFetch('/api/auth/integrations', { credentials: 'same-origin' });
      if (!res.ok) { listEl.innerHTML = '<div style="padding:12px;opacity:0.5;font-size:12px;">Admin access required</div>'; return; }
      const data = await res.json();
      const items = data.integrations || [];
      if (!items.length) {
        listEl.innerHTML = '<div style="padding:12px;opacity:0.5;font-size:12px;text-align:center;">No integrations configured</div>';
        return;
      }
      listEl.innerHTML = items.map(i => `
        <div class="admin-card" style="display:flex;align-items:center;gap:10px;margin-bottom:6px;">
          <div style="flex:1;min-width:0;">
            <div style="font-size:13px;font-weight:600;">${_esc(i.name || i.id)}</div>
            <div style="font-size:11px;opacity:0.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${_esc(i.base_url || '')}</div>
          </div>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button class="admin-btn-sm intg-edit-btn" data-id="${i.id}" style="font-size:11px;">Edit</button>
            <button class="admin-btn-sm intg-del-btn" data-id="${i.id}" style="font-size:11px;opacity:0.6;">Del</button>
          </div>
        </div>
      `).join('');
      listEl.querySelectorAll('.intg-edit-btn').forEach(b => b.addEventListener('click', () => startEdit(b.dataset.id)));
      listEl.querySelectorAll('.intg-del-btn').forEach(b => b.addEventListener('click', () => doDelete(b.dataset.id)));
    } catch (e) { listEl.innerHTML = '<div style="padding:12px;color:var(--red);font-size:12px;">Failed to load</div>'; }
  }

  function _esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  // Start editing
  async function startEdit(id) {
    editingId = id;
    formTitle.textContent = 'Edit Integration';
    // Fetch full data (with unmasked key from a dedicated edit fetch — we'll just load what we have)
    try {
      const res = await checkedFetch('/api/auth/integrations', { credentials: 'same-origin' });
      const data = await res.json();
      const item = (data.integrations || []).find(i => i.id === id);
      if (!item) return;
      presetSel.value = item.preset || '';
      nameIn.value = item.name || '';
      urlIn.value = item.base_url || '';
      authTypeSel.value = item.auth_type || 'none';
      authHeaderIn.value = item.auth_header || '';
      keyIn.value = ''; // masked — user re-enters if changing
      keyIn.placeholder = item.api_key ? 'Leave blank to keep current' : 'API key or token';
      descIn.value = item.description || '';
      syncAuthRow();
      formCard.style.display = '';
    } catch (e) {}
  }

  // Show add form
  addBtn.addEventListener('click', () => {
    editingId = null;
    formTitle.textContent = 'Add Integration';
    presetSel.value = '';
    nameIn.value = '';
    urlIn.value = '';
    authTypeSel.value = 'header';
    authHeaderIn.value = '';
    keyIn.value = '';
    keyIn.placeholder = 'API key or token';
    descIn.value = '';
    statusEl.textContent = '';
    syncAuthRow();
    formCard.style.display = '';
  });

  cancelBtn.addEventListener('click', () => {
    formCard.style.display = 'none';
    statusEl.textContent = '';
  });

  // Save
  saveBtn.addEventListener('click', async () => {
    const payload = {
      name: nameIn.value.trim(),
      base_url: urlIn.value.trim().replace(/\/+$/, ''),
      auth_type: authTypeSel.value,
      auth_header: authHeaderIn.value.trim(),
      description: descIn.value.trim(),
    };
    if (presetSel.value) payload.preset = presetSel.value;
    if (keyIn.value.trim()) payload.api_key = keyIn.value.trim();
    if (!payload.name) { statusEl.textContent = 'Name required'; statusEl.style.color = 'var(--red)'; return; }
    if (!payload.base_url) { statusEl.textContent = 'URL required'; statusEl.style.color = 'var(--red)'; return; }

    try {
      const url = editingId ? `/api/auth/integrations/${editingId}` : '/api/auth/integrations';
      const method = editingId ? 'PUT' : 'POST';
      const res = await checkedFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), credentials: 'same-origin' });
      if (res.ok) {
        statusEl.textContent = 'Saved';
        statusEl.style.color = 'var(--green, #98c379)';
        formCard.style.display = 'none';
        await renderList();
        notifyIntegrationsChanged();
      } else {
        const err = await res.json().catch(() => ({}));
        statusEl.textContent = err.detail || 'Save failed';
        statusEl.style.color = 'var(--red)';
      }
    } catch (e) {
      statusEl.textContent = 'Error saving';
      statusEl.style.color = 'var(--red)';
    }
  });

  // Test
  testBtn.addEventListener('click', async () => {
    if (!editingId) { statusEl.textContent = 'Save first, then test'; statusEl.style.color = 'var(--fg)'; return; }
    statusEl.textContent = 'Testing...';
    statusEl.style.color = 'var(--fg)';
    try {
      const res = await checkedFetch(`/api/auth/integrations/${editingId}/test`, { method: 'POST', credentials: 'same-origin' });
      const data = await res.json();
      statusEl.textContent = data.message || (data.ok ? 'OK' : 'Failed');
      statusEl.style.color = data.ok ? 'var(--green, #98c379)' : 'var(--red)';
    } catch (e) {
      statusEl.textContent = 'Connection failed';
      statusEl.style.color = 'var(--red)';
    }
  });

  // Delete
  async function doDelete(id) {
    if (!await window.styledConfirm('Delete this integration?', { confirmText: 'Delete', danger: true })) return;
    try {
      await checkedFetch(`/api/auth/integrations/${id}`, { method: 'DELETE', credentials: 'same-origin' });
      if (editingId === id) { formCard.style.display = 'none'; editingId = null; }
      await renderList();
      notifyIntegrationsChanged();
    } catch (e) {}
  }

  syncAuthRow();
  renderList();
}

/* ══ Unified Integrations ══ */

const INTG_TYPES = {
  api:     { label: 'API',     icon: uiIcon("link",14,{"role":"inherit"}) },
  caldav:  { label: 'CalDAV',  icon: uiIcon("calendar",14,{"role":"inherit"}) },
  contacts: { label: 'Contacts', icon: uiIcon("contact",14,{"role":"inherit"}) },
  carddav: { label: 'CardDAV', icon: uiIcon("contact",14,{"role":"inherit"}) },
  email:   { label: 'Email',   icon: uiIcon("email",14,{"role":"inherit"}) },
  mcp:     { label: 'MCP',     icon: uiIcon("model",14,{"role":"inherit"}) },
  codex:   { label: 'Codex',   icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 10.696.453a6.023 6.023 0 0 0-5.75 4.172 6.061 6.061 0 0 0-3.946 2.945 6.024 6.024 0 0 0 .742 7.099 5.98 5.98 0 0 0 .516 4.911 6.046 6.046 0 0 0 6.51 2.9A5.996 5.996 0 0 0 13.26 23.547a6.023 6.023 0 0 0 5.75-4.172 6.061 6.061 0 0 0 3.946-2.945 6.024 6.024 0 0 0-.674-6.609zM13.26 21.047a4.508 4.508 0 0 1-2.886-1.041l.143-.082 4.793-2.769a.777.777 0 0 0 .391-.676V10.34l2.026 1.17a.072.072 0 0 1 .039.061v5.596a4.532 4.532 0 0 1-4.506 4.48zM3.968 17.64a4.473 4.473 0 0 1-.537-3.018l.143.086 4.793 2.769a.79.79 0 0 0 .782 0l5.852-3.379v2.34a.072.072 0 0 1-.029.062l-4.845 2.796a4.532 4.532 0 0 1-6.159-1.656zM2.804 7.922a4.49 4.49 0 0 1 2.348-1.973V11.6a.778.778 0 0 0 .391.676l5.852 3.378-2.026 1.17a.072.072 0 0 1-.068 0L4.456 14.03a4.532 4.532 0 0 1-1.652-6.108zm16.423 3.823L13.375 8.367l2.026-1.17a.072.072 0 0 1 .068 0l4.845 2.796a4.525 4.525 0 0 1-.7 8.08V12.42a.778.778 0 0 0-.387-.676zm2.015-3.025l-.143-.086-4.793-2.769a.79.79 0 0 0-.782 0L9.672 9.243V6.903a.072.072 0 0 1 .029-.062l4.845-2.796a4.525 4.525 0 0 1 6.696 4.675zM8.598 12.66L6.57 11.49a.072.072 0 0 1-.039-.061V5.833a4.525 4.525 0 0 1 7.413-3.48l-.143.082-4.793 2.769a.777.777 0 0 0-.391.676l-.019 6.78zm1.1-2.379l2.607-1.505 2.607 1.505v3.01l-2.607 1.505-2.607-1.505z"/></svg>' },
  claude:  { label: 'Claude',  icon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z"/></svg>' },
  vault:   { label: 'Vault',   icon: uiIcon("lock",14,{"role":"inherit"}) },
};

// Config shared by the Codex Agent and Claude Agent forms. Both use the same
// scope-gated /api/codex/* backend; this just parameterizes the UI label,
// default token name, and the per-agent install commands.
const AGENT_CONFIGS = {
  codex: {
    label: 'Codex Agent',
    word: 'Codex',
    namePrefix: 'codex agent',
    defaultName: 'Codex Agent',
    pluginPath: '/api/codex/plugin.zip',
    setupDescription: 'Downloads a plugin bundle and registers it.',
    buildSetup: (origin, token) => `export OPENCLANK_URL=${origin}
export OPENCLANK_API_TOKEN='${token}'
mkdir -p ~/plugins
curl -fsSL -H "Authorization: Bearer $OPENCLANK_API_TOKEN" "$OPENCLANK_URL/api/codex/plugin.zip" -o /tmp/openclank-codex-plugin.zip
python3 -m zipfile -e /tmp/openclank-codex-plugin.zip ~/plugins
python3 - <<'PY'
import json
from pathlib import Path

p = Path.home() / ".agents" / "plugins" / "marketplace.json"
p.parent.mkdir(parents=True, exist_ok=True)
if p.exists():
    data = json.loads(p.read_text())
else:
    data = {"name": "personal", "interface": {"displayName": "Personal"}, "plugins": []}

data.setdefault("name", "personal")
data.setdefault("interface", {}).setdefault("displayName", "Personal")
plugins = data.setdefault("plugins", [])
entry = {
    "name": "openclank",
    "source": {"source": "local", "path": "./plugins/openclank"},
    "policy": {"installation": "AVAILABLE", "authentication": "ON_INSTALL"},
    "category": "Productivity",
}
data["plugins"] = [item for item in plugins if item.get("name") not in ("openclank", "odysseus")] + [entry]
p.write_text(json.dumps(data, indent=2) + "\\n")
PY
codex plugin add openclank@personal
python3 ~/plugins/openclank/scripts/openclank_api.py capabilities`,
  },
  claude: {
    label: 'Claude Agent',
    word: 'Claude',
    namePrefix: 'claude agent',
    defaultName: 'Claude Agent',
    pluginPath: '/api/claude/plugin.zip',
    setupDescription: 'Downloads a plugin bundle and registers it.',
    buildSetup: (origin, token) => `export OPENCLANK_URL=${origin}
export OPENCLANK_API_TOKEN='${token}'
mkdir -p ~/.claude
curl -fsSL -H "Authorization: Bearer $OPENCLANK_API_TOKEN" "$OPENCLANK_URL/api/claude/plugin.zip" -o /tmp/openclank-claude-skill.zip
python3 -m zipfile -e /tmp/openclank-claude-skill.zip ~/.claude/
python3 ~/.claude/skills/openclank/scripts/openclank_api.py capabilities`,
  },
};

let _unifiedInited = false;

async function initUnifiedIntegrations() {
  if (_unifiedInited) return;
  _unifiedInited = true;

  const listEl = el('unified-integrations-list');
  const formEl = el('unified-intg-form');
  const addBtn = el('unified-intg-add-btn');
  if (!listEl) return;
  let integrationNotice = '';

  // Hide the "+ Add Integration" button whenever the per-type create form
  // is open so it doesn't compete visually with the in-progress form.
  // Many call sites toggle formEl.style.display directly; observe instead
  // of patching every one of them.
  if (formEl && addBtn && addBtn.parentElement && !formEl._addBtnObserved) {
    formEl._addBtnObserved = true;
    const addBtnWrap = addBtn.parentElement;
    const _syncAddBtnWrap = () => {
      const formOpen = formEl.style.display && formEl.style.display !== 'none';
      addBtnWrap.style.display = formOpen ? 'none' : '';
    };
    new MutationObserver(_syncAddBtnWrap).observe(formEl, { attributes: true, attributeFilter: ['style'] });
    _syncAddBtnWrap();
  }

  function _openEmailSettings() {
    open('email');
  }

  async function fetchAll() {
    const [apiRes, calRes, cardRes, contactsRes, emailAccountsRes, mcpRes, vaultRes, tokenRes, calendarsRes] = await Promise.all([
      fetch('/api/auth/integrations', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : { integrations: [] }).catch(() => ({ integrations: [] })),
      fetch('/api/calendar/config/accounts', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : { accounts: [] }).catch(() => ({ accounts: [] })),
      fetch('/api/contacts/config', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
      fetch('/api/contacts/list', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : { contacts: [], count: 0 }).catch(() => ({ contacts: [], count: 0 })),
      fetch('/api/email/accounts', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : { accounts: [] }).catch(() => ({ accounts: [] })),
      window._isAdmin ? fetch('/api/mcp/servers', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : []).catch(() => []) : Promise.resolve([]),
      fetch('/api/vault/config', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
      window._isAdmin ? fetch('/api/tokens', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : []).catch(() => []) : Promise.resolve([]),
      fetch('/api/calendar/calendars', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : { calendars: [] }).catch(() => ({ calendars: [] })),
    ]);
    const items = [];
    // API integrations
    for (const intg of (apiRes.integrations || [])) {
      items.push({ type: 'api', id: intg.id, name: intg.name || 'Unnamed', detail: intg.base_url || '', enabled: intg.enabled !== false, data: intg });
    }
    // CalDAV — one card per account
    for (const acc of (calRes.accounts || [])) {
      items.push({ type: 'caldav', id: acc.id, name: acc.label || 'Calendar (CalDAV)', detail: acc.url, enabled: true, data: acc });
    }
    // Contacts import first, then the optional CardDAV sync account.
    const contactCount = Number(contactsRes.count || (contactsRes.contacts || []).length || 0);
    if (contactCount > 0) {
      items.push({
        type: 'contacts',
        id: '__contacts__',
        name: 'Contacts Import',
        detail: `${contactCount} contact${contactCount === 1 ? '' : 's'}`,
        enabled: true,
        data: contactsRes,
      });
    }
    if (cardRes.url) {
      items.push({
        type: 'carddav',
        id: '__carddav__',
        name: 'Contacts (CardDAV)',
        detail: cardRes.url,
        enabled: true,
        data: cardRes,
      });
    }
    // Email — one entry per EmailAccount row
    for (const acc of (emailAccountsRes.accounts || [])) {
      const label = acc.name + (acc.is_default ? ' (default)' : '');
      const detail = [acc.from_address || acc.imap_user, acc.imap_host].filter(Boolean).join(' — ');
      items.push({ type: 'email', id: acc.id, name: label, detail, enabled: acc.enabled !== false, data: acc });
    }
    // MCP servers
    const mcpList = Array.isArray(mcpRes) ? mcpRes : (mcpRes.servers || []);
    for (const srv of mcpList) {
      const statusText = srv.needs_oauth ? 'needs auth' : srv.status === 'connected' ? `${srv.enabled_tool_count}/${srv.tool_count} tools` : srv.status === 'error' ? 'error' : 'disconnected';
      items.push({ type: 'mcp', id: srv.id || srv.name, name: srv.name || 'MCP Server', detail: statusText, enabled: srv.is_enabled !== false, data: srv });
    }
    for (const tok of (Array.isArray(tokenRes) ? tokenRes : [])) {
      const scopes = tok.scopes || [];
      const lowerName = (tok.name || '').toLowerCase();
      let agentType = null;
      if (lowerName.startsWith('claude agent')) agentType = 'claude';
      else if (lowerName.startsWith('codex agent')) agentType = 'codex';
      else if (scopes.some(s => String(s || '').startsWith('todos:') || String(s || '').startsWith('email:') || String(s || '').startsWith('documents:'))) {
        // Legacy / un-prefixed scoped tokens fall back to Codex for backwards compat.
        agentType = 'codex';
      }
      if (!agentType) continue;
      const detail = `${tok.token_prefix || 'token'}... - ${scopes.join(', ') || 'chat'}`;
      items.push({ type: agentType, id: tok.id, name: tok.name || (agentType === 'claude' ? 'Claude Agent' : 'Codex Agent'), detail, enabled: true, data: tok });
    }
    // Vaultwarden removed as an integration option.
    return items;
  }

  function renderCard(item) {
    const t = INTG_TYPES[item.type] || INTG_TYPES.api;
    // Static enabled/disabled indicator — same dot every integration
    // type gets. (The clickable glow-on-test variant for email was
    // removed earlier; this matches the API/CalDAV/MCP pattern.)
    const statusDot = item.enabled
      ? '<span style="width:8px;height:8px;border-radius:50%;background:var(--color-success,#50fa7b);flex-shrink:0;--notif-glow:var(--color-success,#50fa7b);animation:cookbook-notif-pulse 2s ease-in-out infinite;" title="Active"></span>'
      : '<span style="width:8px;height:8px;border-radius:50%;background:var(--fg);opacity:0.3;flex-shrink:0" title="Disabled"></span>';
    return `<div class="intg-card" data-intg-id="${item.id}" data-intg-type="${item.type}" style="display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:color-mix(in srgb, var(--fg) 3%, transparent);margin-bottom:6px;cursor:pointer;transition:all 0.15s;" title="Click to edit">
      <span style="color:var(--accent, var(--red));flex-shrink:0">${t.icon}</span>
      <div style="flex:1;min-width:0">
        <div style="font-size:12px;font-weight:600;display:flex;align-items:center;gap:6px">${item.name} <span style="font-size:9px;text-transform:uppercase;letter-spacing:0.5px;padding:1px 5px;border:1px solid color-mix(in srgb, var(--accent, var(--red)) 50%, transparent);border-radius:3px;color:var(--accent, var(--red));background:color-mix(in srgb, var(--accent, var(--red)) 12%, transparent);">${t.label}</span></div>
        <div style="font-size:11px;opacity:0.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${item.detail || ''}</div>
      </div>
      ${statusDot}
      <button class="admin-btn-sm intg-del-btn" data-intg-id="${item.id}" data-intg-type="${item.type}" data-intg-name="${(item.name || '').replace(/"/g, '&quot;')}" title="Remove" style="background:none;border:none;padding:4px;cursor:pointer;color:var(--red);opacity:0.55;display:inline-flex;align-items:center;justify-content:center;">
        ${uiIcon("trash",13,{"role":"inherit"})}
      </button>
    </div>`;
  }

  async function renderList() {
    const items = await fetchAll();
    const noticeHtml = integrationNotice ? `
      <div class="intg-followup-note" style="display:flex;align-items:center;gap:8px;padding:8px 10px;margin-bottom:8px;border:1px solid color-mix(in srgb, var(--accent, var(--red)) 35%, transparent);border-left:3px solid var(--accent, var(--red));border-radius:5px;background:color-mix(in srgb, var(--accent, var(--red)) 8%, transparent);font-size:11px;">
        <span style="flex:1;line-height:1.35">${integrationNotice}</span>
        <button type="button" class="admin-btn-sm intg-open-email-settings" style="white-space:nowrap;">Email settings</button>
      </div>` : '';
    if (items.length === 0) {
      listEl.innerHTML = noticeHtml + '<div style="padding:12px;opacity:0.5;font-size:12px;text-align:center">No integrations configured</div>';
    } else {
      listEl.innerHTML = noticeHtml + items.map(renderCard).join('');
    }
    listEl.querySelector('.intg-open-email-settings')?.addEventListener('click', (e) => {
      e.stopPropagation();
      _openEmailSettings();
    });
    // Wire edit clicks
    listEl.querySelectorAll('.intg-card').forEach(card => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('.intg-del-btn')) return;
        const type = card.dataset.intgType;
        const id = card.dataset.intgId;
        // Toggle a class instead of mutating inline borderColor — the
        // inline border shorthand made the reset unreliable, leaving
        // stale accent borders on previously-clicked cards.
        listEl.querySelectorAll('.intg-card.intg-card-active').forEach(c => c.classList.remove('intg-card-active'));
        card.classList.add('intg-card-active');
        showForm(type, id);
      });
    });
    // Wire delete
    listEl.querySelectorAll('.intg-del-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const intgName = btn.dataset.intgName || 'this integration';
        if (!await window.styledConfirm(`Remove "${intgName}"?`, { confirmText: 'Remove', danger: true })) return;
        const type = btn.dataset.intgType;
        const id = btn.dataset.intgId;
        try {
          if (type === 'api') await checkedFetch(`/api/auth/integrations/${id}`, { method: 'DELETE', credentials: 'same-origin' });
          else if (type === 'caldav') await checkedFetch(`/api/calendar/config/accounts/${id}`, { method: 'DELETE', credentials: 'same-origin' });
          else if (type === 'contacts') {
            await checkedFetch('/api/contacts/clear', { method: 'DELETE', credentials: 'same-origin' });
          }
          else if (type === 'carddav') {
            await checkedFetch('/api/contacts/config', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ carddav_url: '', carddav_username: '', carddav_password: '' }) });
          }
          else if (type === 'email') await checkedFetch(`/api/email/accounts/${id}`, { method: 'DELETE', credentials: 'same-origin' });
          else if (type === 'mcp') { await checkedFetch(`/api/mcp/servers/${id}`, { method: 'DELETE', credentials: 'same-origin' }); void refreshReadyNativeCatalog(); }
          else if (type === 'codex' || type === 'claude') await checkedFetch(`/api/tokens/${id}`, { method: 'DELETE', credentials: 'same-origin' });
          else if (type === 'vault') await checkedFetch('/api/vault/logout', { method: 'POST', credentials: 'same-origin' });
        } catch (_) {}
        formEl.style.display = 'none';
        await renderList();
        notifyIntegrationsChanged();
      });
    });
  }

  function showForm(type, editId) {
    formEl.style.display = '';
    if (type === 'api') showApiForm(editId);
    else if (type === 'caldav') showCalDavForm(editId);
    else if (type === 'contacts' || type === 'carddav') showCardDavForm();
    else if (type === 'email') showEmailForm(editId);
    else if (type === 'mcp') showMcpForm(editId);
    else if (type === 'codex') showAgentForm('codex', editId);
    else if (type === 'claude') showAgentForm('claude', editId);
    else if (type === 'vault') showVaultForm();
  }

  // ── API form ──
  async function showApiForm(editId) {
    let presets = {};
    try {
      const r = await checkedFetch('/api/auth/integrations/presets', { credentials: 'same-origin' });
      if (r.ok) { const d = await r.json(); presets = d.presets || {}; }
    } catch (_) {}
    const presetEntries = Object.entries(presets);
    // Same `?` hint helper as the email form. Native title tooltip,
    // tabbable for keyboard users. Inline-styled so it doesn't need
    // a CSS dependency.
    const _apiHint = (tip) =>
      `<span class="uf-hint" title="${esc(tip.replace(/<[^>]+>/g, ''))}" aria-label="${esc(tip.replace(/<[^>]+>/g, ''))}" tabindex="0" `
      + `style="display:inline-block;width:13px;height:13px;border-radius:50%;`
      + `border:1px solid currentColor;font-size:9px;line-height:11px;text-align:center;`
      + `opacity:0.45;margin-left:5px;cursor:help;vertical-align:1px;font-weight:600;">?</span>`;
    // Real <select> instead of <datalist>: datalists are silently
    // suppressed in Firefox when autocomplete="off" is on the input,
    // and they're patchy on mobile browsers. A native select renders
    // the same everywhere and makes the available options visible
    // without needing the user to type.
    const sortedPresets = presetEntries.sort((a, b) => (a[1].name || a[0]).localeCompare(b[1].name || b[0]));
    const selectOpts = sortedPresets
      .map(([k, p]) => `<option value="${k}">${esc(p.name || k)}</option>`)
      .join('');
    // Letter-in-brand-color logo for each API preset; outline plug icon for
    // "Custom (no preset)". Matches the email-provider dropdown pattern.
    const _apiLetter = (letter, bg) => `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" style="flex-shrink:0"><circle cx="12" cy="12" r="11" fill="${bg}"/><text x="12" y="16.5" font-size="13" font-weight="700" text-anchor="middle" fill="#fff" font-family="system-ui,sans-serif">${letter}</text></svg>`;
    const _apiCustomIco = uiIcon("link",16,{"role":"inherit","style":"flex-shrink:0;opacity:0.7"});
    const API_PRESET_LOGO = {
      miniflux:        _apiLetter('M', '#214c87'),
      gitea:           _apiLetter('G', '#609926'),
      linkding:        _apiLetter('L', '#1f2937'),
      home_assistant:  _apiLetter('H', '#41bdf5'),
      ntfy:            _apiLetter('n', '#317f43'),
      vaultwarden:     _apiLetter('V', '#175ddc'),
      freshrss:        _apiLetter('R', '#ef6c00'),
    };
    const _apiIconFor = (k) => {
      if (!k) return _apiCustomIco;
      if (API_PRESET_LOGO[k]) return API_PRESET_LOGO[k];
      const first = (presets[k]?.name || k).trim().charAt(0).toUpperCase() || '?';
      return _apiLetter(first, '#6b7280');
    };
    const _apiRows = [['', 'Custom (no preset)'], ...sortedPresets.map(([k, p]) => [k, p.name || k])]
      .map(([k, label]) => `<button type="button" class="ufapi-option" data-value="${esc(k)}" style="display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;background:transparent;border:0;color:var(--fg);font:inherit;cursor:pointer;text-align:left;">${_apiIconFor(k)}<span>${esc(label)}</span></button>`).join('');
    formEl.innerHTML = `
      <div class="admin-card" style="margin-top:8px">
        <h2 style="font-size:13px;display:flex;align-items:center;gap:6px;">${uiIcon("link",14,{"role":"inherit","style":"color:var(--accent, var(--red));flex-shrink:0;"})}API Integration</h2>
        <div class="settings-col">
          <div class="settings-row"><label class="settings-label">Preset</label>
            <div style="position:relative;flex:1;min-width:0;">
              <select id="uf-api-preset" tabindex="-1" aria-hidden="true" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;"><option value="">Custom (no preset)</option>${selectOpts}</select>
              <button type="button" id="uf-api-preset-trigger" class="settings-select" style="display:flex;align-items:center;gap:10px;cursor:pointer;text-align:left;width:100%;padding-right:24px;position:relative;">
                <span class="ufapi-icon" style="display:inline-flex;align-items:center;">${_apiCustomIco}</span>
                <span class="ufapi-label" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Custom (no preset)</span>
                <span aria-hidden="true" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);opacity:0.5;font-size:10px;pointer-events:none;">▾</span>
              </button>
              <div id="uf-api-preset-menu" style="display:none;position:absolute;top:calc(100% + 2px);left:0;right:0;z-index:1000;background:var(--panel);border:1px solid var(--border);border-radius:6px;max-height:340px;overflow-y:auto;box-shadow:0 6px 18px rgba(0,0,0,0.25);">${_apiRows}</div>
            </div>
          </div>
          <div class="settings-row"><label class="settings-label">Name</label><input id="uf-api-name" class="settings-input" placeholder="My Service"></div>
          <div class="settings-row"><label class="settings-label">Base URL</label><input id="uf-api-url" class="settings-input" placeholder="http://localhost:8080"></div>
          <div id="uf-api-ntfy-hint" style="display:none;font-size:11px;line-height:1.35;opacity:0.68;margin:-2px 0 2px 106px;"></div>
          <div class="settings-row"><label class="settings-label">Auth${_apiHint('How this service expects the credential to be sent. <b>Bearer</b> = sends "Authorization: Bearer YOUR_KEY" (most modern APIs, ntfy, OpenAI-style). <b>Header</b> = sends YOUR_KEY verbatim under a header name you choose (Miniflux uses X-Auth-Token). <b>Basic</b> = HTTP basic auth (user:pass). <b>None</b> = the API is open / no auth.')}</label><select id="uf-api-auth" class="settings-input"><option value="bearer">Bearer (most common)</option><option value="header">Header</option><option value="basic">Basic</option><option value="none">None</option></select></div>
          <div class="settings-row" id="uf-api-header-row"><label class="settings-label">Header${_apiHint('The HTTP header name the key goes under (Miniflux: X-Auth-Token; most others: Authorization). Only used when Auth = Header.')}</label><input id="uf-api-header" class="settings-input" placeholder="X-Auth-Token"></div>
          <div class="settings-row"><label class="settings-label">API Key${_apiHint('The secret token the service issued you (generated in its admin panel / settings). Used to prove your identity on each request. Required for any Auth mode except None.')}</label><input id="uf-api-key" class="settings-input" type="password" placeholder="Token/key"></div>
          <div class="settings-row" style="margin-top:10px;align-items:center;justify-content:flex-end;gap:6px;">
            <span id="uf-api-msg" style="font-size:11px;flex:1;margin-right:8px"></span>
            <button class="admin-btn-add" id="uf-api-test" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Test</button>
            <button class="admin-btn-add" id="uf-api-save" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));font-weight:600;">Save</button>
            <button class="admin-btn-add" id="uf-api-cancel" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Cancel</button>
          </div>
        </div>
      </div>`;
    // Custom preset dropdown wire-up (hidden select stays as data source).
    (() => {
      const trig = el('uf-api-preset-trigger');
      const menu = el('uf-api-preset-menu');
      const sel = el('uf-api-preset');
      if (!trig || !menu || !sel) return;
      const lbl = trig.querySelector('.ufapi-label');
      const ico = trig.querySelector('.ufapi-icon');
      const _setFromKey = (k) => {
        const row = menu.querySelector(`.ufapi-option[data-value="${k}"]`);
        const text = row?.querySelector('span')?.textContent || 'Custom (no preset)';
        if (lbl) lbl.textContent = text;
        if (ico) ico.innerHTML = _apiIconFor(k);
      };
      // Menu is reused (hidden, not recreated). close() hides it and tears down
      // its outside-click listener + Escape-stack entry; bindMenuDismiss is
      // re-registered fresh on each open (see _open).
      let _close = () => { menu.style.display = 'none'; };
      const _open = () => {
        menu.style.display = 'block';
        const tRect = trig.getBoundingClientRect();
        const mRect = menu.getBoundingClientRect();
        const below = window.innerHeight - tRect.bottom;
        const above = tRect.top;
        if (mRect.height > below && above > below) { menu.style.top = 'auto'; menu.style.bottom = 'calc(100% + 2px)'; }
        else { menu.style.top = 'calc(100% + 2px)'; menu.style.bottom = 'auto'; }
        _close = bindMenuDismiss(menu, () => { menu.style.display = 'none'; }, (ev) => !menu.contains(ev.target) && ev.target !== trig);
      };
      trig.addEventListener('click', (e) => { e.stopPropagation(); menu.style.display === 'block' ? _close() : _open(); });
      menu.querySelectorAll('.ufapi-option').forEach(btn => {
        btn.addEventListener('mouseenter', () => { btn.style.background = 'color-mix(in srgb, var(--fg) 8%, transparent)'; });
        btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const k = btn.dataset.value || '';
          sel.value = k;
          _setFromKey(k);
          _close();
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        });
      });
      _setFromKey(sel.value || '');
    })();

    const preset = el('uf-api-preset'), name = el('uf-api-name'), url = el('uf-api-url'), auth = el('uf-api-auth'), header = el('uf-api-header'), key = el('uf-api-key'), ntfyHint = el('uf-api-ntfy-hint');
    let _editId = editId && editId !== 'new' ? editId : null;
    // Load existing
    if (_editId) {
      try {
        const r = await checkedFetch('/api/auth/integrations', { credentials: 'same-origin' });
        const d = await r.json();
        const item = (d.integrations || []).find(i => i.id === _editId);
        if (item) { name.value = item.name || ''; url.value = item.base_url || ''; auth.value = item.auth_type || 'none'; header.value = item.auth_header || ''; }
      } catch (_) {}
    }
    // Native <select>: the option `value` is the preset key directly, so
    // no typed-name → key lookup is needed (datalist-era leftover).
    const _applyPreset = () => {
      const p = presets[preset.value];
      const isNtfy = preset.value === 'ntfy' || (p && (p.name || '').toLowerCase() === 'ntfy');
      const isUrlAuth = preset.value === 'discord_webhook'; // secret embedded in URL — no key/auth fields needed
      if (ntfyHint) {
        ntfyHint.style.display = isNtfy ? 'block' : 'none';
        if (isNtfy) {
          ntfyHint.innerHTML = 'Enter the ntfy server URL Open Clank can reach. Examples: <code>http://127.0.0.1:8091</code>, <code>http://100.x.y.z:8091</code>, or <code>https://ntfy.example.com</code>.';
        }
      }
      if (url) {
        url.placeholder = isNtfy ? 'http://127.0.0.1:8091' : isUrlAuth ? 'https://discord.com/api/webhooks/...' : 'http://localhost:8080';
      }
      // For presets that embed the secret in the URL, hide auth/key/header rows
      // so users aren't confused into thinking they need to fill them in.
      const keyRow = key?.closest('.settings-row');
      const authRow = auth?.closest('.settings-row');
      const headerRow = el('uf-api-header-row');
      if (keyRow) keyRow.style.display = isUrlAuth ? 'none' : '';
      if (authRow) authRow.style.display = isUrlAuth ? 'none' : '';
      if (headerRow) headerRow.style.display = isUrlAuth ? 'none' : '';
      if (!p) return;
      name.value = p.name || '';
      auth.value = p.auth_type || 'none';
      header.value = p.auth_header || '';
    };
    preset.addEventListener('change', _applyPreset);
    _applyPreset();
    el('uf-api-cancel').addEventListener('click', () => { formEl.style.display = 'none'; });
    el('uf-api-save').addEventListener('click', async () => {
      const presetKey = preset.value || undefined;
      const nameValue = name.value.trim();
      const urlValue = url.value.trim();
      if (!nameValue) { el('uf-api-msg').textContent = 'Name required'; el('uf-api-msg').style.color = 'var(--red)'; return; }
      if (!urlValue) { el('uf-api-msg').textContent = 'Base URL required'; el('uf-api-msg').style.color = 'var(--red)'; return; }
      const body = { name: nameValue, base_url: urlValue, auth_type: auth.value, auth_header: header.value, preset: presetKey };
      if (key.value) body.api_key = key.value;
      try {
        const u = _editId ? `/api/auth/integrations/${_editId}` : '/api/auth/integrations';
        const m = _editId ? 'PUT' : 'POST';
        const r = await checkedFetch(u, { method: m, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!r.ok) throw new Error();
        const saved = await r.json().catch(() => null);
        // If this was a create, capture the new ID so Test works
        // immediately without needing a form reopen. The POST response
        // shape is {ok, integration: {id, ...}} — saved.id at the top
        // level would silently miss, leaving Test perpetually stuck on
        // "Save first" until the form was reopened.
        if (!_editId && saved) _editId = saved.integration?.id || saved.id;
        el('uf-api-msg').textContent = 'Saved'; el('uf-api-msg').style.color = 'var(--green,#50fa7b)';
        await renderList();
        notifyIntegrationsChanged();
      } catch (_) { el('uf-api-msg').textContent = 'Failed'; el('uf-api-msg').style.color = 'var(--red)'; }
    });
    el('uf-api-test').addEventListener('click', async () => {
      if (!_editId) { el('uf-api-msg').textContent = 'Save first'; return; }
      try {
        const r = await checkedFetch(`/api/auth/integrations/${_editId}/test`, { method: 'POST', credentials: 'same-origin' });
        const d = await r.json();
        // Backend returns {ok: bool, message: str}
        if (d.ok) {
          el('uf-api-msg').textContent = d.message || 'Connected';
          el('uf-api-msg').style.color = 'var(--green,#50fa7b)';
        } else {
          el('uf-api-msg').textContent = (d.message || d.error || d.detail || `HTTP ${r.status}`).slice(0, 360);
          el('uf-api-msg').style.color = 'var(--red)';
        }
      } catch (e) { el('uf-api-msg').textContent = 'Error: ' + e.message; el('uf-api-msg').style.color = 'var(--red)'; }
    });
  }

  // ── CalDAV form (supports add + edit per account) ──
  async function showCalDavForm(editId) {
    const isNew = !editId || editId === 'new';
    formEl.innerHTML = `
      <div class="admin-card" style="margin-top:8px">
        <h2 style="font-size:13px;display:flex;align-items:center;gap:6px;">${uiIcon("calendar",14,{"role":"inherit","style":"color:var(--accent, var(--red));flex-shrink:0;"})}${isNew ? 'Add CalDAV Calendar' : 'Edit CalDAV Calendar'}</h2>
        <div class="settings-col">
          <div class="settings-row"><label class="settings-label">Label</label><input id="uf-caldav-label" class="settings-input" placeholder="e.g. Work, Personal"></div>
          <div class="settings-row"><label class="settings-label">Server URL</label><input id="uf-caldav-url" class="settings-input" placeholder="https://www.google.com/calendar/dav/you@gmail.com/user/"></div>
          <div class="settings-row"><label class="settings-label">Username</label><input id="uf-caldav-user" class="settings-input" placeholder="you@example.com"></div>
          <div class="settings-row"><label class="settings-label">Password</label><input id="uf-caldav-pass" class="settings-input" type="password" placeholder="${isNew ? '' : 'Leave blank to keep existing'}"></div>
          <div class="settings-row" style="margin-top:10px;align-items:center;justify-content:flex-end;gap:6px;">
            <span id="uf-caldav-msg" style="font-size:11px;flex:1;margin-right:8px"></span>
            <button class="admin-btn-add" id="uf-caldav-test" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Test</button>
            <button class="admin-btn-add" id="uf-caldav-save" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));font-weight:600;">Save</button>
            <button class="admin-btn-add" id="uf-caldav-cancel" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Cancel</button>
          </div>
        </div>
      </div>`;

    if (!isNew) {
      try {
        const r = await checkedFetch('/api/calendar/config/accounts', { credentials: 'same-origin' });
        const d = await r.json();
        const acc = (d.accounts || []).find(a => a.id === editId);
        if (acc) {
          el('uf-caldav-label').value = acc.label || '';
          el('uf-caldav-url').value = acc.url || '';
          el('uf-caldav-user').value = acc.username || '';
        }
      } catch (_) {}
    }

    el('uf-caldav-cancel').addEventListener('click', () => { formEl.style.display = 'none'; });

    const _runCalDavTest = async () => {
      const body = {
        url: el('uf-caldav-url').value.trim(),
        username: el('uf-caldav-user').value.trim(),
        password: el('uf-caldav-pass').value,
      };
      if (!isNew && !body.password) body.account_id = editId;
      try {
        const r = await checkedFetch('/api/calendar/test', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        return await r.json();
      } catch (e) {
        return { ok: false, error: 'Network error: ' + e.message };
      }
    };

    const _setCalDavMsg = (text, ok) => {
      const msg = el('uf-caldav-msg');
      msg.textContent = text;
      msg.style.color = ok ? 'var(--green, #50fa7b)' : 'var(--red)';
    };

    el('uf-caldav-save').addEventListener('click', async () => {
      _setCalDavMsg('Testing…', true);
      el('uf-caldav-msg').style.color = '';
      const d = await _runCalDavTest();
      if (!d.ok) {
        _setCalDavMsg(d.error || 'Connection failed — not saved', false);
        return;
      }
      try {
        const payload = {
          label: el('uf-caldav-label').value.trim(),
          url: el('uf-caldav-url').value.trim(),
          username: el('uf-caldav-user').value.trim(),
          password: el('uf-caldav-pass').value,
        };
        let resp;
        if (isNew) {
          resp = await checkedFetch('/api/calendar/config/accounts', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
        } else {
          resp = await checkedFetch(`/api/calendar/config/accounts/${editId}`, {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
        }
        if (!resp.ok) {
          const err = await resp.json().catch(() => ({}));
          _setCalDavMsg(err.detail || 'Save failed', false);
          return;
        }
        _setCalDavMsg('Saved', true);
        formEl.style.display = 'none';
        await renderList();
        notifyIntegrationsChanged();
      } catch (_) {
        _setCalDavMsg('Save failed', false);
      }
    });

    el('uf-caldav-test').addEventListener('click', async () => {
      _setCalDavMsg('Testing…', true);
      el('uf-caldav-msg').style.color = '';
      const d = await _runCalDavTest();
      _setCalDavMsg(d.ok ? 'Connected' : (d.error || 'Failed'), d.ok);
    });
  }

  // ── CardDAV form + contacts manager ──
  async function showCardDavForm() {
    formEl.innerHTML = `
      <div class="admin-card" style="margin-top:8px">
        <h2 style="font-size:13px;display:flex;align-items:center;gap:6px;">${uiIcon("contact",14,{"role":"inherit","style":"color:var(--accent, var(--red));flex-shrink:0;"})}Contacts (CardDAV)</h2>
        <div class="settings-col">
          <div class="settings-row"><label class="settings-label">URL</label><input id="uf-carddav-url" class="settings-input" placeholder="http://localhost:5232/user/contacts/"></div>
          <div class="settings-row"><label class="settings-label">Username</label><input id="uf-carddav-user" class="settings-input"></div>
          <div class="settings-row"><label class="settings-label">Password</label><input id="uf-carddav-pass" class="settings-input" type="password"></div>
          <div class="settings-row" style="margin-top:10px;align-items:center;justify-content:flex-end;gap:6px;">
            <span id="uf-carddav-msg" style="font-size:11px;flex:1;margin-right:8px"></span>
            <button class="admin-btn-add" id="uf-carddav-save" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));font-weight:600;">
              ${uiIcon("check",11,{"role":"inherit"})}
              Save
            </button>
            <button class="admin-btn-add" id="uf-carddav-cancel" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">
              ${uiIcon("close",11,{"role":"inherit"})}
              Cancel
            </button>
          </div>
        </div>
      </div>
      <div class="admin-card contacts-manager" style="margin-top:8px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
          <h2 style="font-size:13px;margin:0;display:flex;align-items:center;gap:6px;">${uiIcon("download",14,{"role":"inherit","style":"color:var(--accent, var(--red));flex-shrink:0;"})}Contacts Import <span id="cm-count" style="opacity:0.5;font-weight:normal;font-size:11px;"></span></h2>
          <button class="admin-btn-sm" id="cm-import-btn" style="margin-left:auto;">Import</button>
          <button class="admin-btn-sm" id="cm-export-vcf-btn">Export .vcf</button>
          <button class="admin-btn-sm" id="cm-export-csv-btn">Export .csv</button>
          <button class="admin-btn-sm" id="cm-add-toggle">+ Add</button>
          <input type="file" id="cm-import-file" accept=".vcf,.csv,text/vcard,text/csv" multiple style="display:none">
        </div>
        <div id="cm-add-row" class="contacts-add-row" style="display:none;flex-direction:column;gap:4px;">
          <input id="cm-add-name" class="settings-input" placeholder="Name">
          <input id="cm-add-email" class="settings-input" placeholder="email@example.com">
          <input id="cm-add-phone" class="settings-input" placeholder="Phone (optional)">
          <input id="cm-add-address" class="settings-input" placeholder="Address (optional)">
          <div style="display:flex;gap:6px;justify-content:flex-end;"><button class="admin-btn-sm" id="cm-add-save">Save</button></div>
        </div>
        <input type="text" id="cm-search" class="settings-input" placeholder="Search contacts (name, email, phone, address)" style="margin-top:6px;">
        <div id="cm-list" class="contacts-list"><div style="opacity:0.4;font-size:11px;padding:8px 2px;">Loading…</div></div>
      </div>`;
    try {
      const r = await checkedFetch('/api/contacts/config', { credentials: 'same-origin' }); const d = await r.json();
      el('uf-carddav-url').value = d.url || ''; el('uf-carddav-user').value = d.username || '';
      // Server masks the password as '***' when one is saved (or '' when
      // none). Surface that state via the input's placeholder so users
      // can tell their password is already on file without us echoing it.
      const passInput = el('uf-carddav-pass');
      if (passInput && d.password) passInput.placeholder = '(unchanged)';
    } catch (_) {}
    el('uf-carddav-cancel').addEventListener('click', () => { formEl.style.display = 'none'; });
    el('uf-carddav-save').addEventListener('click', async () => {
      const body = { carddav_url: el('uf-carddav-url').value, carddav_username: el('uf-carddav-user').value };
      if (el('uf-carddav-pass').value) body.carddav_password = el('uf-carddav-pass').value;
      try {
        await checkedFetch('/api/contacts/config', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        el('uf-carddav-msg').textContent = 'Saved';
        el('uf-carddav-msg').style.color = 'var(--green, #50fa7b)';
        // Refresh both the sub-panel (contacts manager) AND the
        // outer integrations list so the CardDAV row appears
        // immediately instead of waiting for a page reload.
        await _renderContactsManager();
        await renderList();
        notifyIntegrationsChanged();
      } catch (_) {
        el('uf-carddav-msg').textContent = 'Failed';
        el('uf-carddav-msg').style.color = 'var(--red)';
      }
    });
    // Add-row toggle + save
    el('cm-add-toggle')?.addEventListener('click', () => {
      const row = el('cm-add-row');
      const open = row.style.display !== 'none';
      row.style.display = open ? 'none' : 'flex';
      if (!open) el('cm-add-name')?.focus();
    });
    el('cm-add-save')?.addEventListener('click', async () => {
      const name = el('cm-add-name').value.trim();
      const email = el('cm-add-email').value.trim();
      const phone = el('cm-add-phone')?.value.trim() || '';
      const address = el('cm-add-address')?.value.trim() || '';
      // Need at least a name or email; address-only entries without a
      // name aren't useful as a contact.
      if (!name && !email) { (name ? el('cm-add-email') : el('cm-add-name')).focus(); return; }
      try {
        await checkedFetch('/api/contacts/add', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, email, phone, address }) });
      } catch (_) {}
      el('cm-add-name').value = '';
      el('cm-add-email').value = '';
      if (el('cm-add-phone')) el('cm-add-phone').value = '';
      if (el('cm-add-address')) el('cm-add-address').value = '';
      el('cm-add-row').style.display = 'none';
      await _renderContactsManager();
    });
    const _downloadContacts = async (format) => {
      const btn = el(format === 'csv' ? 'cm-export-csv-btn' : 'cm-export-vcf-btn');
      const orig = btn ? btn.textContent : '';
      if (btn) { btn.textContent = 'Exporting...'; btn.disabled = true; }
      try {
        const res = await checkedFetch(`/api/contacts/export?format=${encodeURIComponent(format)}`, { credentials: 'same-origin' });
        if (!res.ok) throw new Error('Export failed');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = format === 'csv' ? 'openclank-contacts.csv' : 'openclank-contacts.vcf';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (_) {
        uiModule.showError ? uiModule.showError('Export failed') : alert('Export failed');
      } finally {
        if (btn) { btn.textContent = orig; btn.disabled = false; }
      }
    };
    el('cm-export-vcf-btn')?.addEventListener('click', () => _downloadContacts('vcf'));
    el('cm-export-csv-btn')?.addEventListener('click', () => _downloadContacts('csv'));

    // Import .vcf/.csv — read each selected file as text, concatenate by type,
    // then POST. Imported CardDAV contacts immediately feed email autocomplete
    // because compose searches /api/contacts/search.
    el('cm-import-btn')?.addEventListener('click', () => el('cm-import-file')?.click());
    el('cm-import-file')?.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      const btn = el('cm-import-btn');
      const orig = btn ? btn.textContent : '';
      if (btn) { btn.textContent = 'Importing…'; btn.disabled = true; }
      try {
        const texts = await Promise.all(files.map(f => f.text()));
        const vcfParts = [];
        const csvParts = [];
        texts.forEach((text, idx) => {
          const name = (files[idx]?.name || '').toLowerCase();
          if (name.endsWith('.csv') || !String(text || '').toUpperCase().includes('BEGIN:VCARD')) csvParts.push(text);
          else vcfParts.push(text);
        });
        let imported = 0, total = 0, failed = 0;
        const _postImport = async (body) => {
          const r = await checkedFetch('/api/contacts/import', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          const d = await r.json();
          if (d.error) throw new Error(d.error);
          imported += Number(d.imported || 0);
          total += Number(d.total || 0);
          failed += Number(d.failed || 0);
        };
        if (vcfParts.length) await _postImport({ vcf: vcfParts.join('\n') });
        for (const csv of csvParts) await _postImport({ csv });
        if (!vcfParts.length && !csvParts.length) throw new Error('No contact data found');
        const msg = `Imported ${imported}/${total}` + (failed ? ` (${failed} failed)` : '');
        uiModule.showToast ? uiModule.showToast(msg) : null;
      } catch (err) {
        uiModule.showError ? uiModule.showError(err?.message || 'Import failed') : alert(err?.message || 'Import failed');
      } finally {
        if (btn) { btn.textContent = orig; btn.disabled = false; }
        e.target.value = '';
        await _renderContactsManager();
      }
    });
    await _renderContactsManager();
  }

  // Render the contacts list inside the manager card with inline edit +
  // delete. Each row: name + emails; pencil flips to editable inputs.
  async function _renderContactsManager() {
    const list = el('cm-list');
    if (!list) return;
    let contacts = [];
    try {
      const r = await checkedFetch('/api/contacts/list', { credentials: 'same-origin' });
      const d = await r.json();
      contacts = d.contacts || [];
    } catch (_) {
      list.innerHTML = '<div style="opacity:0.5;font-size:11px;padding:8px 2px;">Failed to load contacts (check CardDAV config above).</div>';
      return;
    }
    const cnt = el('cm-count');
    if (cnt) cnt.textContent = contacts.length ? `(${contacts.length})` : '';
    if (!contacts.length) {
      list.innerHTML = '<div style="opacity:0.4;font-size:11px;padding:8px 2px;">No contacts yet.</div>';
      return;
    }
    // Sort by name for a stable list.
    contacts.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    // Live filter — search across name/emails/phones/address.
    const searchInput = el('cm-search');
    const q = (searchInput?.value || '').trim().toLowerCase();
    const filtered = !q ? contacts : contacts.filter(c => {
      const hay = [
        c.name || '',
        (c.emails || []).join(' '),
        (c.phones || []).join(' '),
        c.address || '',
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
    if (cnt) cnt.textContent = contacts.length ? `(${filtered.length}/${contacts.length})` : '';

    if (!filtered.length) {
      list.innerHTML = `<div style="opacity:0.4;font-size:11px;padding:8px 2px;">${q ? 'No matches.' : 'No contacts yet.'}</div>`;
    } else {
      list.innerHTML = filtered.map(c => {
        const emails = (c.emails || []).join(', ');
        const phones = (c.phones || []).join(', ');
        const address = c.address || '';
        const sub = [emails, phones, address].filter(Boolean).join(' · ');
        return `<div class="contact-row" data-uid="${esc(c.uid)}">
          <div class="contact-row-view" style="display:flex;align-items:center;gap:8px;">
            <div style="flex:1;min-width:0;">
              <div class="contact-name" style="font-size:12px;font-weight:600;">${esc(c.name || '(no name)')}</div>
              <div class="contact-sub" style="font-size:10px;opacity:0.55;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(sub)}</div>
            </div>
            <button class="admin-btn-sm contact-edit" title="Edit" style="display:inline-flex;align-items:center;gap:4px;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 35%, var(--border));">
              ${uiIcon("edit",12,{"role":"inherit"})}
              Edit
            </button>
            <button class="admin-btn-sm contact-del" title="Delete" style="opacity:0.85;display:inline-flex;align-items:center;gap:4px;">
              ${uiIcon("trash",12,{"role":"inherit"})}
              Delete
            </button>
          </div>
          <div class="contact-row-edit" style="display:none;flex-direction:column;gap:4px;">
            <input class="settings-input contact-edit-name" value="${esc(c.name || '')}" placeholder="Name">
            <input class="settings-input contact-edit-emails" value="${esc(emails)}" placeholder="email1, email2">
            <input class="settings-input contact-edit-phones" value="${esc(phones)}" placeholder="phone1, phone2">
            <input class="settings-input contact-edit-address" value="${esc(address)}" placeholder="Address">
            <div style="display:flex;gap:6px;"><button class="admin-btn-sm contact-save">Save</button><button class="admin-btn-sm contact-cancel" style="opacity:0.7;">Cancel</button></div>
          </div>
        </div>`;
      }).join('');
    }

    // Wire the search input — debounced so we don't refetch on every key.
    if (searchInput && !searchInput._wired) {
      searchInput._wired = true;
      let _t;
      searchInput.addEventListener('input', () => {
        clearTimeout(_t);
        _t = setTimeout(() => _renderContactsManager(), 80);
      });
    }
    // Stash latest contacts so the search input doesn't have to refetch.
    list._lastContacts = contacts;
    // Wire each row's edit / delete / save / cancel.
    list.querySelectorAll('.contact-row').forEach(row => {
      const uid = row.dataset.uid;
      const view = row.querySelector('.contact-row-view');
      const editForm = row.querySelector('.contact-row-edit');
      row.querySelector('.contact-edit')?.addEventListener('click', () => {
        view.style.display = 'none';
        editForm.style.display = 'flex';
      });
      row.querySelector('.contact-cancel')?.addEventListener('click', () => {
        editForm.style.display = 'none';
        view.style.display = 'flex';
      });
      row.querySelector('.contact-save')?.addEventListener('click', async () => {
        const body = {
          name: row.querySelector('.contact-edit-name').value.trim(),
          emails: row.querySelector('.contact-edit-emails').value.split(',').map(s => s.trim()).filter(Boolean),
          phones: row.querySelector('.contact-edit-phones').value.split(',').map(s => s.trim()).filter(Boolean),
          address: row.querySelector('.contact-edit-address')?.value.trim() || '',
        };
        try {
          await checkedFetch('/api/contacts/' + encodeURIComponent(uid), { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        } catch (_) {}
        await _renderContactsManager();
      });
      row.querySelector('.contact-del')?.addEventListener('click', async () => {
        const ok = uiModule.styledConfirm
          ? await uiModule.styledConfirm('Delete this contact?', { confirmText: 'Delete', danger: true })
          : window.confirm('Delete this contact?');
        if (!ok) return;
        try {
          await checkedFetch('/api/contacts/' + encodeURIComponent(uid), { method: 'DELETE', credentials: 'same-origin' });
        } catch (_) {}
        await _renderContactsManager();
      });
    });
  }

  // ── Email form (multi-account) ──
  // When editId is a real account id, edit that row. When editId is falsy or 'new',
  // create a fresh account. Posts to /api/email/accounts, never to the legacy
  // /api/email/config which would overwrite the default.
  async function showEmailForm(editId) {
    const isEdit = editId && editId !== 'new' && editId !== '__email__';
    let existing = null;
    if (isEdit) {
      try {
        const r = await checkedFetch('/api/email/accounts', { credentials: 'same-origin' });
        const d = await r.json();
        existing = (d.accounts || []).find(a => a.id === editId) || null;
      } catch (_) {}
    }
    const placeholderPass = (isEdit && existing) ? '(leave blank to keep current)' : '';
    // Small `?` indicator next to each label (native title tooltip).
    const _hint = (tip) =>
      `<span class="uf-hint" title="${esc(tip)}" aria-label="${esc(tip)}" tabindex="0" `
      + `style="display:inline-block;width:13px;height:13px;border-radius:50%;`
      + `border:1px solid currentColor;font-size:9px;line-height:11px;text-align:center;`
      + `opacity:0.45;margin-left:5px;cursor:help;vertical-align:1px;font-weight:600;">?</span>`;
    // Provider presets — picking one auto-fills IMAP + SMTP host/port.
    // Dovecot is IMAP-only here; the host is intentionally blank because
    // it may be remote (DNS, LAN, Tailscale), not localhost.
    const PROVIDERS = {
      gmail:    { label: 'Gmail',                   emailEx: 'you@gmail.com',     imap: { host: 'imap.gmail.com',           port: 993, starttls: false }, smtp: { host: 'smtp.gmail.com',     port: 465 } },
      google_workspace: { label: 'Google Workspace / .edu', emailEx: 'you@yourschool.edu', imap: { host: 'imap.gmail.com', port: 993, starttls: false }, smtp: { host: 'smtp.gmail.com', port: 587 }, oauth: 'google' },
      migadu:   { label: 'Migadu',                  emailEx: 'you@yourdomain.com', imap: { host: 'imap.migadu.com',          port: 993, starttls: false }, smtp: { host: 'smtp.migadu.com',    port: 465 } },
      icloud:   { label: 'iCloud',                  emailEx: 'you@icloud.com',    imap: { host: 'imap.mail.me.com',         port: 993, starttls: false }, smtp: { host: 'smtp.mail.me.com',   port: 587 } },
      outlook:  { label: 'Outlook / Office 365',    emailEx: 'you@outlook.com',   imap: { host: 'outlook.office365.com',    port: 993, starttls: false }, smtp: { host: 'smtp.office365.com', port: 587 } },
      fastmail: { label: 'Fastmail',                emailEx: 'you@fastmail.com',  imap: { host: 'imap.fastmail.com',        port: 993, starttls: false }, smtp: { host: 'smtp.fastmail.com',  port: 465 } },
      yahoo:    { label: 'Yahoo',                   emailEx: 'you@yahoo.com',     imap: { host: 'imap.mail.yahoo.com',      port: 993, starttls: false }, smtp: { host: 'smtp.mail.yahoo.com', port: 465 } },
      dovecot:  { label: 'Dovecot IMAP (no SMTP)',  emailEx: 'you@example.com',   imap: { host: '',                         port: 31143, starttls: false }, smtp: { host: '',                   port: 465 } },
    };
    const _providerOptions = Object.entries(PROVIDERS)
      .map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
    // Provider logos — small SVGs the custom dropdown renders next to each
    // option. Letter-in-brand-color circle for known providers; outline
    // envelope for "Custom…". Inline SVG (no external assets, no emoji).
    const _letterLogo = (letter, bg) => `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" style="flex-shrink:0"><circle cx="12" cy="12" r="11" fill="${bg}"/><text x="12" y="16.5" font-size="13" font-weight="700" text-anchor="middle" fill="#fff" font-family="system-ui,sans-serif">${letter}</text></svg>`;
    const _customLogo = uiIcon("email",16,{"role":"inherit","style":"flex-shrink:0;opacity:0.7"});
    const PROV_LOGO = {
      '':       _customLogo,
      gmail:    _letterLogo('G', '#ea4335'),
      google_workspace: _letterLogo('G', '#ea4335'),
      migadu:   _letterLogo('M', '#3aa39d'),
      icloud:   _letterLogo('i', '#3693f3'),
      outlook:  _letterLogo('O', '#0078d4'),
      fastmail: _letterLogo('F', '#4a5fbb'),
      yahoo:    _letterLogo('Y', '#6001d2'),
      dovecot:  _letterLogo('D', '#6b7280'),
    };
    const _provOptionRows = [['', 'Custom…'], ...Object.entries(PROVIDERS).map(([k, v]) => [k, v.label])]
      .map(([k, label]) => `<button type="button" class="ufp-option" data-value="${esc(k)}" style="display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;background:transparent;border:0;color:var(--fg);font:inherit;cursor:pointer;text-align:left;">${PROV_LOGO[k] || _customLogo}<span>${esc(label)}</span></button>`).join('');
    const _smtpSecurity = (acct) => acct?.smtp_security || ((parseInt(acct?.smtp_port || 465) === 587) ? 'starttls' : 'ssl');
    formEl.innerHTML = `
      <div class="admin-card" style="margin-top:8px">
        <h2 style="font-size:13px">${isEdit ? 'Edit' : 'Add'} Email Account</h2>
        <div class="settings-col">
          <div class="settings-row"><label class="settings-label">Provider${_hint('Pick a known provider to auto-fill the IMAP and SMTP host/port. Choose Custom to type your own.')}</label>
            <div class="ufp-wrap" style="position:relative;flex:1;min-width:0;">
              <select id="uf-email-provider" tabindex="-1" aria-hidden="true" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;"><option value="">Custom…</option>${_providerOptions}</select>
              <button type="button" id="uf-email-provider-trigger" class="settings-select" style="display:flex;align-items:center;gap:8px;cursor:pointer;text-align:left;width:100%;padding-right:24px;position:relative;">
                <span class="ufp-icon" style="display:inline-flex;align-items:center;">${PROV_LOGO['']}</span>
                <span class="ufp-label" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Custom…</span>
                <span aria-hidden="true" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);opacity:0.5;font-size:10px;pointer-events:none;">▾</span>
              </button>
              <div id="uf-email-provider-menu" style="display:none;position:absolute;top:calc(100% + 2px);left:0;right:0;z-index:1000;background:var(--panel);border:1px solid var(--border);border-radius:6px;max-height:280px;overflow-y:auto;box-shadow:0 6px 18px rgba(0,0,0,0.25);">${_provOptionRows}</div>
            </div>
          </div>
          <div id="uf-email-provider-note" style="display:none;font-size:11px;line-height:1.5;padding:8px 10px;margin:2px 0 4px;border:1px solid color-mix(in srgb, var(--fg) 15%, transparent);border-left:3px solid var(--accent, var(--red));border-radius:4px;background:color-mix(in srgb, var(--fg) 4%, transparent);"></div>
          <div class="settings-row"><label class="settings-label">Name${_hint('Optional label for this account (e.g. “Work” or “Personal”). Leave blank to use the email address.')}</label><input id="uf-email-name" class="settings-input" placeholder="(optional — leave blank to use email)"></div>
          <div class="settings-row"><label class="settings-label">Email${_hint('Your email address. Used as the From: header on outgoing mail and as the display label when Name is blank.')}</label><input id="uf-email-from" class="settings-input" placeholder="you@example.com"></div>
          <div class="settings-row"><label class="settings-label">Display Name${_hint('Your name as it appears in the From: field of emails you send, e.g. Jane Smith. Auto-filled from Google during OAuth.')}</label><input id="uf-display-name" class="settings-input" placeholder="Your Name"></div>
          <div id="uf-oauth-section" style="display:none;margin:8px 0;padding:10px;border:1px solid var(--border);border-radius:6px;background:color-mix(in srgb,var(--accent,#50fa7b) 6%,transparent)">
            <div style="font-size:11px;font-weight:600;margin-bottom:6px">Google OAuth2 — required for Workspace / .edu accounts</div>
            <div id="uf-oauth-status" style="font-size:11px;opacity:0.7;margin-bottom:6px">${existing && existing.oauth_provider === 'google' ? uiIcon("check", 12, { role:"inherit" }) + "Connected via Google OAuth" : 'Not connected — click below to authorize'}</div>
            <button type="button" id="uf-oauth-btn" class="admin-btn-add" style="font-size:11px">${existing && existing.oauth_provider === 'google' ? 'Reconnect with Google' : 'Connect with Google'}</button>
          </div>
          <div style="font-size:11px;font-weight:600;opacity:0.6;margin:4px 0 2px;display:flex;align-items:center;gap:5px;">${uiIcon("inbox",12,{"role":"inherit","style":"color:var(--accent, var(--red));flex-shrink:0;"})}IMAP (Receiving)</div>
          <div class="settings-row"><label class="settings-label">Host${_hint('Your IMAP server, e.g. imap.gmail.com, imap.migadu.com, a LAN host, or a Tailscale IP for Dovecot.')}</label><input id="uf-imap-host" class="settings-input" placeholder="imap.example.com"></div>
          <div class="settings-row"><label class="settings-label">Port${_hint('993 for IMAPS (most providers), 143 for plain or STARTTLS. Local servers often use a custom port like 31143.')}</label><input id="uf-imap-port" class="settings-input" type="number" placeholder="993" style="max-width:100px"></div>
          <div class="settings-row"><label class="settings-label">Username${_hint('Yes — your full email address goes here too (e.g. you@gmail.com). Same as the Email field above for almost every provider.')}</label><input id="uf-imap-user" class="settings-input" placeholder="you@example.com"></div>
          <div class="uf-password-section"><div class="settings-row"><label class="settings-label">Password${_hint('For Gmail, iCloud, and Yahoo: paste your App Password (NOT your normal account password). For Migadu and Fastmail, your mailbox password usually works. Outlook / Office 365 generally requires OAuth and will not work with this password form.')}</label><input id="uf-imap-pass" class="settings-input" type="password" placeholder="${placeholderPass}"></div></div>
          <div class="settings-row"><label class="settings-label">STARTTLS${_hint('Turn ON for port 143/587 to upgrade plain to TLS. Turn OFF for port 993 (IMAPS — already encrypted) or a local server with no TLS configured.')}</label><label class="admin-switch" style="margin-left:0"><input type="checkbox" id="uf-imap-starttls" checked><span class="admin-slider"></span></label></div>
          <div style="font-size:11px;font-weight:600;opacity:0.6;margin:8px 0 2px;display:flex;align-items:center;gap:5px;">${uiIcon("send",12,{"role":"inherit","style":"color:var(--accent, var(--red));flex-shrink:0;"})}SMTP (Sending) <span style="font-weight:normal;opacity:0.7">— optional, leave blank for read-only</span></div>
          <div class="settings-row"><label class="settings-label">Host${_hint('Your outgoing-mail server, e.g. smtp.gmail.com. Leave blank to make this account read-only.')}</label><input id="uf-smtp-host" class="settings-input" placeholder="smtp.example.com"></div>
          <div class="settings-row"><label class="settings-label">Port${_hint('465 for SSL/SMTPS, 587 for STARTTLS. 25 is usually blocked by ISPs.')}</label><input id="uf-smtp-port" class="settings-input" type="number" placeholder="465" style="max-width:100px"></div>
          <div class="settings-row"><label class="settings-label">Security${_hint('SSL for port 465, STARTTLS for port 587, or None for local SMTP bridges such as Proton Mail Bridge.')}</label><select id="uf-smtp-security" class="settings-select"><option value="ssl">SSL</option><option value="starttls">STARTTLS</option><option value="none">None</option></select></div>
          <div class="settings-row"><label class="settings-label">Same as IMAP${_hint('Use the IMAP username and password for SMTP too (right for almost every provider). Turn off to enter separate SMTP credentials.')}</label><label class="admin-switch" style="margin-left:0"><input type="checkbox" id="uf-smtp-same" checked><span class="admin-slider"></span></label></div>
          <div class="settings-row uf-smtp-creds"><label class="settings-label">Username${_hint('Usually the same as your IMAP username (your email address).')}</label><input id="uf-smtp-user" class="settings-input"></div>
          <div class="settings-row uf-smtp-creds"><label class="settings-label">Password${_hint('Your SMTP password — often the same as your IMAP password. Outlook / Office 365 generally requires OAuth and will not work with this password form.')}</label><input id="uf-smtp-pass" class="settings-input" type="password" placeholder="${placeholderPass}"></div>
          <div class="settings-row" style="margin-top:4px"><label class="settings-label">Default${_hint('Use this account whenever no specific account is chosen.')}</label><label class="admin-switch" style="margin-left:0"><input type="checkbox" id="uf-email-default"><span class="admin-slider"></span></label><span style="font-size:10px;opacity:0.5;margin-left:6px">Used when nothing else is selected</span></div>
          <div class="settings-row" style="margin-top:10px;align-items:center;justify-content:flex-end;gap:6px;">
            <span id="uf-email-msg" style="font-size:11px;flex:1;margin-right:8px"></span>
            <button class="admin-btn-add" id="uf-email-test" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">
              <span class="uf-email-test-ico" style="display:inline-flex;width:11px;height:11px;align-items:center;justify-content:center;">
                ${uiIcon("check",11,{"role":"inherit"})}
              </span>
              Test
            </button>
            <button class="admin-btn-add" id="uf-email-save" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));font-weight:600;">
              <span class="uf-email-save-ico" style="display:inline-flex;width:11px;height:11px;align-items:center;justify-content:center;">
                ${uiIcon("check",11,{"role":"inherit"})}
              </span>
              <span class="uf-email-save-label">${isEdit ? 'Save' : 'Create'}</span>
            </button>
            <button class="admin-btn-add" id="uf-email-cancel" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">
              ${uiIcon("close",11,{"role":"inherit"})}
              Cancel
            </button>
          </div>
        </div>
      </div>`;

    // Provider-specific helper notes — surfaces for providers that
    // require an app-specific password (Gmail killed basic IMAP auth
    // in 2022; iCloud + Yahoo follow the same model). The Generate
    // button opens the right page in a new tab and copies the URL for
    // mobile / cross-device flows.
    const PROVIDER_NOTES = {
      gmail: {
        title: 'Gmail needs an App Password',
        body: 'Your regular Google password won\'t work for IMAP. Generate a 16-character App Password (requires 2-Step Verification enabled) and paste it as the Password.',
        url: 'https://myaccount.google.com/apppasswords',
      },
      icloud: {
        title: 'iCloud needs an App-Specific Password',
        body: 'Sign in to your Apple ID, go to Sign-In and Security → App-Specific Passwords, and generate one (requires 2FA on your Apple ID).',
        url: 'https://account.apple.com/account/manage',
      },
      yahoo: {
        title: 'Yahoo needs an App Password',
        body: 'Generate an App Password from Yahoo Account Security (requires 2-Step Verification enabled) and paste it as the Password.',
        url: 'https://login.yahoo.com/account/security/app-passwords',
      },
      outlook: {
        title: 'Outlook / Office 365 needs OAuth',
        body: 'Microsoft disables normal password login for IMAP/SMTP in most Outlook and Microsoft 365 accounts. Open Clank does not support Microsoft OAuth/Graph mail yet, so this preset is only a placeholder for future support.',
        url: 'https://learn.microsoft.com/exchange/clients-and-mobile-in-exchange-online/disable-basic-authentication-in-exchange-online',
        linkLabel: 'Read Microsoft note',
      },
    };
    const noteEl = el('uf-email-provider-note');
    const _copyProviderUrl = async (text) => {
      const value = String(text || '');
      if (!value) return false;
      if (navigator.clipboard && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(value);
          return true;
        } catch (_) {
          // Fall through to the textarea path below.
        }
      }
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', 'readonly');
      ta.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;z-index:-1;';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, value.length);
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
      ta.remove();
      return ok;
    };
    if (noteEl && !noteEl._ufProviderCopyWired) {
      noteEl._ufProviderCopyWired = true;
      noteEl.addEventListener('click', async (e) => {
        const copyBtn = e.target.closest?.('.uf-prov-copy');
        if (!copyBtn || !noteEl.contains(copyBtn)) return;
        e.preventDefault();
        e.stopPropagation();
        const url = copyBtn.dataset.url || '';
        const orig = copyBtn.innerHTML;
        const ok = await _copyProviderUrl(url);
        if (!ok) {
          uiModule.showError?.('Copy failed');
          return;
        }
        uiModule.showToast?.('Copied');
        copyBtn.innerHTML = uiIcon("check",10,{"role":"inherit"}) + " Copied";
        setTimeout(() => {
          if (copyBtn.isConnected) copyBtn.innerHTML = orig;
        }, 1500);
      });
    }
    const _renderProviderNote = (key) => {
      const n = PROVIDER_NOTES[key];
      if (!n) { noteEl.style.display = 'none'; noteEl.innerHTML = ''; return; }
      noteEl.style.display = '';
      noteEl.innerHTML = `
        <div style="font-weight:600;margin-bottom:3px;">${esc(n.title)}</div>
        <div style="opacity:0.8;margin-bottom:6px;">${esc(n.body)}</div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <a href="${esc(n.url)}" target="_blank" rel="noopener noreferrer" class="admin-btn-sm" style="background:var(--red);border-color:var(--red);color:#fff;text-decoration:none;display:inline-flex;align-items:center;gap:5px;font-weight:600;">
            ${uiIcon("external",10,{"role":"inherit"})}
            ${esc(n.linkLabel || 'Generate App Password')}
          </a>
          <button type="button" class="admin-btn-sm uf-prov-copy" data-url="${esc(n.url)}" style="opacity:0.7;display:inline-flex;align-items:center;gap:5px;">
            ${uiIcon("copy",10,{"role":"inherit"})}
            Copy link
          </button>
        </div>`;
    };

    // Show/hide the OAuth section and password fields based on provider selection.
    function _syncOauthUI(providerKey) {
      const p = PROVIDERS[providerKey];
      const isOauth = !!(p && p.oauth);
      el('uf-oauth-section').style.display = isOauth ? '' : 'none';
      formEl.querySelectorAll('.uf-password-section').forEach(r => {
        r.style.display = isOauth ? 'none' : '';
      });
    }

    // Custom dropdown wire-up — the native <select> stays in the DOM as the
    // data source and accessibility target, but the visible UI is a button +
    // popup so each provider row can render with its SVG logo. Selecting an
    // option updates select.value and dispatches a `change` event so the
    // existing autofill handler below runs unchanged.
    (() => {
      const trigger = el('uf-email-provider-trigger');
      const menu = el('uf-email-provider-menu');
      const sel = el('uf-email-provider');
      if (!trigger || !menu || !sel) return;
      const labelEl = trigger.querySelector('.ufp-label');
      const iconEl = trigger.querySelector('.ufp-icon');
      const _setFromKey = (k) => {
        const row = menu.querySelector(`.ufp-option[data-value="${k}"]`);
        const lbl = row?.querySelector('span')?.textContent || 'Custom…';
        if (labelEl) labelEl.textContent = lbl;
        if (iconEl) iconEl.innerHTML = PROV_LOGO[k] || _customLogo;
      };
      // Menu is reused (hidden, not recreated). _closeMenu hides it and tears
      // down its outside-click listener + Escape-stack entry; bindMenuDismiss is
      // re-registered fresh on each open (see _openMenu).
      let _closeMenu = () => { menu.style.display = 'none'; };
      const _openMenu = () => {
        menu.style.display = 'block';
        // Drop-up when there's not enough room below the trigger.
        const tRect = trigger.getBoundingClientRect();
        const mRect = menu.getBoundingClientRect();
        const below = window.innerHeight - tRect.bottom;
        const above = tRect.top;
        if (mRect.height > below && above > below) {
          menu.style.top = 'auto'; menu.style.bottom = 'calc(100% + 2px)';
        } else {
          menu.style.top = 'calc(100% + 2px)'; menu.style.bottom = 'auto';
        }
        _closeMenu = bindMenuDismiss(menu, () => { menu.style.display = 'none'; }, (ev) => !menu.contains(ev.target) && ev.target !== trigger);
      };
      trigger.addEventListener('click', (e) => { e.stopPropagation(); menu.style.display === 'block' ? _closeMenu() : _openMenu(); });
      menu.querySelectorAll('.ufp-option').forEach(btn => {
        btn.addEventListener('mouseenter', () => { btn.style.background = 'color-mix(in srgb, var(--fg) 8%, transparent)'; });
        btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const k = btn.dataset.value || '';
          sel.value = k;
          _setFromKey(k);
          _closeMenu();
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        });
      });
      _setFromKey(sel.value || '');
    })();

    // Provider preset → autofill IMAP + SMTP host/port + STARTTLS, set the
    // helper note, and update the Email/Username placeholders to a
    // provider-specific example so users see the right format at a glance.
    el('uf-email-provider').addEventListener('change', (e) => {
      const key = e.target.value;
      _renderProviderNote(key);
      _syncOauthUI(key);
      const p = PROVIDERS[key];
      if (!p) return;
      el('uf-imap-host').value = p.imap.host;
      el('uf-imap-port').value = p.imap.port;
      el('uf-imap-starttls').checked = !!p.imap.starttls;
      el('uf-smtp-host').value = p.smtp.host;
      el('uf-smtp-port').value = p.smtp.port;
      el('uf-smtp-security').value = p.smtp.security || ((parseInt(p.smtp.port || 465) === 587) ? 'starttls' : 'ssl');
      if (p.emailEx) {
        el('uf-email-from').placeholder = p.emailEx;
        el('uf-imap-user').placeholder = p.emailEx;
        el('uf-smtp-user').placeholder = p.emailEx;
      }
    });

    // Init OAuth UI for accounts already connected via OAuth.
    if (existing && existing.oauth_provider === 'google') _syncOauthUI('google_workspace');

    // "Connect with Google" — save the account first, then redirect to OAuth.
    el('uf-oauth-btn').addEventListener('click', async () => {
      const body = _collectBody();
      if (!body.name) body.name = body.from_address;
      if (!body.name) { el('uf-email-msg').textContent = 'Enter a Name or Email first'; el('uf-email-msg').style.color = 'var(--red)'; return; }
      const url = isEdit ? `/api/email/accounts/${editId}` : '/api/email/accounts';
      const method = isEdit ? 'PUT' : 'POST';
      const r = await checkedFetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json();
      if (!(d.ok || d.id)) { el('uf-email-msg').textContent = d.error || 'Save failed'; el('uf-email-msg').style.color = 'var(--red)'; return; }
      const accId = isEdit ? editId : d.id;
      window.location.href = `/api/email/oauth/google/authorize?account_id=${encodeURIComponent(accId)}`;
    });

    // "Same as IMAP" toggle — hide the SMTP creds rows when on.
    const _syncSmtpSame = () => {
      const same = el('uf-smtp-same').checked;
      formEl.querySelectorAll('.uf-smtp-creds').forEach(r => {
        r.style.display = same ? 'none' : '';
      });
    };
    el('uf-smtp-same').addEventListener('change', _syncSmtpSame);
    _syncSmtpSame();
    if (existing) {
      el('uf-email-name').value = existing.name || '';
      el('uf-email-from').value = existing.from_address || '';
      el('uf-display-name').value = existing.display_name || '';
      el('uf-imap-host').value = existing.imap_host || '';
      el('uf-imap-port').value = existing.imap_port || 993;
      el('uf-imap-user').value = existing.imap_user || '';
      el('uf-imap-starttls').checked = existing.imap_starttls !== false;
      el('uf-smtp-host').value = existing.smtp_host || '';
      el('uf-smtp-port').value = existing.smtp_port || 465;
      el('uf-smtp-security').value = _smtpSecurity(existing);
      el('uf-smtp-user').value = existing.smtp_user || '';
      el('uf-email-default').checked = !!existing.is_default;
      // If the saved SMTP user matches the IMAP user, keep the "Same as
      // IMAP" toggle ON (and stay hidden). Otherwise turn it off so the
      // separate SMTP credentials are visible for editing.
      const sameCreds = !!(existing.imap_user && existing.smtp_user && existing.imap_user === existing.smtp_user);
      el('uf-smtp-same').checked = sameCreds || !existing.smtp_user;
      _syncSmtpSame();
    } else {
      el('uf-imap-port').value = 993;
      el('uf-smtp-port').value = 465;
      el('uf-smtp-security').value = 'ssl';
    }
    el('uf-email-cancel').addEventListener('click', () => { formEl.style.display = 'none'; });

    // Reset the Test button to neutral when the user edits any field
    // after a test — stale green/red would imply the new values were
    // tested too.
    const _resetTestBtn = () => {
      const btn = el('uf-email-test');
      if (!btn) return;
      btn.style.background = '';
      btn.style.borderColor = '';
      btn.style.color = '';
      btn.style.boxShadow = '';
      btn.style.animation = '';
      const ico = btn.querySelector('.uf-email-test-ico');
      if (ico && btn.dataset.origIco) ico.innerHTML = btn.dataset.origIco;
    };
    formEl.querySelectorAll('input, select').forEach(inp => {
      if (inp.id === 'uf-email-msg') return;
      inp.addEventListener('input', _resetTestBtn);
      inp.addEventListener('change', _resetTestBtn);
    });

    // Collect the current form values + apply the "Same as IMAP" mirror —
    // shared by both Save and Test so they agree on what's being sent.
    const _collectBody = () => {
      const body = {
        name: el('uf-email-name').value.trim(),
        from_address: el('uf-email-from').value.trim(),
        display_name: el('uf-display-name').value.trim(),
        imap_host: el('uf-imap-host').value.trim(),
        imap_port: parseInt(el('uf-imap-port').value) || 993,
        imap_user: el('uf-imap-user').value.trim(),
        imap_starttls: el('uf-imap-starttls').checked,
        smtp_host: el('uf-smtp-host').value.trim(),
        smtp_port: parseInt(el('uf-smtp-port').value) || 465,
        smtp_security: el('uf-smtp-security').value,
        smtp_user: el('uf-smtp-user').value.trim(),
        is_default: el('uf-email-default').checked,
      };
      if (el('uf-imap-pass').value) body.imap_password = el('uf-imap-pass').value;
      if (el('uf-smtp-pass').value) body.smtp_password = el('uf-smtp-pass').value;
      if (el('uf-smtp-same').checked) {
        body.smtp_user = body.imap_user;
        if (body.imap_password) body.smtp_password = body.imap_password;
      }
      return body;
    };

    // Spinner SVG kept inline so we can swap it back to the original
    // checkmark on completion. ~13px to match the button icon size.
    const _spinner = '<span style="display:inline-block;width:11px;height:11px;border-radius:50%;border:1.5px solid currentColor;border-top-color:transparent;animation:whirlpool-spin 0.7s linear infinite"></span>';
    const _checkIcon = uiIcon("check",11,{"role":"inherit"});

    el('uf-email-test').addEventListener('click', async () => {
      const body = _collectBody();
      // Edit-mode + blank password = use the saved row's stored creds
      // via the account_id shortcut. Other overrides in the body still
      // win (server merges).
      if (isEdit && !body.imap_password) body.account_id = editId;
      const msg = el('uf-email-msg');
      const btn = el('uf-email-test');
      const ico = btn.querySelector('.uf-email-test-ico');
      btn.dataset.origIco = btn.dataset.origIco || ico.innerHTML;
      btn.disabled = true;
      // Clear any prior green/red while testing.
      btn.style.background = '';
      btn.style.borderColor = '';
      btn.style.color = '';
      btn.style.boxShadow = '';
      btn.style.animation = '';
      // Use the canonical whirlpool spinner so this matches Probe / Test
      // elsewhere; fall back to the inline CSS ring if the module fails.
      try {
        const sp = window.spinnerModule || (await import('./spinner.js')).default;
        const wp = sp.createWhirlpool(11);
        wp.element.style.cssText = 'display:inline-flex;width:11px;height:11px;position:relative;top:-2px;';
        ico.innerHTML = '';
        ico.appendChild(wp.element);
      } catch (_) { ico.innerHTML = _spinner; }
      msg.textContent = '';
      msg.style.color = '';
      try {
        const r = await checkedFetch('/api/email/accounts/test', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const d = await r.json();
        if (d.ok) {
          // Button becomes the indicator — green checkmark with the
          // cookbook-style halo + breathing animation. No status text;
          // the glow is the signal.
          btn.style.background = 'var(--green, #50fa7b)';
          btn.style.borderColor = 'var(--green, #50fa7b)';
          btn.style.color = '#0b0';
          btn.style.boxShadow =
            '0 0 0 2px color-mix(in srgb, var(--green, #50fa7b) 25%, transparent),'
          + ' 0 0 10px 2px color-mix(in srgb, var(--green, #50fa7b) 55%, transparent)';
          btn.style.animation = 'cookbook-srv-glow-ok 2.4s ease-in-out infinite';
          ico.innerHTML = _checkIcon;
        } else {
          // Failure — red glow, original icon, error detail in status
          // text so we can say WHICH half failed (IMAP vs SMTP).
          btn.style.background = 'var(--red)';
          btn.style.borderColor = 'var(--red)';
          btn.style.color = '#fff';
          btn.style.boxShadow =
            '0 0 0 2px color-mix(in srgb, var(--red) 25%, transparent),'
          + ' 0 0 10px 2px color-mix(in srgb, var(--red) 55%, transparent)';
          ico.innerHTML = btn.dataset.origIco;
          const imap = d.imap?.ok ? 'IMAP ok' : `IMAP: ${d.imap?.error || 'fail'}`;
          const smtp = d.smtp ? (d.smtp.ok ? ' · SMTP ok' : ` · SMTP: ${d.smtp.error || 'fail'}`) : '';
          msg.textContent = imap + smtp;
          msg.style.color = 'var(--red)';
        }
      } catch (e) {
        btn.style.background = 'var(--red)';
        btn.style.borderColor = 'var(--red)';
        btn.style.color = '#fff';
        ico.innerHTML = btn.dataset.origIco;
        msg.textContent = 'Test error: ' + e.message;
        msg.style.color = 'var(--red)';
      } finally {
        btn.disabled = false;
      }
    });

    el('uf-email-save').addEventListener('click', async () => {
      const body = _collectBody();
      // Name is optional — fall back to Email so the list still has a label.
      if (!body.name) body.name = body.from_address;
      if (!body.name) { el('uf-email-msg').textContent = 'Need at least a Name or Email'; el('uf-email-msg').style.color = 'var(--red)'; return; }
      const saveBtn = el('uf-email-save');
      saveBtn.disabled = true;
      const saveIcoEl = saveBtn.querySelector('.uf-email-save-ico');
      const saveLblEl = saveBtn.querySelector('.uf-email-save-label');
      const prevIco = saveIcoEl.innerHTML;
      const prevLbl = saveLblEl.textContent;
      saveIcoEl.innerHTML = _spinner;
      saveLblEl.textContent = 'Saving…';
      try {
        const url = isEdit ? `/api/email/accounts/${editId}` : '/api/email/accounts';
        const method = isEdit ? 'PUT' : 'POST';
        const r = await checkedFetch(url, {
          method, credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const d = await r.json();
        if (!(d.ok || d.id)) {
          el('uf-email-msg').textContent = d.error || 'Failed';
          el('uf-email-msg').style.color = 'var(--red)';
          return;
        }
        el('uf-email-msg').textContent = 'Saved';
        el('uf-email-msg').style.color = 'var(--green,#50fa7b)';
        integrationNotice = 'Email account saved. For more settings, go to Settings > Email.';
        formEl.style.display = 'none';
        await renderList();
        notifyIntegrationsChanged();
      } catch (e) {
        el('uf-email-msg').textContent = 'Error: ' + e.message;
        el('uf-email-msg').style.color = 'var(--red)';
      } finally {
        saveBtn.disabled = false;
        saveIcoEl.innerHTML = prevIco;
        saveLblEl.textContent = prevLbl;
      }
    });
  }

  // ── Vaultwarden form ──
  async function showVaultForm() {
    formEl.innerHTML = `
      <div class="admin-card" style="margin-top:8px">
        <h2 style="font-size:13px">Vaultwarden (Password Vault)</h2>
        <div id="uf-vault-status" style="font-size:11px;opacity:0.7;margin-bottom:8px">Loading...</div>
        <div class="settings-col">
          <div class="settings-row"><label class="settings-label">Server URL</label><input id="uf-vault-url" class="settings-input" placeholder="https://vault.example.com"></div>
          <div class="settings-row"><label class="settings-label">Email</label><input id="uf-vault-email" class="settings-input" placeholder="you@example.com"></div>
          <div class="settings-row"><label class="settings-label">Master Password</label><input id="uf-vault-pass" class="settings-input" type="password" placeholder="Only required for Login / Unlock"></div>
          <div class="settings-row" style="margin-top:10px;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;">
            <span id="uf-vault-msg" style="font-size:11px;flex:1;margin-right:8px"></span>
            <button class="admin-btn-add" id="uf-vault-save" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));font-weight:600;">Save Config</button>
            <button class="admin-btn-add" id="uf-vault-login" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Login</button>
            <button class="admin-btn-add" id="uf-vault-unlock" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Unlock</button>
            <button class="admin-btn-add" id="uf-vault-lock" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Lock</button>
            <button class="admin-btn-add" id="uf-vault-logout" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Logout</button>
            <button class="admin-btn-add" id="uf-vault-cancel" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Cancel</button>
          </div>
          <div style="font-size:10px;opacity:0.5;margin-top:6px;line-height:1.4">
            <strong>Login</strong> registers this device with your Vaultwarden account (once per account).<br>
            <strong>Unlock</strong> decrypts the vault — required after restart or Lock. Session is saved so the assistant can read passwords.
          </div>
        </div>
      </div>`;

    const msg = (text, color) => {
      const m = el('uf-vault-msg');
      m.textContent = text || '';
      m.style.color = color || '';
    };

    async function refreshStatus() {
      try {
        const r = await checkedFetch('/api/vault/config', { credentials: 'same-origin' });
        const d = await r.json();
        el('uf-vault-url').value = d.server_url || '';
        el('uf-vault-email').value = d.email || '';
        const installed = d.bw_installed;
        const parts = [];
        parts.push(installed ? 'bw CLI: installed' : 'bw CLI: NOT installed (install nodejs-bitwarden-cli)');
        parts.push(d.unlocked ? 'Status: UNLOCKED' : 'Status: locked');
        if (d.unlocked_at) parts.push(`Last unlock: ${d.unlocked_at.replace('T',' ').slice(0,19)}`);
        const statusEl = el('uf-vault-status');
        statusEl.textContent = parts.join(' — ');
        statusEl.style.color = !installed ? 'var(--red)' : d.unlocked ? 'var(--green,#50fa7b)' : '';
      } catch (_) {
        el('uf-vault-status').textContent = 'Failed to load vault status';
      }
    }
    await refreshStatus();

    el('uf-vault-cancel').addEventListener('click', () => { formEl.style.display = 'none'; });

    el('uf-vault-save').addEventListener('click', async () => {
      msg('Saving...');
      try {
        const r = await checkedFetch('/api/vault/config', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ server_url: el('uf-vault-url').value, email: el('uf-vault-email').value }),
        });
        const d = await r.json();
        if (d.ok) { msg('Saved', 'var(--green,#50fa7b)'); await refreshStatus(); await renderList(); }
        else msg(d.error || 'Failed', 'var(--red)');
      } catch (e) { msg('Error: ' + e.message, 'var(--red)'); }
    });

    el('uf-vault-login').addEventListener('click', async () => {
      const email = el('uf-vault-email').value.trim();
      const pass = el('uf-vault-pass').value;
      if (!email || !pass) { msg('Email + master password required', 'var(--red)'); return; }
      msg('Logging in...');
      try {
        const r = await checkedFetch('/api/vault/login', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, master_password: pass }),
        });
        const d = await r.json();
        if (d.ok) {
          msg(d.already ? 'Already logged in — use Unlock' : 'Logged in', 'var(--green,#50fa7b)');
          el('uf-vault-pass').value = '';
          await refreshStatus(); await renderList();
        } else msg(d.error || 'Login failed', 'var(--red)');
      } catch (e) { msg('Error: ' + e.message, 'var(--red)'); }
    });

    el('uf-vault-unlock').addEventListener('click', async () => {
      const pass = el('uf-vault-pass').value;
      if (!pass) { msg('Master password required', 'var(--red)'); return; }
      msg('Unlocking...');
      try {
        const r = await checkedFetch('/api/vault/unlock', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ master_password: pass }),
        });
        const d = await r.json();
        if (d.ok) {
          msg('Vault unlocked', 'var(--green,#50fa7b)');
          el('uf-vault-pass').value = '';
          await refreshStatus(); await renderList();
        } else msg(d.error || 'Unlock failed', 'var(--red)');
      } catch (e) { msg('Error: ' + e.message, 'var(--red)'); }
    });

    el('uf-vault-lock').addEventListener('click', async () => {
      msg('Locking...');
      try {
        await checkedFetch('/api/vault/lock', { method: 'POST', credentials: 'same-origin' });
        msg('Locked', 'var(--green,#50fa7b)');
        await refreshStatus(); await renderList();
      } catch (e) { msg('Error: ' + e.message, 'var(--red)'); }
    });

    el('uf-vault-logout').addEventListener('click', async () => {
      if (!await window.styledConfirm('Log out of Bitwarden CLI? You\'ll need to re-enter your master password to log back in.', { confirmText: 'Log out' })) return;
      msg('Logging out...');
      try {
        await checkedFetch('/api/vault/logout', { method: 'POST', credentials: 'same-origin' });
        msg('Logged out', 'var(--green,#50fa7b)');
        await refreshStatus(); await renderList();
      } catch (e) { msg('Error: ' + e.message, 'var(--red)'); }
    });
  }

  // ── MCP form — full management view ──
  async function showMcpForm(editId) {
    // Toggle an in-flight loading state on a button (disabled + dimmed + label).
    function _setBtnLoading(btn, loading, label) {
      if (!btn) return;
      btn.disabled = loading;
      btn.style.opacity = loading ? '0.6' : '';
      btn.style.cursor = loading ? 'progress' : '';
      if (label != null) btn.textContent = label;
    }
    function _showMcpPasteback(id) {
      const msg = el('uf-mcp-msg'); if (!msg) return;
      if (el('uf-mcp-pasteback')) return;  // already shown
      msg.innerHTML =
        'Authorize in the opened tab. If the redirect fails (remote access), paste the resulting URL here: ' +
        '<input id="uf-mcp-pasteback" class="settings-input" placeholder="http://localhost:7777/api/mcp/oauth/callback?code=..." style="margin-top:4px">' +
        '<button class="admin-btn-sm" id="uf-mcp-paste-go" style="margin-top:4px">Submit</button>';
      const pasteGo = el('uf-mcp-paste-go');
      if (pasteGo) pasteGo.addEventListener('click', async () => {
        const cb = el('uf-mcp-pasteback').value.trim();
        if (!cb) return;
        const pf = new FormData(); pf.append('callback_url', cb);
        _setBtnLoading(pasteGo, true, 'Submitting…');
        try {
          await checkedFetch(`/api/mcp/oauth/exchange/${id}`, { method: 'POST', credentials: 'same-origin', body: pf });
        } finally {
          _setBtnLoading(pasteGo, false, 'Submit');
        }
      });
    }

    // Drives the OAuth flow: waits for the auth_url (discovery+DCR may lag),
    // opens it once, then resolves on connected/error.
    async function _handleMcpAuth(id, initialAuthUrl, tries = 90) {
      let opened = false;
      const openAuth = (u) => { if (!opened && u) { opened = true; window.open(u, '_blank', 'noopener'); _showMcpPasteback(id); } };
      openAuth(initialAuthUrl);
      const msg = el('uf-mcp-msg');
      let fails = 0;
      for (let i = 0; i < tries; i++) {
        await new Promise(res => setTimeout(res, 2000));
        try {
          const r = await checkedFetch('/api/mcp/servers', { credentials: 'same-origin' });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const list = await r.json();
          fails = 0;
          const s = Array.isArray(list) ? list.find(x => x.id === id) : null;
          if (!s) continue;
          if (s.auth_url) openAuth(s.auth_url);
          if (s.status === 'connected') {
            if (msg) msg.textContent = `Connected (${s.tool_count || 0} tools)`;
            void refreshReadyNativeCatalog();
            await renderList(); return;
          }
          if (s.status === 'error') {
            if (msg) msg.textContent = `Failed: ${s.error || 'unknown'}`; return;
          }
        } catch (e) {
          // Tolerate a single blip, but surface persistent failures instead of
          // silently polling until timeout.
          if (++fails >= 5 && msg) msg.textContent = `Status check failing (${e.message || 'network error'}) — still retrying…`;
        }
      }
      if (msg) msg.textContent = 'Authorization timed out. Reconnect from the server list to retry.';
    }
    if (editId && editId !== 'new') {
      // Show management view for existing server
      formEl.innerHTML = '<div class="admin-card" style="margin-top:8px"><span style="opacity:0.5;font-size:11px">Loading...</span></div>';
      try {
        const res = await checkedFetch('/api/mcp/servers', { credentials: 'same-origin' });
        const servers = await res.json();
        const srv = servers.find(s => (s.id || s.name) === editId);
        if (!srv) { formEl.innerHTML = '<div class="admin-card" style="margin-top:8px">Server not found</div>'; return; }
        const esc = s => String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;');
        const requiresAuth = srv.needs_oauth || srv.status === 'needs_auth';
        const statusColor = srv.is_enabled === false ? 'var(--fg)' : requiresAuth ? '#e5a33a' : srv.status === 'connected' ? 'var(--green,#50fa7b)' : srv.status === 'error' ? 'var(--red)' : 'var(--fg)';
        const toolInfo = srv.tool_counts_known ? `${srv.enabled_tool_count}/${srv.tool_count} configured tools` : 'tool count unavailable';
        const observed = srv.observation && typeof srv.observation === 'object' ? srv.observation : null;
        const obsTime = Number.isFinite(observed?.observed_at) ? new Date(observed.observed_at * 1000).toLocaleString() : 'not observed';
        const ms = value => Number.isFinite(value) && value >= 0 ? `${Math.round(value)} ms` : 'unavailable';
        const callTime = Number.isFinite(observed?.last_call_at) ? new Date(observed.last_call_at * 1000).toLocaleString() : 'not observed';
        const category = ['transport','tool_error'].includes(observed?.last_error_category) ? observed.last_error_category.replace('_',' ') : 'none observed';
        const health = observed ? `Python manager · generation ${Number.isSafeInteger(observed.generation) ? observed.generation : 'unknown'} · ${esc(observed.status)} · ${esc(obsTime)} · discovery ${ms(observed.discover_ms)} · last call ${ms(observed.last_call_ms)} at ${esc(callTime)} (generation ${Number.isSafeInteger(observed.last_call_generation) ? observed.last_call_generation : 'unknown'}) · ${category}` : 'Python manager: no observation yet';
        const statusText = srv.is_enabled === false ? 'Disabled' : requiresAuth ? 'Needs authorization' : srv.status === 'connected' ? `Connected (${toolInfo})` : srv.status === 'connecting' ? 'Connecting' : srv.status === 'error' ? 'Connection error' : 'Disconnected';
        formEl.innerHTML = `
          <div class="admin-card" style="margin-top:8px">
            <h2 style="font-size:13px">${esc(srv.name)}</h2>
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px">
              <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${statusColor}"></span>
              <span style="font-size:11px;opacity:0.7">${statusText}</span>
            </div>
            <p style="font-size:11px;opacity:0.75">${health}. Managed-agent connection health and turn-specific effective permissions are not shown here.</p>
            <details><summary>Access and destination</summary>
              <p>Origin: ${srv.configuration_origin === 'built_in' ? 'built-in' : 'configured'} · Transport: ${esc(srv.transport || 'unknown')} · Destination: ${srv.transport_origin ? esc(srv.transport_origin) : srv.transport === 'stdio' ? 'local process; network behavior unknown' : 'unknown'}.</p>
              <p>Requested filesystem and network access are not declared here. Configured tool switches do not establish current-turn permission. Authentication configuration: ${srv.has_oauth ? 'present' : 'not reported'}. Server configuration has no represented expiry; operation grants are managed separately.</p>
            </details>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;justify-content:flex-end;">
              <span id="uf-mcp-msg" style="font-size:11px;flex:1;margin-right:8px"></span>
              ${srv.needs_oauth ? `<a href="/api/mcp/oauth/authorize/${srv.id}" target="_blank" class="admin-btn-add" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));text-decoration:none;font-weight:600;">Authorize</a>` : ''}
              <button class="admin-btn-add" id="uf-mcp-reconnect" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Reconnect</button>
              <button class="admin-btn-add" id="uf-mcp-toggle" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">${srv.is_enabled ? 'Disable' : 'Enable'}</button>
              <button class="admin-btn-add" id="uf-mcp-cancel" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Close</button>
            </div>
            <div id="uf-mcp-tools-panel"></div>
          </div>`;
        // Reconnect
        el('uf-mcp-reconnect').addEventListener('click', async () => {
          const msg = el('uf-mcp-msg'); msg.textContent = 'Reconnecting...';
          try {
            const r = await checkedFetch(`/api/mcp/servers/${srv.id}/reconnect`, { method: 'POST', credentials: 'same-origin' });
            const d = await r.json();
            msg.textContent = d.connected ? `Connected (${d.tool_count} tools)` : `Failed: ${d.error || 'unknown'}`;
            void refreshReadyNativeCatalog();
            await renderList();
            showMcpForm(editId); // refresh this view
          } catch (e) { msg.textContent = 'Failed'; }
        });
        // Toggle enable/disable
        el('uf-mcp-toggle').addEventListener('click', async () => {
          const fd = new FormData(); fd.append('is_enabled', String(!srv.is_enabled));
          await checkedFetch(`/api/mcp/servers/${srv.id}`, { method: 'PATCH', body: fd, credentials: 'same-origin' });
          void refreshReadyNativeCatalog();
          await renderList();
          showMcpForm(editId);
        });
        el('uf-mcp-cancel').addEventListener('click', () => { formEl.style.display = 'none'; });
        // Load tools list
        if (srv.status === 'connected' && srv.tool_count > 0) {
          const panel = el('uf-mcp-tools-panel');
          try {
            const tr = await checkedFetch(`/api/mcp/servers/${srv.id}/tools`, { credentials: 'same-origin' });
            const tools = await tr.json();
            if (tools.length) {
              const disabled = new Set(tools.filter(t => t.is_disabled).map(t => t.name));
              panel.innerHTML = `<div class="mcp-tools-header"><span>Tools</span><span style="display:flex;gap:8px;align-items:center"><span class="mcp-tools-count">${tools.length - disabled.size}/${tools.length} enabled</span><a href="#" id="uf-mcp-all">All</a> <a href="#" id="uf-mcp-none">None</a></span></div><div class="mcp-tools-list">${tools.map(t => `<label title="${esc(t.description)}"><input type="checkbox" data-mcp-tool-name="${esc(t.name)}" ${!t.is_disabled ? 'checked' : ''}><span><strong>${esc(t.name)}</strong> <span style="opacity:0.5">— ${esc((t.description||'').slice(0,80))}</span></span></label>`).join('')}</div>`;
              const saveFn = async () => {
                const dis = [];
                panel.querySelectorAll('input[type=checkbox]').forEach(cb => { if (!cb.checked) dis.push(cb.dataset.mcpToolName); });
                await checkedFetch(`/api/mcp/servers/${srv.id}/tools`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ disabled: dis }) });
                void refreshReadyNativeCatalog();
                const cnt = panel.querySelector('.mcp-tools-count');
                if (cnt) cnt.textContent = `${tools.length - dis.length}/${tools.length} enabled`;
              };
              panel.querySelectorAll('input[type=checkbox]').forEach(cb => cb.addEventListener('change', saveFn));
              el('uf-mcp-all')?.addEventListener('click', (e) => { e.preventDefault(); panel.querySelectorAll('input[type=checkbox]').forEach(cb => cb.checked = true); saveFn(); });
              el('uf-mcp-none')?.addEventListener('click', (e) => { e.preventDefault(); panel.querySelectorAll('input[type=checkbox]').forEach(cb => cb.checked = false); saveFn(); });
            }
          } catch (_) { panel.innerHTML = '<span style="opacity:0.5;font-size:11px">Failed to load tools</span>'; }
        }
      } catch (_) { formEl.innerHTML = '<div class="admin-card" style="margin-top:8px">Failed to load server</div>'; }
    } else {
      // Add new MCP server form
      formEl.innerHTML = `
        <div class="admin-card" style="margin-top:8px">
          <h2 style="font-size:13px">Add MCP Server</h2>
          <div class="settings-col">
            <div class="settings-row"><label class="settings-label">Name</label><input id="uf-mcp-name" class="settings-input" placeholder="Server name"></div>
            <div class="settings-row"><label class="settings-label">Transport</label><select id="uf-mcp-transport" class="settings-input"><option value="stdio">stdio</option><option value="sse">SSE</option><option value="http">Streamable HTTP</option></select></div>
            <div id="uf-mcp-stdio-fields" style="display:flex;flex-direction:column;gap:6px;">
              <div class="settings-row"><label class="settings-label">Command</label><input id="uf-mcp-cmd" class="settings-input" placeholder="npx"></div>
              <div class="settings-row"><label class="settings-label">Args</label><input id="uf-mcp-args" class="settings-input" placeholder='["-y", "@modelcontextprotocol/server-filesystem"]'></div>
              <div class="settings-row"><label class="settings-label">Env</label><input id="uf-mcp-env" class="settings-input" placeholder='{"KEY": "value"}'></div>
            </div>
            <div id="uf-mcp-sse-fields" style="display:none;flex-direction:column;gap:6px;">
              <div class="settings-row"><label class="settings-label">URL</label><input id="uf-mcp-url" class="settings-input" placeholder="http://localhost:3001/sse"></div>
            </div>
            <div class="settings-row" style="margin-top:10px;align-items:center;justify-content:flex-end;gap:6px;">
              <span id="uf-mcp-msg" style="font-size:11px;flex:1;margin-right:8px"></span>
              <button class="admin-btn-add" id="uf-mcp-save" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));font-weight:600;">Save</button>
              <button class="admin-btn-add" id="uf-mcp-cancel" style="background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">Cancel</button>
            </div>
          </div>
        </div>`;
      el('uf-mcp-transport').addEventListener('change', () => {
        const v = el('uf-mcp-transport').value;
        const isUrl = (v === 'sse' || v === 'http');
        el('uf-mcp-stdio-fields').style.display = isUrl ? 'none' : 'flex';
        el('uf-mcp-sse-fields').style.display = isUrl ? 'flex' : 'none';
        const urlInput = el('uf-mcp-url');
        if (urlInput) urlInput.placeholder = (v === 'http') ? 'https://mcp.example.com/mcp' : 'http://localhost:3001/sse';
      });
      el('uf-mcp-cancel').addEventListener('click', () => { formEl.style.display = 'none'; });
      el('uf-mcp-save').addEventListener('click', async () => {
        const transport = el('uf-mcp-transport').value;
        // routes/mcp_routes.py uses FastAPI Form(...) — send multipart, not JSON.
        const fd = new FormData();
        fd.append('name', el('uf-mcp-name').value);
        fd.append('transport', transport);
        if (transport === 'stdio') {
          fd.append('command', el('uf-mcp-cmd').value);
          let args = '[]'; try { args = JSON.stringify(JSON.parse(el('uf-mcp-args').value || '[]')); } catch (_) {}
          let env  = '{}'; try { env  = JSON.stringify(JSON.parse(el('uf-mcp-env').value  || '{}')); } catch (_) {}
          fd.append('args', args);
          fd.append('env', env);
        } else {
          fd.append('url', el('uf-mcp-url').value);
        }
        const saveBtn = el('uf-mcp-save'), cancelBtn = el('uf-mcp-cancel');
        const _origLabel = saveBtn.textContent;
        _setBtnLoading(saveBtn, true, 'Saving…'); if (cancelBtn) cancelBtn.disabled = true;
        try {
          const r = await checkedFetch('/api/mcp/servers', { method: 'POST', credentials: 'same-origin', body: fd });
          const data = await r.json().catch(() => ({}));
          if(r.ok)void refreshReadyNativeCatalog();
          if (r.ok && data.needs_auth) {
            el('uf-mcp-msg').textContent = 'Preparing authorization…';
            _handleMcpAuth(data.id, data.auth_url);
          } else if (r.ok && (data.connected || data.status === 'connected')) {
            el('uf-mcp-msg').textContent = `Connected (${data.tool_count || 0} tools)`;
            formEl.style.display = 'none'; await renderList();
          } else if (r.ok) {
            el('uf-mcp-msg').textContent = 'Saved'; formEl.style.display = 'none'; await renderList();
          } else {
            el('uf-mcp-msg').textContent = `Failed (${r.status})`;
          }
        } catch (_) { el('uf-mcp-msg').textContent = 'Failed'; }
        finally { _setBtnLoading(saveBtn, false, _origLabel); if (cancelBtn) cancelBtn.disabled = false; }
      });
    }
  }

  async function showAgentForm(kind, editId) {
    const cfg = AGENT_CONFIGS[kind] || AGENT_CONFIGS.codex;
    let tokens = [];
    try {
      const tokRes = await checkedFetch('/api/tokens', { credentials: 'same-origin' });
      if (tokRes.ok) tokens = await tokRes.json();
    } catch (_) {}

    const toolScopes = [
      { key: 'sessions:read', label: 'Sessions read', detail: 'Read your sessions and bounded progress' },
      { key: 'sessions:write', label: 'Sessions write', detail: 'Create sessions and submit actor input' },
      { key: 'todos:read', label: 'Todos', detail: 'Read notes and checklists' },
      { key: 'todos:write', label: 'Todos write', detail: 'Create, update, delete, and toggle todo items' },
      { key: 'documents:read', label: 'Documents', detail: 'Read documents when a document API is enabled' },
      { key: 'documents:write', label: 'Documents write', detail: 'Create and update draft documents' },
      { key: 'email:read', label: 'Email', detail: 'Read email when an email API is enabled' },
      { key: 'email:draft', label: 'Email drafts', detail: 'Create email reply drafts without sending' },
      { key: 'email:send', label: 'Email send', detail: 'Send email directly' },
      { key: 'calendar:read', label: 'Calendar', detail: 'Read calendar events when enabled' },
      { key: 'calendar:write', label: 'Calendar write', detail: 'Create and update calendar events' },
      { key: 'memory:read', label: 'Memory', detail: 'Read memory when enabled' },
      { key: 'memory:write', label: 'Memory write', detail: 'Write memory when enabled' },
      { key: 'cookbook:read', label: 'Cookbook', detail: 'List cookbook tasks + tail their tmux output (debug a model serve from outside the UI)' },
      { key: 'cookbook:launch', label: 'Cookbook launch', detail: 'Launch and stop cookbook serve tasks. Powerful: runs SSH commands on your configured servers, bounded by the same allowlist the UI uses (vllm/python3/sglang/llama-server/...)' },
    ];
    // Strict name-prefix match keeps Codex and Claude tokens in their own forms.
    const agentTokens = (Array.isArray(tokens) ? tokens : []).filter(tok =>
      (tok.name || '').toLowerCase().startsWith(cfg.namePrefix)
    );
    const current = agentTokens.find(t => String(t.id) === String(editId));
    const _scopeIcons = {
      todos: uiIcon("tasks",14,{"role":"inherit"}),
      documents: uiIcon("document",14,{"role":"inherit"}),
      email: uiIcon("email",14,{"role":"inherit"}),
      calendar: uiIcon("calendar",14,{"role":"inherit"}),
      memory: uiIcon("memory",14,{"role":"inherit"}),
      cookbook: uiIcon("cookbook",14,{"role":"inherit"}),
    };
    const _scopeNiceLabel = (label) => label.replace(/\s+(write|drafts?|send)$/i, '');
    const _scopeAction = (key) => (key.split(':')[1] || '').toLowerCase();
    const _pillStyle = (action) => {
      if (action === 'read') return 'background:rgba(150,150,150,0.18);color:var(--fg-muted,#888);';
      return 'background:color-mix(in srgb, var(--accent, var(--red)) 18%, transparent);color:var(--accent, var(--red));';
    };
    const scopeToggles = (t) => {
      const scopes = new Set(t.scopes || []);
      return toolScopes.map(scope => {
        const tool = scope.key.split(':')[0];
        const action = _scopeAction(scope.key);
        const icon = _scopeIcons[tool] || '';
        const niceLabel = _scopeNiceLabel(scope.label);
        return `
        <label class="settings-row" style="align-items:center;gap:8px;display:flex;min-height:30px;padding:2px 0;">
          <span style="opacity:0.7;display:inline-flex;align-items:center;justify-content:center;width:16px;flex-shrink:0;">${icon}</span>
          <span class="settings-label" style="width:75px;flex-shrink:0;padding:0;">${esc(niceLabel)}</span>
          <span style="font-size:9px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;padding:1px 7px;border-radius:999px;flex-shrink:0;min-width:44px;text-align:center;margin-left:-3px;box-sizing:border-box;${_pillStyle(action)}">${esc(action)}</span>
          <span style="font-size:11px;line-height:1.35;opacity:0.62;flex:1;min-width:0;">${esc(scope.detail)}</span>
          <label class="admin-switch" style="margin-left:auto;flex-shrink:0;"><input type="checkbox" class="uf-codex-scope" data-token-id="${esc(t.id)}" data-scope="${esc(scope.key)}" ${scopes.has(scope.key) ? 'checked' : ''}><span class="admin-slider"></span></label>
        </label>`;
      }).join('');
    };
    const origin = window.location.origin || '';
    const setupForToken = (token) => cfg.buildSetup(origin, token);

    // Inline editor for the existing token the user clicked into (current).
    // Shows the rename input, the prefix/last-used, and scope toggles that
    // PATCH /api/tokens/{id} on change. The integration row's trash button
    // handles revoke, so no Revoke button in here.
    const editExistingHtml = current ? `
      <div style="border:1px solid var(--border);border-radius:6px;padding:9px 10px;margin-bottom:8px;">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
          <input type="text" id="uf-codex-existing-rename" data-token-id="${esc(current.id)}" value="${esc(current.name || cfg.defaultName)}" style="font-size:12px;font-weight:600;padding:3px 6px;flex:1;background:transparent;border:1px solid transparent;border-radius:4px;" title="Click to rename">
          <span style="font-size:10px;opacity:0.55;">${esc(current.token_prefix || 'token')}...${current.last_used_at ? ` · Last used ${new Date(current.last_used_at).toLocaleDateString()}` : ' · Never used'}</span>
        </div>
        <div style="font-size:11px;font-weight:600;opacity:0.62;margin-bottom:4px;">Permissions</div>
        ${scopeToggles(current)}
        <div id="uf-codex-existing-msg" style="font-size:11px;min-height:14px;margin-top:4px;"></div>
      </div>` : '';

    formEl.innerHTML = `
      <div class="admin-card" style="margin-top:8px">
        <div class="settings-col">
          ${editExistingHtml}
          <div id="uf-codex-prompt" style="display:${current ? 'none' : 'block'};padding:6px 0;">
            <div style="font-size:11px;opacity:0.7;margin-bottom:6px;">Name this ${esc(cfg.word)} agent so you can tell it apart from other ones (e.g. "${esc(cfg.defaultName)} — laptop").</div>
            <input type="text" id="uf-codex-name-input" class="settings-select" placeholder="${esc(cfg.defaultName)}" style="width:100%;font-size:12px;padding:6px 8px;">
          </div>
          <div id="uf-codex-pending" style="display:none;align-items:center;gap:8px;padding:6px 0;font-size:11px;opacity:0.7;"></div>
          <div id="uf-codex-reveal" style="display:none;width:100%;box-sizing:border-box;">
            <div style="font-weight:600;font-size:12px;margin-bottom:6px;">Access token</div>

            <div style="font-size:11px;opacity:0.62;margin-bottom:4px;">Copy this token, it won't be shown again.</div>
            <div style="position:relative;">
              <code id="uf-codex-token" style="display:block;word-break:break-all;font-size:11px;padding:6px 30px 6px 8px;background:rgba(0,0,0,0.08);border-radius:4px;"></code>
              <button type="button" class="admin-btn-sm" id="uf-codex-copy-token" title="Copy token" aria-label="Copy token" style="position:absolute;right:4px;top:50%;transform:translateY(-50%);padding:3px 5px;background:none;border:none;color:inherit;opacity:0.7;cursor:pointer;display:inline-flex;align-items:center;">
                ${uiIcon("copy",13,{"role":"inherit"})}
              </button>
            </div>

            <div style="margin-top:14px;font-weight:600;font-size:11px;margin-bottom:4px;">Quickstart &mdash; simply paste directly in your terminal.</div>
            <div style="font-size:11px;opacity:0.62;margin-bottom:6px;">${cfg.setupDescription}</div>
            <pre style="margin:0;white-space:pre;overflow-x:auto;max-height:220px;overflow-y:auto;font-size:10px;line-height:1.45;padding:8px 10px;background:rgba(0,0,0,0.08);border-radius:4px;width:100%;box-sizing:border-box;"><code id="uf-codex-setup-code"></code></pre>

            <div style="margin-top:14px;display:flex;align-items:center;gap:8px;">
              <span style="font-weight:600;font-size:11px;">Configure access</span>
              <span style="flex:1"></span>
              <button type="button" class="admin-btn-sm" id="uf-codex-copy-setup" title="Copy setup" aria-label="Copy setup" style="font-size:11px;font-weight:normal;display:inline-flex;align-items:center;gap:5px;opacity:0.85;">
                ${uiIcon("copy",11,{"role":"inherit"})}
                <span>Copy</span>
              </button>
              <button type="button" class="admin-btn-sm" id="uf-codex-toggle-config" aria-expanded="false" style="font-size:11px;font-weight:normal;display:inline-flex;align-items:center;gap:5px;opacity:0.85;">
                ${uiIcon("chevron-down",10,{"role":"inherit","style":"transition:transform 0.15s","id":"uf-codex-toggle-config-caret"})}
                <span>Configure</span>
              </button>
            </div>
            <div id="uf-codex-config-body" style="display:none;">
              <div style="font-size:11px;opacity:0.62;margin:4px 0 6px;">Toggle which Open Clank tools this agent can use. New agents start with chat only.</div>
              <div id="uf-codex-inline-scopes"></div>
            </div>
          </div>
          <div class="settings-row" style="margin-top:10px;align-items:center;gap:6px;">
            <button class="admin-btn-add" id="uf-codex-cancel" style="display:inline-flex;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">
              ${uiIcon("close",11,{"role":"inherit"})}
              Cancel
            </button>
            <span id="uf-codex-msg" style="font-size:11px;flex:1;text-align:center;"></span>
            <button class="admin-btn-add" id="uf-codex-revoke" style="display:none;align-items:center;gap:5px;background:color-mix(in srgb, var(--color-error) 10%, transparent);color:var(--color-error);border:1px solid var(--color-error);font-weight:600;">
              ${uiIcon("trash",11,{"role":"inherit"})}
              Revoke
            </button>
            <button class="admin-btn-add" id="uf-codex-create-btn" style="display:${current ? 'none' : 'inline-flex'};align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));">
              ${uiIcon("key",11,{"role":"inherit"})}
              Create token
            </button>
            <button class="admin-btn-add" id="uf-codex-save" style="display:none;align-items:center;gap:5px;background:transparent;color:var(--accent, var(--red));border-color:color-mix(in srgb, var(--accent, var(--red)) 45%, var(--border));font-weight:600;">
              ${uiIcon("check",11,{"role":"inherit"})}
              Save
            </button>
          </div>
        </div>
      </div>`;

    // Editing an existing token: surface Revoke alongside Cancel, and stash
    // the id so the Revoke handler knows what to DELETE.
    if (current) {
      formEl.dataset.createdTokenId = String(current.id);
      const revokeBtn = el('uf-codex-revoke');
      if (revokeBtn) revokeBtn.style.display = 'inline-flex';
      // Inline rename + per-scope PATCH on change.
      const renameInput = el('uf-codex-existing-rename');
      if (renameInput) {
        const original = renameInput.value;
        const commit = async () => {
          const name = (renameInput.value || '').trim();
          if (!name || name === original) return;
          try {
            const r = await checkedFetch(`/api/tokens/${renameInput.dataset.tokenId}`, {
              method: 'PATCH', credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name }),
            });
            if (!r.ok) throw new Error('Save failed');
            notifyIntegrationsChanged();
          } catch (_) { renameInput.value = original; }
        };
        renameInput.addEventListener('blur', commit);
        renameInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); renameInput.blur(); } });
      }
      formEl.querySelectorAll('.uf-codex-scope').forEach(cb => {
        cb.addEventListener('change', async () => {
          const msg = el('uf-codex-existing-msg');
          const scopes = ['chat'].concat(
            Array.from(formEl.querySelectorAll('.uf-codex-scope:checked')).map(input => input.dataset.scope)
          );
          try {
            const r = await checkedFetch(`/api/tokens/${cb.dataset.tokenId}`, {
              method: 'PATCH', credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ scopes }),
            });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.detail || 'Failed');
            if (msg) { msg.textContent = 'Saved'; msg.style.color = 'var(--green, #50fa7b)'; setTimeout(() => { msg.textContent = ''; }, 1200); }
            notifyIntegrationsChanged();
          } catch (err) {
            cb.checked = !cb.checked;
            if (msg) { msg.textContent = (err && err.message) || 'Failed'; msg.style.color = 'var(--red)'; }
          }
        });
      });
    }

    el('uf-codex-cancel')?.addEventListener('click', () => { formEl.style.display = 'none'; });

    // Configure access — collapsed by default so the reveal panel doesn't
    // dump 13 toggles at once. Click reveals + rotates the caret.
    el('uf-codex-toggle-config')?.addEventListener('click', () => {
      const body = el('uf-codex-config-body');
      const btn = el('uf-codex-toggle-config');
      const caret = el('uf-codex-toggle-config-caret');
      if (!body || !btn) return;
      const open = body.style.display === 'none';
      body.style.display = open ? '' : 'none';
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (caret) caret.style.transform = open ? 'rotate(180deg)' : '';
    });

    el('uf-codex-save')?.addEventListener('click', async () => {
      const msg = el('uf-codex-msg');
      const tokenId = formEl.dataset.createdTokenId;
      if (!tokenId) { formEl.style.display = 'none'; return; }
      const scopes = ['chat'].concat(
        Array.from(formEl.querySelectorAll('#uf-codex-inline-scopes .uf-codex-scope:checked'))
          .map(input => input.dataset.scope)
      );
      try {
        const r = await checkedFetch(`/api/tokens/${tokenId}`, {
          method: 'PATCH', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scopes }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.detail || 'Failed');
        if (msg) { msg.textContent = 'Saved'; msg.style.color = 'var(--green, #50fa7b)'; }
        await renderList();
        setTimeout(() => { formEl.style.display = 'none'; }, 350);
      } catch (err) {
        if (msg) { msg.textContent = err?.message || 'Save failed'; msg.style.color = 'var(--red)'; }
      }
    });

    // Revoke = delete this agent token entirely. Confirmation prompt keeps
    // it from being a one-click footgun. Closes the form on success.
    el('uf-codex-revoke')?.addEventListener('click', async () => {
      const tokenId = formEl.dataset.createdTokenId;
      if (!tokenId) return;
      const ok = window.styledConfirm
        ? await window.styledConfirm(`Revoke this ${cfg.word} agent token? Integrations using it will lose access.`, { confirmText: 'Revoke', danger: true })
        : confirm(`Revoke this ${cfg.word} agent token? Integrations using it will lose access.`);
      if (!ok) return;
      const msg = el('uf-codex-msg');
      try {
        const r = await checkedFetch(`/api/tokens/${tokenId}`, { method: 'DELETE', credentials: 'same-origin' });
        if (!r.ok) throw new Error('Revoke failed');
        if (msg) { msg.textContent = 'Revoked'; msg.style.color = 'var(--color-error)'; }
        await renderList();
        setTimeout(() => { formEl.style.display = 'none'; }, 350);
      } catch (err) {
        if (msg) { msg.textContent = err?.message || 'Revoke failed'; msg.style.color = 'var(--red)'; }
      }
    });

    const _autoCreateCodex = async () => {
      const msg = el('uf-codex-msg');
      const prompt = el('uf-codex-prompt');
      const pending = el('uf-codex-pending');
      const createBtn = el('uf-codex-create-btn');
      if (prompt) prompt.style.display = 'none';
      if (createBtn) createBtn.style.display = 'none';
      // Whirlpool spinner while the POST is in flight.
      let _wp = null;
      if (pending) {
        pending.innerHTML = '';
        pending.style.display = 'flex';
        try {
          const sp = window.spinnerModule || (await import('./spinner.js')).default;
          _wp = sp.createWhirlpool(14);
          _wp.element.style.cssText = 'display:inline-flex;width:14px;height:14px;margin:0 4px 0 0;';
          pending.appendChild(_wp.element);
          pending.appendChild(document.createTextNode('Creating token…'));
        } catch (_) {
          pending.textContent = 'Creating token…';
        }
      }
      const existingNames = new Set(agentTokens.map(t => (t.name || '').trim()));
      const nameInput = el('uf-codex-name-input');
      // User-typed name wins. Empty / whitespace falls back to the default,
      // auto-suffixed with " 2", " 3"… so two tokens never collide.
      let name = (nameInput && nameInput.value || '').trim() || cfg.defaultName;
      if (existingNames.has(name)) {
        let n = 2;
        const base = name;
        while (existingNames.has(name)) { name = `${base} ${n++}`; }
      }
      // Minimum scope on creation so the token isn't effectively saved
      // with everything granted before the user has clicked Save. The
      // UI toggles below are pre-checked as a preview of what *will*
      // be granted; nothing else is persisted server-side until Save.
      const fd = new FormData();
      fd.append('name', name);
      fd.append('scopes', 'chat');
      try {
        const r = await checkedFetch('/api/tokens', { method: 'POST', credentials: 'same-origin', body: fd });
        const d = await r.json();
        if (!r.ok) throw new Error(d.detail || 'Failed');
        if (_wp) { try { _wp.destroy(); } catch (_) {} }
        if (pending) pending.style.display = 'none';
        el('uf-codex-token').textContent = d.token || '';
        el('uf-codex-reveal').style.display = '';
        const setupBtn = el('uf-codex-copy-setup');
        if (setupBtn) setupBtn.dataset.token = d.token || '';
        const setupCode = el('uf-codex-setup-code');
        if (setupCode) setupCode.textContent = setupForToken(d.token || '');
        // Populate inline scope toggles for the just-created token with
        // ALL scopes pre-checked as a UI preview — the underlying token
        // still only has 'chat' until the user clicks Save below.
        const uiToken = { id: d.id, scopes: ['chat'].concat(toolScopes.map(s => s.key)) };
        const inlineEl = el('uf-codex-inline-scopes');
        if (inlineEl) {
          inlineEl.innerHTML = `
            <div class="uf-codex-token" data-token-id="${esc(uiToken.id)}">
              ${scopeToggles(uiToken)}
              <div class="uf-codex-scope-msg" data-token-id="${esc(uiToken.id)}" style="font-size:11px;min-height:14px;"></div>
            </div>`;
          // No auto-PATCH: scope toggles only persist on Save click below.
        }
        // Now that the token exists, surface the Save button.
        const saveBtn = el('uf-codex-save');
        if (saveBtn) saveBtn.style.display = 'inline-flex';
        // Remember the created token id so Save can PATCH its scopes.
        formEl.dataset.createdTokenId = String(uiToken.id);
        if (msg) {
          msg.textContent = `Created "${name}".`;
          msg.style.color = 'var(--green, #50fa7b)';
        }
        await renderList();
      } catch (err) {
        if (_wp) { try { _wp.destroy(); } catch (_) {} }
        if (pending) pending.style.display = 'none';
        if (msg) {
          msg.textContent = err?.message || 'Failed';
          msg.style.color = 'var(--red)';
        }
      }
    };
    // Bind the explicit Create button; no auto-creation.
    el('uf-codex-create-btn')?.addEventListener('click', () => { _autoCreateCodex(); });
    const _copyCodexToken = async (text) => {
      const value = String(text || '');
      if (!value) return false;
      if (navigator.clipboard && window.isSecureContext) {
        try {
          await navigator.clipboard.writeText(value);
          return true;
        } catch (_) {}
      }
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', 'readonly');
      ta.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;z-index:-1;';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, value.length);
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
      ta.remove();
      return ok;
    };
    const _selectTextFallback = (text, containerId) => {
      const code = document.createElement('pre');
      code.textContent = text;
      code.style.cssText = 'white-space:pre-wrap;word-break:break-word;font-size:10px;margin:6px 0 0;';
      el(containerId)?.appendChild(code);
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    };
    const COPY_ICON = uiIcon("copy",13,{"role":"inherit"});
    const CHECK_ICON = uiIcon("check",13,{"role":"inherit"});
    el('uf-codex-copy-setup')?.addEventListener('click', async () => {
      const token = el('uf-codex-copy-setup')?.dataset.token || '';
      const btn = el('uf-codex-copy-setup');
      if (!token) return;
      const setup = setupForToken(token);
      const ok = await _copyCodexToken(setup);
      if (!btn) return;
      if (ok) {
        btn.innerHTML = CHECK_ICON;
        btn.style.color = 'var(--accent, var(--red))';
        btn.style.opacity = '1';
      } else {
        _selectTextFallback(setup, 'uf-codex-reveal');
      }
      setTimeout(() => {
        const latest = el('uf-codex-copy-setup');
        if (latest) { latest.innerHTML = COPY_ICON; latest.style.color = ''; latest.style.opacity = '0.7'; }
      }, 1600);
    });
    el('uf-codex-copy-token')?.addEventListener('click', async () => {
      const token = el('uf-codex-token')?.textContent || '';
      const ok = await _copyCodexToken(token);
      const btn = el('uf-codex-copy-token');
      if (!btn) return;
      if (ok) {
        btn.innerHTML = CHECK_ICON;
        btn.style.color = 'var(--accent, var(--red))';
        btn.style.opacity = '1';
      } else {
        _selectTextFallback(token, 'uf-codex-reveal');
      }
      setTimeout(() => {
        const latest = el('uf-codex-copy-token');
        if (latest) { latest.innerHTML = COPY_ICON; latest.style.color = ''; latest.style.opacity = '0.7'; }
      }, 1600);
    });
    function _wireScopeChange(scope) {
      scope.querySelectorAll('.uf-codex-scope').forEach(cb => {
        if (cb.dataset.wired === '1') return;
        cb.dataset.wired = '1';
        cb.addEventListener('change', async () => {
          const tokenId = cb.dataset.tokenId;
          const panel = formEl.querySelector(`.uf-codex-token[data-token-id="${CSS.escape(tokenId)}"]`);
          const msg = formEl.querySelector(`.uf-codex-scope-msg[data-token-id="${CSS.escape(tokenId)}"]`);
          const scopes = Array.from(panel.querySelectorAll('.uf-codex-scope:checked')).map(input => input.dataset.scope);
          try {
            const r = await checkedFetch(`/api/tokens/${tokenId}`, {
              method: 'PATCH',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ scopes }),
            });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.detail || 'Failed');
            if (msg) { msg.textContent = 'Saved'; msg.style.color = 'var(--green, #50fa7b)'; }
            await renderList();
          } catch (err) {
            cb.checked = !cb.checked;
            if (msg) { msg.textContent = err?.message || 'Failed'; msg.style.color = 'var(--red)'; }
          }
        });
      });
    }
    // Note: don't call _wireScopeChange(formEl) here. The existing-token
    // editor (current) already wires its own change handler that PATCHes
    // immediately. The inline scopes for a *just-created* token should
    // remain unwired so they only persist on Save click below.
  }

  // ── Add button now drops a type-picker menu directly anchored to itself ──
  if (addBtn) {
    const _typeOptions = [
      ['api', 'API Service'],
      ['caldav', 'CalDAV Calendar'],
      ['claude', 'Claude Agent'],
      ['codex', 'Codex Agent'],
      ['carddav', 'Contacts (CardDAV)'],
      ['contacts', 'Contacts Import'],
      ['email', 'Email (IMAP/SMTP)'],
      ['mcp', 'MCP Tool Server'],
    ];
    const _iconFor = (k) => (INTG_TYPES[k]?.icon || '').replace(/width="14"/, 'width="16"').replace(/height="14"/, 'height="16"');
    const _rowsHtml = _typeOptions.map(([k, label]) => `<button type="button" class="uf-type-option" data-value="${k}" style="display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;background:transparent;border:0;color:var(--fg);font:inherit;cursor:pointer;text-align:left;"><span style="display:inline-flex;color:var(--accent, var(--red));flex-shrink:0;">${_iconFor(k)}</span><span>${esc(label)}</span></button>`).join('');

    // Anchor wrapper so the absolutely-positioned menu lands directly under
    // the add button. The button is the wrapper's only sibling.
    if (!addBtn.parentElement.classList.contains('uf-add-anchor')) {
      addBtn.parentElement.style.position = 'relative';
      addBtn.parentElement.classList.add('uf-add-anchor');
    }
    // Menu is created per open and removed on close. _closeMenu routes through
    // the bindMenuDismiss close() bound when the menu opens, so the outside-click
    // listener + Escape-stack entry are torn down alongside the node removal.
    let _menuEl = null;
    let _closeMenu = () => {};
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (_menuEl) { _closeMenu(); return; }
      const menu = document.createElement('div');
      menu.className = 'uf-add-menu';
      menu.innerHTML = _rowsHtml;
      menu.style.cssText = 'position:absolute;right:0;z-index:1000;background:var(--panel);border:1px solid var(--border);border-radius:6px;max-height:340px;overflow-y:auto;box-shadow:0 6px 18px rgba(0,0,0,0.25);min-width:220px;';
      addBtn.parentElement.appendChild(menu);
      _menuEl = menu;
      // Drop-up when there isn't enough room below the button (modal near
      // the viewport bottom, mobile keyboard up, etc.).
      const tRect = addBtn.getBoundingClientRect();
      const mRect = menu.getBoundingClientRect();
      const below = window.innerHeight - tRect.bottom;
      const above = tRect.top;
      if (mRect.height > below && above > below) {
        menu.style.top = 'auto'; menu.style.bottom = 'calc(100% + 2px)';
      } else {
        menu.style.top = 'calc(100% + 2px)'; menu.style.bottom = 'auto';
      }
      menu.querySelectorAll('.uf-type-option').forEach(btn => {
        btn.addEventListener('mouseenter', () => { btn.style.background = 'color-mix(in srgb, var(--fg) 8%, transparent)'; });
        btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const k = btn.dataset.value;
          _closeMenu();
          formEl.style.display = '';
          showForm(k, 'new');
        });
      });
      _closeMenu = bindMenuDismiss(menu, () => { menu.remove(); _menuEl = null; }, (ev) => !menu.contains(ev.target) && ev.target !== addBtn);
    });
  }

  await renderList();
}

/* ── Admin visibility sync ── */
function syncAdminVisibility() {
  if (!modalEl) return;
  const isAdmin = !!window._isAdmin;
  if (modalEl.dataset.settingsAdmin !== String(isAdmin)) {
    modalEl.dataset.settingsAdmin = String(isAdmin);
    renderSettingsNavigation();
    if (!isAdmin && ADMIN_ONLY_TABS.has(settingsSelectedPanel)) activatePanel('ai');
  }
  modalEl.querySelectorAll('.admin-only').forEach(el => {
    el.style.display = isAdmin ? '' : 'none';
  });
}

let _fileAccessInitialized = false;
let _fileAccessRead = null;
let _fileAccessNamesController = null;
let _fileAccessNeedsRetry = false;
let _fileAccessEpoch = 0;
let _fileAccessState = null;
const _fileAccessSaves = new Map();
const fileAccessOwner = () => document.body?.dataset?.accountId || '';
const fileAccessPanel = () => modalEl?.querySelector('[data-settings-panel="file-access"]');
const fileAccessVisible = () => !!modalEl && !modalEl.classList.contains('hidden')
  && !modalEl.classList.contains('modal-minimized') && !!fileAccessPanel() && !fileAccessPanel().classList.contains('hidden')
  && !fileAccessPanel().closest('[hidden]');
const fileAccessReadLists = ['odysseus-file-visible-to-me-list','odysseus-file-roots','odysseus-file-visibility-assignments',
  'file-policy-workspaces','file-policy-agent-access','odysseus-agent-grants'];

function cancelFileAccessRead() {
  _fileAccessNamesController?.abort();
  _fileAccessNamesController = null;
  _fileAccessRead?.controller.abort();
  _fileAccessRead = null;
}

function clearFileAccessAuthority() {
  _fileAccessState = null;
  el('permission-review-categories')?.replaceChildren();
  el('permission-review-description')?.replaceChildren();
  el('permission-review-result')?.replaceChildren();
  el('permission-review-undo')?.remove();
  el('permission-grant-filter')?.remove();
  const panel = fileAccessPanel();
  for (const id of fileAccessReadLists) el(id)?.replaceChildren();
  for (const card of panel?.querySelectorAll('.admin-card') || []) {
    card.inert = !['odysseus-file-visible-to-me','full-filesystem-access','settings-desktop-permissions'].includes(card.id);
  }
  const controls = panel?.querySelector('[data-full-filesystem-controls]');
  if (controls) { controls.inert = true; controls.hidden = true; }
  const status = el('full-filesystem-status');
  if (status) status.textContent = 'Saved settings are unavailable.';
}

function setFileAccessReadError(message) {
  const status = el('file-policy-status');
  if (!status) return;
  status.textContent = message;
  status.append(' ', filePolicyButton('Retry', () => loadFileAccessSettings({force:true}), 'file-policy-status'));
}

async function loadCanonicalPolicyState(signal) {
  const response = await fetch('/api/file-policy/state?include_inactive=true', {
    credentials:'same-origin', cache:'no-store', signal,
  });
  if (!response.ok) {
    const message = response.status === 401 ? 'Your sign-in expired. Sign in again to see file access.'
      : response.status === 403 ? 'This account cannot read file permissions.'
      : response.status >= 500 ? 'The host file permission service is unavailable.'
      : `File permissions could not be loaded (HTTP ${response.status}).`;
    throw Object.assign(new Error(message), {status:response.status});
  }
  return response.json();
}

function fullFilesystemSection() {
  const panel = fileAccessPanel();
  if (!panel) return null;
  let section = el('full-filesystem-access');
  if (section) return section;
  section = document.createElement('section');
  section.id = 'full-filesystem-access';
  section.className = 'admin-card';
  const heading = document.createElement('h2');
  heading.textContent = 'Full filesystem access';
  const controls = document.createElement('div');
  controls.dataset.fullFilesystemControls = '';
  controls.inert = true;
  controls.hidden = true;
  for (const [scope, labelText] of [['human','Files and Editor'],['agent','Agents for this account']]) {
    const label = document.createElement('label');
    label.className = 'settings-row';
    const control = document.createElement('input');
    control.type = 'checkbox';
    control.setAttribute('role','switch');
    control.dataset.fullFilesystemScope = scope;
    control.addEventListener('change', () => { void saveFullFilesystemAccess(scope, control.checked); });
    label.append(control, ` ${labelText}`);
    controls.append(label);
  }
  const status = document.createElement('div');
  status.id = 'full-filesystem-status';
  status.className = 'admin-toggle-sub';
  status.setAttribute('role','status');
  status.textContent = 'Loading saved settings…';
  section.append(heading,controls,status);
  panel.prepend(section);
  return section;
}

function renderFullFilesystemAccess(state) {
  const section = fullFilesystemSection();
  if (!section) return;
  const controls = section.querySelector('[data-full-filesystem-controls]');
  const status = el('full-filesystem-status');
  const choice = state.full_filesystem_access;
  const valid = typeof choice?.eligible === 'boolean' && typeof choice?.human === 'boolean' && typeof choice?.agent === 'boolean';
  controls.inert = !valid;
  controls.hidden = !valid;
  for (const control of controls.querySelectorAll('input')) {
    const scope = control.dataset.fullFilesystemScope;
    control.checked = valid && choice[scope];
    control.disabled = !valid || !choice.eligible || _fileAccessSaves.has(scope);
  }
  status.textContent = !valid ? 'Full filesystem settings are unavailable.'
    : choice.eligible ? 'Off uses your existing folder grants. On grants access within the host OS account’s permissions.'
    : 'The first-run owner and administrators can change these settings for their own accounts.';
}

async function saveFullFilesystemAccess(scope, enabled) {
  const previous = _fileAccessState;
  const epoch = _fileAccessEpoch, owner = fileAccessOwner();
  if (!previous?.full_filesystem_access?.eligible || previous.subject_id !== owner || _fileAccessSaves.has(scope)) return;
  const token = Symbol(scope);
  _fileAccessSaves.set(scope, token);
  renderFullFilesystemAccess(previous);
  el('full-filesystem-status').textContent = 'Saving…';
  const sameOwner = () => owner === fileAccessOwner() && epoch === _fileAccessEpoch;
  let saved = false;
  let refusal = false;
  try {
    const response = await fetch('/api/file-policy/full-filesystem-access', {
      method:'PUT', credentials:'same-origin', cache:'no-store', signal:AbortSignal.timeout(10_000),
      headers:{'Content-Type':'application/json','X-Openclank-Account':owner}, body:JSON.stringify({scope,enabled}),
    });
    refusal = response.status >= 400 && response.status < 500;
    if (response.ok) {
      const result = await response.json();
      saved = result?.version === 1 && result.full_filesystem_access?.[scope] === enabled;
      if (saved && sameOwner()) announceFilePolicyChanged({mutation:'full-filesystem-access',generation:result.generation});
    }
  } catch {}
  finally { if (_fileAccessSaves.get(scope) === token) _fileAccessSaves.delete(scope); }
  if (!sameOwner()) return;
  const current = await loadFileAccessSettings({force:true});
  if (!sameOwner() || !fileAccessVisible()) return;
  if (!saved && Number.isSafeInteger(current?.generation) && current.generation !== previous.generation) {
    announceFilePolicyChanged({mutation:'full-filesystem-readback',generation:current.generation});
  }
  const status = el('full-filesystem-status');
  if (!current) {
    status.textContent = 'Save outcome is unverified. Use Retry to read the saved settings.';
  } else if (current.full_filesystem_access?.[scope] !== enabled) {
    status.textContent = refusal ? 'The host refused this change. The saved setting is shown.'
      : 'The requested change could not be confirmed. The saved setting is shown.';
  }
}

function announceFilePolicyChanged(detail = {}) {
  document.dispatchEvent(new CustomEvent('openclank:file-policy-changed', {
    detail: { source: 'settings', ...detail },
  }));
}

function locationKindLabel(location) {
  if (location?.kind === 'exact_file') return 'Exact file';
  if (location?.kind === 'whole_root') return 'Whole disk / volume';
  return 'Folder and contents';
}

function fileCapabilitySummary(capabilities) {
  const values = new Set(Array.isArray(capabilities) ? capabilities : []);
  const labels = [];
  if (values.has('read')) labels.push('Browse / download');
  if (values.has('write')) labels.push('Modify');
  if (values.has('execute')) labels.push('Execute');
  return labels.join(' + ') || 'No file access';
}

function fileModifyCapabilities(binding, allowWrite) {
  const capabilities = new Set(binding.capabilities || []);
  if (allowWrite) capabilities.add('write');
  else capabilities.delete('write');
  return [...capabilities];
}

function filePolicyRow(titleText, metaText, { inactive = false } = {}) {
  const row = document.createElement('div');
  row.className = `admin-user-row file-policy-row${inactive ? ' file-policy-inactive' : ''}`;
  const info = document.createElement('div');
  info.className = 'file-policy-info';
  const title = document.createElement('div');
  title.className = 'file-policy-title';
  const fill = (element, value) => {
    if (!Array.isArray(value)) {
      element.textContent = value;
      return;
    }
    for (const [index, label] of value.entries()) {
      if (index) element.append(' · ');
      const span = document.createElement('span');
      span.textContent = label;
      element.append(span);
    }
  };
  fill(title, titleText);
  const meta = document.createElement('div');
  meta.className = 'admin-toggle-sub';
  fill(meta, metaText);
  info.append(title, meta);
  row.append(info);
  return row;
}

const FILE_POLICY_CONTROL_ICONS = Object.freeze({
  'Disable':'pause', 'Enable':'play', 'Disable modify':'lock', 'Allow modify':'edit',
  'Revoke':'unavailable', 'Restore Location':'restore', 'Remove Location':'remove',
  'Enable agent':'agents', 'Save name':'save', 'Cancel':'close', 'Rename':'edit',
  'Restore Workspace':'restore', 'Archive Workspace':'archive',
  'Reset workspace permissions':'restore', 'Save expiry':'save', 'Clear expiry':'remove',
  'Resolve':'check', 'Retry':'refresh',
});
function filePolicyButton(label, action, statusId, { disabled = false } = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'admin-btn-sm';
  button.textContent = label;
  if (FILE_POLICY_CONTROL_ICONS[label]) setUiIconText(button, FILE_POLICY_CONTROL_ICONS[label], label);
  button.disabled = disabled;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try { await action(); }
    catch (error) {
      const status = el(statusId) || el('file-policy-status');
      if (status) status.textContent = error.message || 'Could not update file access.';
    } finally { button.disabled = disabled; }
  });
  return button;
}

async function changeFilePolicy(path, method, payload, mutation) {
  const response = await checkedFetch(`/api/file-policy/${path}`, {
    method, credentials: 'same-origin',
    ...(payload === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  });
  let result = {};
  try { result = await response.json(); } catch (_) {}
  announceFilePolicyChanged({ mutation });
  await loadFileAccessSettings();
  return result;
}

function fileBindingStatus(binding) {
  if (!['active', 'disabled'].includes(binding.status)) return binding.status || 'disabled';
  if (binding.expires_unix_ms != null && Number(binding.expires_unix_ms) <= Date.now()) return 'expired';
  if (binding.lifetime === 'once' && Number(binding.remaining_uses) <= 0) return 'used';
  return binding.status;
}

function fileBindingDetails(binding, state, usersById, { omitLocation = false, omitAccount = false } = {}) {
  const location = (state.locations || []).find(item => String(item.id) === String(binding.location_id));
  const workspace = (state.workspaces || []).find(item => String(item.id) === String(binding.workspace_id));
  const details = [];
  const owner = binding.subject_username || usersById.get(String(binding.subject_id))?.username || binding.subject_id;
  if (!omitAccount && String(binding.subject_id) !== String(state.subject_id)) details.push(`Account: ${owner}`);
  if (!omitLocation && location) details.push(location.display_path || location.canonical_path || location.id);
  else if (!omitLocation && binding.location_id) details.push(`Location: ${binding.location_id}`);
  if (!binding.location_id && !binding.workspace_id && !binding.chat_id) details.push('Account-wide scope');
  if (binding.workspace_id) details.push(`Workspace: ${workspace?.name || binding.workspace_id}`);
  if (binding.chat_id) details.push(`Chat: ${binding.chat_id}`);
  const lifetimes = { always: 'Until revoked', workspace: 'This workspace', chat: 'This chat', once: 'One use' };
  details.push(lifetimes[binding.lifetime] || binding.lifetime || 'Unknown lifetime');
  if (binding.expires_unix_ms != null) {
    const expiry = new Date(Number(binding.expires_unix_ms));
    if (!Number.isNaN(expiry.getTime())) details.push(`Expires ${expiry.toLocaleString()}`);
  }
  if (binding.remaining_uses != null) details.push(`${binding.remaining_uses} use${Number(binding.remaining_uses) === 1 ? '' : 's'} remaining`);
  const status = fileBindingStatus(binding);
  details.push(binding.status === 'disabled' && status !== 'disabled' ? `disabled · ${status}` : status);
  if (location && (!location.enabled || location.availability !== 'available')) {
    details.push(!location.enabled ? 'Location disabled' : `Location ${location.availability || 'unavailable'}`);
  }
  if (workspace?.archived) details.push('Workspace archived');
  return details.join(' · ');
}

function fileLocationCeiling(location, state) {
  const capabilities = new Set(location.capabilities || []);
  if (state.effective_scope?.host) return capabilities;
  const effective = (state.effective_scope?.locations || []).find(item => String(item.location_id) === String(location.id));
  return new Set((effective?.app_capabilities || []).filter(capability => capabilities.has(capability)));
}

function renderCurrentAppFilesystemAccess(state) {
  const list = el('odysseus-file-visible-to-me-list');
  if (!list) return;
  if (state.effective_scope?.host) {
    list.replaceChildren(filePolicyRow('Full OS-visible filesystem', 'Your account follows the OS account’s file permissions. Editor opens at home by default.'));
    return;
  }
  const locations = new Map((state.locations || []).map(location => [String(location.id), location]));
  const effective = (state.effective_scope?.locations || []).filter(scope => (scope.app_capabilities || []).length);
  list.replaceChildren(...effective.map(scope => {
    const location = locations.get(String(scope.location_id));
    return filePolicyRow(location?.display_path || location?.canonical_path || scope.location_id,
      `${locationKindLabel(location)} · ${fileCapabilitySummary(scope.app_capabilities)}`);
  }));
  if (!effective.length) {
    list.textContent = state.is_admin ? 'No files or folders are shared with your account yet. Use Add folder below to choose one.'
      : 'No files or folders are currently shared with your account. Ask a manager to share a folder.';
  }
}

function populateVisibilitySelectors(users, locations) {
  const subject = el('odysseus-file-visibility-subject');
  const root = el('odysseus-file-visibility-root');
  if (!subject || !root) return;
  const previousSubject = subject.value;
  const previousRoot = root.value;
  subject.replaceChildren(new Option('Choose an account', ''));
  (Array.isArray(users) ? users : [])
    .filter(user => user && !user.is_admin && user.username)
    .sort((a, b) => String(a.username).localeCompare(String(b.username)))
    .forEach(user => {
      const option = new Option(String(user.username), String(user.account_id || user.username));
      option.dataset.username = String(user.username);
      subject.append(option);
    });
  if ([...subject.options].some(option => option.value === previousSubject)) subject.value = previousSubject;
  root.replaceChildren(new Option('Choose a Location', ''));
  for (const location of locations || []) {
    if (!location.enabled || location.availability !== 'available') continue;
    root.append(new Option(`${locationKindLabel(location)} · ${location.display_path || location.canonical_path || location.id}`, String(location.id)));
  }
  if ([...root.options].some(option => option.value === previousRoot)) root.value = previousRoot;
}

function renderPeopleAccess(state, users) {
  const list = el('odysseus-file-visibility-assignments');
  if (!list || !state.is_admin) return;
  populateVisibilitySelectors(users, state.locations);
  const usersById = new Map(users.filter(user => user?.account_id).map(user => [String(user.account_id), user]));
  const locations = new Map((state.locations || []).map(location => [String(location.id), location]));
  const assignments = (state.bindings || []).filter(binding => binding.binding_class === 'people');
  list.replaceChildren(...assignments.map(binding => {
    const location = locations.get(String(binding.location_id));
    const active = fileBindingStatus(binding) === 'active';
    const username = binding.subject_username || usersById.get(String(binding.subject_id))?.username || binding.subject_id;
    const row = filePolicyRow(`${username} · ${location?.display_path || location?.canonical_path || binding.location_id}`, `${fileCapabilitySummary(binding.capabilities)} · ${fileBindingDetails(binding, state, new Map(), { omitLocation: true, omitAccount: true })}`, { inactive: !active });
    const endpoint = `people/${encodeURIComponent(binding.id)}`;
    if (['active', 'disabled'].includes(binding.status)) {
      row.append(filePolicyButton(active ? 'Disable' : 'Enable', () => changeFilePolicy(endpoint, 'PATCH', { enabled: !active }, 'people-access'), 'odysseus-file-visibility-status', {
        disabled: !active && (!location?.enabled || location.availability !== 'available' || !usersById.has(String(binding.subject_id)) || ['expired', 'used'].includes(fileBindingStatus(binding))),
      }));
      const hasWrite = (binding.capabilities || []).includes('write');
      row.append(filePolicyButton(hasWrite ? 'Disable modify' : 'Allow modify', () => changeFilePolicy(endpoint, 'PATCH', { capabilities: fileModifyCapabilities(binding, !hasWrite) }, 'people-access'), 'odysseus-file-visibility-status', {
        disabled: !active || !(location?.capabilities || []).includes('write') || !fileModifyCapabilities(binding, !hasWrite).length,
      }));
      row.append(filePolicyButton('Revoke', () => changeFilePolicy(endpoint, 'DELETE', undefined, 'people-access'), 'odysseus-file-visibility-status'));
    }
    return row;
  }));
  if (!assignments.length) list.textContent = 'No Locations have been shared with other accounts.';
}

function renderFileLocations(state) {
  const list = el('odysseus-file-roots');
  if (!list) return;
  const locations = state.locations || [];
  list.replaceChildren(...locations.map(location => {
    const row = filePolicyRow(location.display_path || location.canonical_path || location.id,
      `${locationKindLabel(location)} · ${fileCapabilitySummary(location.capabilities)} · ${location.enabled ? 'enabled' : 'disabled'} · ${location.availability || 'unknown'}`,
      { inactive: !location.enabled || location.availability !== 'available' });
    if (state.is_admin && !location.enabled) {
      row.append(filePolicyButton('Restore Location', async () => {
        if (!await uiModule.styledConfirm(
          `Restore “${location.display_path || location.canonical_path || location.id}”? This restores the Location’s registration. Previous People access, agent access, and operation approvals stay revoked.`,
          { title: 'Restore Location?', confirmText: 'Restore Location', cancelText: 'Cancel' },
        )) return;
        await changeFilePolicy('locations', 'POST', {
          path: location.canonical_path || location.display_path,
          kind: location.kind,
          capabilities: location.capabilities,
          agent_access: false,
        }, 'location-restore');
        const status = el('odysseus-file-root-status');
        if (status) status.textContent = 'Location restored. Choose any People or agent access explicitly.';
      }, 'odysseus-file-root-status', { disabled: !(location.canonical_path || location.display_path) || !(location.capabilities || []).length }));
    } else if (state.is_admin) {
      row.append(filePolicyButton('Remove Location', async () => {
        if (!await uiModule.styledConfirm(
          `Remove “${location.display_path || location.canonical_path || location.id}”? This revokes its People access, agent access, and operation approvals, and archives its Workspaces. Files on disk are not deleted.`,
          { title: 'Remove Location?', confirmText: 'Remove Location', cancelText: 'Keep Location', danger: true },
        )) return;
        const result = await changeFilePolicy(`locations/${encodeURIComponent(location.id)}`, 'DELETE', undefined, 'location-remove');
        const status = el('odysseus-file-root-status');
        if (status) status.textContent = `Removed Location; revoked ${Number(result.bindings_revoked || 0)} access records and archived ${Number(result.workspaces_archived || 0)} Workspaces.`;
      }, 'odysseus-file-root-status'));
    }
    return row;
  }));
  if (!locations.length) list.textContent = 'No registered Locations are available to this account.';
  const select = el('odysseus-permissions-reset-location');
  if (select) {
    const previous = select.value;
    select.replaceChildren(new Option('Choose a Location', ''));
    for (const location of locations) select.append(new Option(location.display_path || location.canonical_path || location.id, String(location.id)));
    if ([...select.options].some(option => option.value === previous)) select.value = previous;
  }
}

function renderAgentAccess(state, usersById) {
  const list = el('file-policy-agent-access');
  if (!list) return;
  const bindings = (state.bindings || []).filter(binding => binding.binding_class === 'agent');
  list.replaceChildren(...bindings.map(binding => {
    const status = fileBindingStatus(binding);
    const active = status === 'active';
    const location = (state.locations || []).find(item => String(item.id) === String(binding.location_id));
    const ceiling = location ? fileLocationCeiling(location, state) : new Set();
    const effective = (state.effective_scope?.locations || []).find(scope => String(scope.location_id) === String(binding.location_id));
    const available = String(binding.subject_id) === String(state.subject_id)
      ? ` · Available to your agents: ${fileCapabilitySummary(effective?.agent_capabilities || [])}` : '';
    const row = filePolicyRow(`Agent · ${fileCapabilitySummary(binding.capabilities)}`, `${fileBindingDetails(binding, state, usersById)}${available}`, { inactive: !active });
    if (String(binding.subject_id) === String(state.subject_id) && ['active', 'disabled'].includes(binding.status)) {
      const endpoint = `agent-access/${encodeURIComponent(binding.id)}`;
      row.append(filePolicyButton(active ? 'Disable' : 'Enable', () => changeFilePolicy(endpoint, 'PATCH', { enabled: !active }, 'agent-access'), 'file-policy-agent-status', {
        disabled: !active && (!location?.enabled || location.availability !== 'available' || !ceiling.has('read') || status === 'expired' || status === 'used'),
      }));
      const hasWrite = (binding.capabilities || []).includes('write');
      row.append(filePolicyButton(hasWrite ? 'Disable modify' : 'Allow modify', () => changeFilePolicy(endpoint, 'PATCH', { capabilities: fileModifyCapabilities(binding, !hasWrite) }, 'agent-access'), 'file-policy-agent-status', { disabled: !active || !ceiling.has('write') || !fileModifyCapabilities(binding, !hasWrite).length }));
      row.append(filePolicyButton('Revoke', () => changeFilePolicy(endpoint, 'DELETE', undefined, 'agent-access'), 'file-policy-agent-status'));
    }
    return row;
  }));
  for (const location of state.locations || []) {
    if (!location.enabled || location.availability !== 'available' || !fileLocationCeiling(location, state).has('read')) continue;
    if (bindings.some(binding => String(binding.subject_id) === String(state.subject_id) && String(binding.location_id) === String(location.id) && binding.lifetime === 'always' && ['active', 'disabled'].includes(binding.status))) continue;
    const row = filePolicyRow(`Agent access off · ${location.display_path || location.canonical_path || location.id}`, 'Enable browsing for your agents within this Location.');
    row.append(filePolicyButton('Enable agent', () => changeFilePolicy('agent-access', 'POST', { location_id: location.id, capabilities: ['read'] }, 'agent-access'), 'file-policy-agent-status'));
    list.append(row);
  }
  if (!list.childNodes.length) list.textContent = 'No agent file access is configured.';
}

async function changeFileWorkspace(workspace, changes, mutation) {
  try {
    return await changeFilePolicy(`workspaces/${encodeURIComponent(workspace.id)}`, 'PATCH', {
      ...changes, expected_revision: workspace.revision,
    }, mutation);
  } catch (error) {
    // Refresh a stale revision before offering another deliberate edit.
    await loadFileAccessSettings();
    throw error;
  }
}

function workspaceRenameControls(workspace) {
  const fields = document.createElement('div');
  fields.className = 'file-policy-review-fields';
  fields.style.display = 'none';
  const input = document.createElement('input');
  input.className = 'settings-input';
  input.setAttribute('aria-label', 'Workspace name');
  input.maxLength = 200;
  input.value = workspace.name || '';
  const save = filePolicyButton('Save name', async () => {
    const name = input.value.trim();
    if (!name) throw new Error('Enter a Workspace name.');
    if (name === workspace.name) { fields.style.display = 'none'; return; }
    await changeFileWorkspace(workspace, { name }, 'workspace-rename');
  }, 'file-policy-agent-status');
  const cancel = filePolicyButton('Cancel', () => { fields.style.display = 'none'; }, 'file-policy-agent-status');
  fields.append(input, save, cancel);
  const button = filePolicyButton('Rename', () => {
    fields.style.display = 'flex';
    input.focus();
    input.select();
  }, 'file-policy-agent-status');
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); save.click(); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); fields.style.display = 'none'; }
  });
  return { button, fields };
}

function renderFileWorkspaces(state, usersById) {
  const list = el('file-policy-workspaces');
  if (!list) return;
  list.replaceChildren(...(state.workspaces || []).map(workspace => {
    const location = (state.locations || []).find(item => String(item.id) === String(workspace.location_id));
    const related = (state.bindings || []).filter(binding => String(binding.workspace_id) === String(workspace.id));
    const configured = related.filter(binding => ['active', 'disabled'].includes(binding.status)).length;
    const path = [location?.display_path || location?.canonical_path || workspace.location_id, workspace.relative_folder].filter(Boolean).join(' / ');
    const ownWorkspace = String(workspace.owner_subject_id) === String(state.subject_id);
    const owner = !ownWorkspace
      ? ` · Account: ${usersById.get(String(workspace.owner_subject_id))?.username || workspace.owner_subject_id}` : '';
    const locationAvailable = !!location?.enabled && location.availability === 'available';
    const row = filePolicyRow(workspace.name || workspace.id,
      `${path} · ${workspace.archived ? 'archived' : 'active workspace'}${owner}${locationAvailable ? '' : ' · Location unavailable'} · ${configured} scoped permission${configured === 1 ? '' : 's'}`,
      { inactive: workspace.archived || !locationAvailable });
    let rename = null;
    if (ownWorkspace || state.is_admin) {
      rename = workspaceRenameControls(workspace);
      row.append(rename.button);
      const archive = filePolicyButton(workspace.archived ? 'Restore Workspace' : 'Archive Workspace', async () => {
        if (!workspace.archived && !await uiModule.styledConfirm(
          `Archive “${workspace.name || workspace.id}”? This revokes active permissions scoped to this Workspace. Files remain on disk. Restoring the Workspace keeps those permissions revoked.`,
          { title: 'Archive Workspace?', confirmText: 'Archive Workspace', cancelText: 'Keep Workspace', danger: true },
        )) return;
        await changeFileWorkspace(workspace, { archived: !workspace.archived }, workspace.archived ? 'workspace-restore' : 'workspace-archive');
        const status = el('file-policy-agent-status');
        if (status) status.textContent = workspace.archived
          ? 'Workspace restored. Its revoked permissions remain revoked.'
          : 'Workspace archived and its active scoped permissions revoked. Files remain on disk.';
      }, 'file-policy-agent-status', { disabled: workspace.archived && !locationAvailable });
      if (workspace.archived && !locationAvailable) archive.title = 'Restore the Location before restoring this Workspace.';
      row.append(archive);
    }
    if (ownWorkspace && related.some(binding => ['agent', 'operation'].includes(binding.binding_class) && ['active', 'disabled'].includes(binding.status))) {
      row.append(filePolicyButton('Reset workspace permissions', () => resetFileAgentPermissions('workspace', { workspace_id: workspace.id }, workspace.name || 'This workspace'), 'file-policy-agent-status'));
    }
    if (rename) row.append(rename.fields);
    return row;
  }));
  if (!list.childNodes.length) list.textContent = 'No registered Workspaces.';
}

function operationExpiryControls(binding, endpoint) {
  const details = document.createElement('details');
  details.className = 'file-policy-expiry';
  const summary = document.createElement('summary');
  summary.textContent = 'Edit expiry';
  const fields = document.createElement('div');
  fields.className = 'file-policy-review-fields';
  const input = document.createElement('input');
  input.type = 'datetime-local';
  input.className = 'settings-input';
  input.setAttribute('aria-label', 'Approval expiry in your local time');
  if (binding.expires_unix_ms != null) {
    const expiry = new Date(Number(binding.expires_unix_ms));
    if (!Number.isNaN(expiry.getTime())) {
      input.value = new Date(expiry.getTime() - expiry.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
  }
  const localTime = document.createElement('span');
  localTime.className = 'admin-toggle-sub';
  localTime.textContent = 'Your local time';
  fields.append(input, localTime);
  fields.append(filePolicyButton('Save expiry', async () => {
    const timestamp = new Date(input.value).getTime();
    if (!input.value || !Number.isFinite(timestamp) || timestamp <= Date.now()) throw new Error('Choose an expiry in the future.');
    await changeFilePolicy(endpoint, 'PATCH', { expires_unix_ms: timestamp }, 'operation-expiry');
  }, 'odysseus-permissions-reset-status'));
  if (binding.expires_unix_ms != null) {
    fields.append(filePolicyButton('Clear expiry', () => changeFilePolicy(endpoint, 'PATCH', { expires_unix_ms: null }, 'operation-expiry'), 'odysseus-permissions-reset-status'));
  }
  details.append(summary, fields);
  return details;
}

function renderOperationApprovals(state, usersById) {
  const list = el('odysseus-agent-grants');
  if (!list) return;
  const bindings = state.operation_approvals || [];
  const previous = el('permission-grant-filter');
  const filter = document.createElement('select');
  filter.id = 'permission-grant-filter';
  filter.className = 'settings-select';
  filter.setAttribute('aria-label', settingsText('Operation approvals'));
  const groups = { all: 'All', active: 'Active', chat: 'Chat', workspace: 'Workspace', always: 'Account', device: 'Desktop permissions' };
  const inGroup = (binding, group) => {
    if (group === 'all') return true;
    if (group === 'active') return fileBindingStatus(binding) === 'active';
    if (group === 'device') return ['desktop_input', 'desktop_observe'].includes(binding.approval?.permission_type);
    return binding.lifetime === group;
  };
  for (const [id, label] of Object.entries(groups)) {
    const count = bindings.filter(item => inGroup(item, id)).length;
    if (count) filter.add(new Option(`${settingsText(label)} (${count})`, id));
  }
  if (previous && [...filter.options].some(option => option.value === previous.value)) filter.value = previous.value;
  previous?.remove();
  if (filter.options.length > 1) list.before(filter);
  const rows = bindings.map(binding => {
    const approval = binding.approval || {};
    const operation = approval.permission_type || binding.operation || 'Operation approval';
    const target = [approval.pattern, approval.resource].filter(Boolean).join(' · ');
    const status = fileBindingStatus(binding);
    const active = status === 'active';
    const row = filePolicyRow(`${operation}${target ? ` · ${target}` : ''}`,
      fileBindingDetails(binding, state, usersById), { inactive: !active });
    const canManage = state.is_admin || String(binding.subject_id) === String(state.subject_id);
    if (canManage && ['active', 'disabled'].includes(binding.status)) {
      const endpoint = `operation-approvals/${encodeURIComponent(binding.id)}`;
      const location = (state.locations || []).find(item => String(item.id) === String(binding.location_id));
      const workspace = (state.workspaces || []).find(item => String(item.id) === String(binding.workspace_id));
      const cannotEnable = status === 'expired' || status === 'used'
        || (!!binding.location_id && (!location?.enabled || location.availability !== 'available'))
        || (!!binding.workspace_id && (!workspace || workspace.archived));
      row.append(filePolicyButton(active ? 'Disable' : 'Enable', () => changeFilePolicy(endpoint, 'PATCH', { enabled: !active }, 'operation-approval'), 'odysseus-permissions-reset-status', { disabled: !active && cannotEnable }));
      row.append(filePolicyButton('Revoke', () => changeFilePolicy(endpoint, 'DELETE', undefined, 'operation-revoke'), 'odysseus-permissions-reset-status'));
      row.append(operationExpiryControls(binding, endpoint));
    }
    return row;
  });
  filter.onchange = () => list.replaceChildren(...rows.filter((_, i) => inGroup(bindings[i], filter.value)));
  filter.onchange();
  if (!bindings.length) list.textContent = 'No saved operation approvals.';
}

async function resetFileAgentPermissions(scope, payload, label) {
  const request = async preview => {
    const response = await checkedFetch(`/api/file-policy/resets${preview ? '/preview' : ''}`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope, ...payload }),
    });
    return response.json();
  };
  const preview = await request(true);
  const count = Number(preview.total_matched ?? preview.matched ?? 0);
  if (!await uiModule.styledConfirm(
    `${label} will revoke ${count} agent permission${count === 1 ? '' : 's'}. Shared Locations and human access remain unchanged.`,
    { title: `Reset ${label.toLowerCase()}?`, confirmText: 'Reset permissions', cancelText: 'Keep permissions', danger: true },
  )) return;
  const result = await request(false);
  announceFilePolicyChanged({ mutation: 'permission-reset', scope });
  await loadFileAccessSettings();
  const status = el('odysseus-permissions-reset-status');
  const revoked = Number(result.total_revoked ?? result.matched ?? 0);
  if (status) status.textContent = `Reset ${revoked} agent permission${revoked === 1 ? '' : 's'}${result.pending_rejected ? ` and rejected ${result.pending_rejected} pending requests` : ''}.`;
}

function initFileAccessControls() {
  if (_fileAccessInitialized) return;
  _fileAccessInitialized = true;
  fullFilesystemSection();
  const addFolder = el('odysseus-file-root-add');
  if (addFolder) {
    setUiIconText(addFolder,'folder-plus','Add folder…');
    addFolder.addEventListener('click', () => { void openFileLocationWizard(); });
  }
  const retryVisibleFileAccess = () => {
    if (_fileAccessNeedsRetry && fileAccessVisible() && !document.hidden) void loadFileAccessSettings();
  };
  window.addEventListener('focus', retryVisibleFileAccess);
  window.addEventListener('online', retryVisibleFileAccess);
  document.addEventListener('visibilitychange', retryVisibleFileAccess);
  document.addEventListener('openclank:auth-context-changed', () => {
    _fileAccessEpoch++;
    _fileAccessSaves.clear();
    const command = el('permission-review-command');
    if (command) { command.value = ''; command.oninput?.(); }
    cancelFileAccessRead();
    clearFileAccessAuthority();
    if (fileAccessVisible()) void loadFileAccessSettings();
  });
  document.addEventListener('openclank:file-policy-changed', event => {
    if (event.detail?.source === 'settings') return;
    cancelFileAccessRead();
    clearFileAccessAuthority();
    if (fileAccessVisible()) void loadFileAccessSettings();
  });
  el('odysseus-file-visibility-add')?.addEventListener('click', async () => {
    const button = el('odysseus-file-visibility-add');
    const status = el('odysseus-file-visibility-status');
    const account = el('odysseus-file-visibility-subject')?.selectedOptions?.[0];
    const locationId = el('odysseus-file-visibility-root')?.value || '';
    const capabilities = ['read', 'write'].filter(name => el(`odysseus-file-visibility-${name}`)?.checked);
    if (!account?.dataset.username || !locationId || !capabilities.length) {
      if (status) status.textContent = 'Choose an account, a Location, and at least one access capability.';
      return;
    }
    button.disabled = true;
    try { await changeFilePolicy('people', 'POST', { subject_username: account.dataset.username, location_id: locationId, capabilities }, 'people-access'); }
    catch (error) { if (status) status.textContent = error.message; }
    finally { button.disabled = false; }
  });
  const bindReset = (id, scope, context, label) => {
    el(id)?.addEventListener('click', async () => {
      const button = el(id);
      const status = el('odysseus-permissions-reset-status');
      button.disabled = true;
      try {
        const payload = context();
        if (!payload) throw new Error(`There is no ${label.toLowerCase()} to reset.`);
        await resetFileAgentPermissions(scope, payload, label);
      } catch (error) { if (status) status.textContent = error.message; }
      finally { button.disabled = false; }
    });
  };
  bindReset('odysseus-permissions-reset-chat', 'chat', () => {
    const chatId = window.sessionModule?.getCurrentSessionId?.();
    return chatId ? { chat_id: chatId } : null;
  }, 'This chat');
  bindReset('odysseus-permissions-reset-workspace', 'workspace', () => {
    const workspaceId = getWorkspaceId();
    return workspaceId ? { workspace_id: workspaceId } : null;
  }, 'This workspace');
  bindReset('odysseus-permissions-reset-location-button', 'location', () => {
    const locationId = el('odysseus-permissions-reset-location')?.value;
    return locationId ? { location_id: locationId } : null;
  }, 'This Location');
  bindReset('odysseus-permissions-reset-all', 'all_agent', () => ({}), 'All agent permissions');
}

// Keep only the local policy reason, never command text, targets or chat contents.
let lastPermissionReason = null;
document.addEventListener('openclank:auth-context-changed', () => { lastPermissionReason = null; });
document.addEventListener('openclank:permission-review-reason', ({detail}) => {
  if (!detail?.accountId || detail.accountId !== fileAccessOwner()) return;
  const reasons = {
    'legacy-review': 'Existing permission behavior applies.',
    'routine-review': 'Your Routine profile requires approval for this operation.',
    'strict-review': 'Your Strict profile requires approval.',
    'override-ask': 'Your review settings require approval.',
    'override-scoped': 'No matching approval was found.',
  };
  const reason = Object.hasOwn(reasons, detail.code) ? reasons[detail.code] : 'This operation requires review.';
  const categories = Array.isArray(detail.categories) ? detail.categories : [];
  lastPermissionReason = { owner: detail.accountId, reason, categories };
  renderLastPermissionReason();
});

function renderLastPermissionReason() {
  const row = el('permission-last-reason');
  if (!row || lastPermissionReason?.owner !== fileAccessOwner()) return;
  const labels = lastPermissionReason.categories
    .filter(key => Object.hasOwn(row.reviewCategories, key))
    .map(key => settingsText(row.reviewCategories[key]));
  row.textContent = [settingsText('Why was I asked?'), ...new Set(labels), settingsText(lastPermissionReason.reason)].join(' · ');
}

function renderPermissionReview(settings, owner, epoch, undoReview) {
  const profile = el('permission-review-profile'), recipe = el('permission-review-recipe');
  const fields = el('permission-review-categories'), status = el('permission-review-status');
  const description = el('permission-review-description'), save = el('permission-review-save');
  const routine = el('permission-review-routine');
  if (!profile || settings.account_id !== owner) return;
  const current = () => fileAccessVisible() && owner === fileAccessOwner() && epoch === _fileAccessEpoch;
  const draft = structuredClone(settings.value);
  const command = el('permission-review-command');
  const test = el('permission-review-test');
  const result = el('permission-review-result');
  let previewRequest = null;
  const clearPreview = () => {
    previewRequest?.abort();
    previewRequest = null;
    result.replaceChildren();
    test.disabled = !command.value.trim();
  };
  const selectedReview = () => ({ ...draft, overrides: draft.profile === 'legacy' ? {} : draft.overrides });
  command.disabled = false;
  command.oninput = clearPreview;
  test.onclick = async () => {
    if (!current() || !command.value.trim()) return;
    const controller = new AbortController();
    previewRequest = controller;
    test.disabled = true;
    result.textContent = 'Comparing review decisions…';
    try {
      const response = await checkedFetch('/api/prefs/permission-review/preview', {
        method: 'POST', credentials: 'same-origin',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: command.value, value: selectedReview(), expected_account_id: owner }),
      });
      const preview = await response.json();
      if (!current() || previewRequest !== controller || preview.account_id !== owner) return;
      const outcomes = { allow: 'Allow under review policy', ask: 'Ask every time',
        scoped: 'Use a matching approval or ask', deny: 'Block' };
      const row = (label, decision) => {
        const name = decision.profile === 'legacy' ? 'Existing permission mode' :
          decision.profile === 'routine' ? 'Routine' : 'Strict';
        const item = filePolicyRow([label, name, outcomes[decision.action]],
          [decision.reason, ...decision.matched_categories]);
        item.dataset.reviewRule = decision.rule;
        return item;
      };
      const effects = approvalReview({ detail: { effects: preview.effects } }, { showMatches: true }).effects;
      result.replaceChildren(row('Saved', preview.saved), row('Preview', preview.draft),
        filePolicyRow('Shell rules', preview.categories),
        ...effects.map(effect => filePolicyRow([effect.segment, effect.actionLabel], '')));
    } catch (error) {
      if (current() && previewRequest === controller) {
        result.textContent = error.message || 'Could not preview the command.';
      }
    } finally {
      if (current() && previewRequest === controller) {
        test.disabled = false;
        previewRequest = null;
      }
    }
  };
  clearPreview();
  const choices = { allow: 'Allow when authorized', scoped: 'Ask until remembered', ask: 'Ask every time', deny: 'Block' };
  const modeName = settings.legacy_mode === 'yolo' ? 'YOLO' : settingsText(settings.legacy_mode === 'auto' ? 'Auto' : 'Manual');
  const savedName = settings.value.profile === 'legacy' ? modeName :
    settingsText(settings.value.profile === 'routine' ? 'Routine' : 'Strict');
  const role = {owner: 'Owner', admin: 'Administrator', member: 'Member'}[settings.role];
  const origin = {saved: 'Saved choice', mode: 'Saved choice', inherited: 'Inherited default', legacy: 'Legacy settings preserved'}[settings.origin];
  const render = () => {
    profile.value = draft.profile;
    recipe.disabled = false;
    const profileDescription = {
      legacy: 'Routine permits authorized inspection and ordinary edits and asks about higher-impact operations.',
      routine: 'Allow authorized inspection and ordinary edits. Ask about higher-impact operations.',
      strict: 'Ask every time unless you set an exception.',
    }[draft.profile];
    const summary = document.createElement('strong');
    summary.textContent = [settingsText(role), settingsText('Agent access') + ' ' + settingsText(settings.agent_enabled ? 'On' : 'Off'),
      settingsText('Saved profile') + ' ' + savedName, settingsText(origin)].join(' · ');
    const why = document.createElement('span');
    why.id = 'permission-last-reason';
    why.reviewCategories = settings.categories || {};
    why.style.display = 'block';
    description.replaceChildren(summary, document.createElement('br'),
      draft.profile === 'legacy' && settings.value.profile !== 'legacy' ? modeName + ' · ' : '', settingsText(profileDescription),
      document.createElement('br'), settingsText('Admin authorization reuse is unavailable. Authentication stays with your operating system.'), why);
    renderLastPermissionReason();
    fields.replaceChildren();
    routine.hidden = settings.value.profile !== 'legacy' || draft.profile !== 'legacy';
    if (draft.profile === 'legacy') return;
    for (const [category, name] of Object.entries(settings.categories)) {
      const row = document.createElement('div');
      row.className = 'settings-row';
      const label = document.createElement('label');
      const select = document.createElement('select');
      select.id = `permission-review-${category}`;
      select.className = 'settings-select';
      label.htmlFor = select.id;
      label.textContent = settingsText(name);
      select.add(new Option(settingsText('Use profile'), ''));
      for (const [value, text] of Object.entries(choices)) {
        if (value === 'allow' && !settings.allow_categories.includes(category)) continue;
        if (value === 'scoped' && !settings.scoped_categories.includes(category)) continue;
        select.add(new Option(settingsText(text), value));
      }
      select.value = draft.overrides[category] || '';
      select.onchange = () => {
        if (select.value) draft.overrides[category] = select.value;
        else delete draft.overrides[category];
        clearPreview();
        status.textContent = 'Unsaved review settings.';
      };
      row.append(label, select);
      fields.append(row);
    }
  };
  const commit = async (value, undoing = false) => {
    if (save.disabled || !current()) return;
    clearPreview();
    const card = el('settings-permission-review');
    card.inert = true;
    status.textContent = 'Saving review settings…';
    try {
      const response = await checkedFetch('/api/prefs/permission_review', {
        method: 'PUT', credentials: 'same-origin', signal: AbortSignal.timeout(12000),
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({value, expected_account_id: owner,
          expected_review: {value: settings.value, origin: settings.origin, legacy_mode: settings.legacy_mode}}),
      });
      const result = await response.json();
      if (!current() || result.account_id !== owner) return;
      renderPermissionReview({...settings, ...result}, owner, epoch,
        undoing ? undefined : settings.origin === 'saved' ? settings.value : null);
      status.textContent = 'Review settings saved.';
      document.dispatchEvent(new Event('openclank:permission-review-changed'));
    } catch (error) {
      if (current()) status.textContent = error.message || 'Could not save review settings.';
    } finally {
      if (owner === fileAccessOwner() && epoch === _fileAccessEpoch) card.inert = false;
    }
  };
  profile.disabled = save.disabled = false;
  profile.onchange = () => {
    draft.profile = profile.value;
    clearPreview();
    render();
    status.textContent = 'Unsaved review settings.';
  };
  recipe.replaceChildren(new Option('Choose a recipe…', ''),
    ...Object.keys(settings.recipes).map(name => new Option(name, name)));
  recipe.onchange = () => {
    const selected = settings.recipes[recipe.value];
    if (!selected) return;
    const conflicts = [];
    draft.profile = selected.profile;
    for (const [category, action] of Object.entries(selected.overrides)) {
      if (draft.overrides[category] && draft.overrides[category] !== action) conflicts.push(settings.categories[category]);
      else draft.overrides[category] = action;
    }
    recipe.value = '';
    clearPreview();
    render();
    status.textContent = conflicts.length ? `Kept your choices for ${conflicts.join(', ')}. Review and save.` : 'Recipe preview. Review and save.';
  };
  save.onclick = () => void commit(selectedReview());
  routine.onclick = () => void commit({...draft, profile: 'routine'});
  el('permission-review-undo')?.remove();
  if (undoReview !== undefined) {
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.id = 'permission-review-undo';
    undo.textContent = settingsText('Undo');
    undo.onclick = () => void commit(undoReview, true);
    routine.after(undo);
  }
  render();
}

function loadFileAccessSettings({force = false} = {}) {
  initFileAccessControls();
  if (!fileAccessVisible()) return Promise.resolve(null);
  const owner = fileAccessOwner(), epoch = _fileAccessEpoch;
  if (!force && _fileAccessRead?.owner === owner) return _fileAccessRead.promise;
  cancelFileAccessRead();
  const controller = new AbortController();
  const attempt = {controller,owner,promise:null};
  _fileAccessRead = attempt;
  const status = el('file-policy-status');
  const current = () => _fileAccessRead === attempt && !controller.signal.aborted && fileAccessVisible()
    && owner === fileAccessOwner() && epoch === _fileAccessEpoch;
  if (status) status.textContent = 'Loading file access…';
  attempt.promise = (async () => {
    const timeout = setTimeout(() => controller.abort('timeout'), 12_000);
    try {
      const state = await loadCanonicalPolicyState(controller.signal);
      if (!current()) return null;
      if (!owner || state.subject_id !== owner) throw new Error('The current account could not be verified.');
      _fileAccessState = state;
      _fileAccessNeedsRetry = false;
      const panel = fileAccessPanel();
      for (const card of panel.querySelectorAll('.admin-card')) card.inert = false;
      const review = el('settings-permission-review');
      if (review) {
        review.inert = true;
        const reviewStatus = el('permission-review-status');
        reviewStatus.textContent = 'Loading review settings…';
        const reviewCurrent = () => _fileAccessState === state && fileAccessVisible()
          && owner === fileAccessOwner() && epoch === _fileAccessEpoch;
        void checkedFetch('/api/prefs/permission_review', {
          credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(12000),
        }).then(response => response.json()).then(settings => {
          if (!reviewCurrent()) return;
          if (settings.account_id !== owner) throw new Error('Account changed');
          renderPermissionReview(settings, owner, epoch);
          reviewStatus.textContent = '';
          review.inert = false;
        }).catch(() => {
          if (reviewCurrent()) reviewStatus.textContent = 'Could not read review settings.';
        });
      }
      panel.querySelectorAll('.admin-only').forEach(control => { control.style.display = state.is_admin ? '' : 'none'; });
      renderFullFilesystemAccess(state);
      renderCurrentAppFilesystemAccess(state);
      renderFileLocations(state);
      renderPeopleAccess(state, []);
      renderFileWorkspaces(state, new Map());
      renderAgentAccess(state, new Map());
      renderOperationApprovals(state, new Map());
      if (status) status.textContent = '';
      if (state.is_admin) {
        const names = new AbortController();
        _fileAccessNamesController = names;
        void checkedFetch('/api/auth/users',{credentials:'same-origin',cache:'no-store',
          signal:AbortSignal.any([names.signal,AbortSignal.timeout(5000)])}).then(response=>response.json()).then(result=>{
            if (_fileAccessState !== state || names.signal.aborted || !fileAccessVisible() || owner !== fileAccessOwner()) return;
            const users = Array.isArray(result.users) ? result.users : [];
            const usersById = new Map(users.filter(user=>user?.account_id).map(user=>[String(user.account_id),user]));
            renderPeopleAccess(state, users);
            renderFileWorkspaces(state, usersById);
            renderAgentAccess(state, usersById);
            renderOperationApprovals(state, usersById);
          }).catch(()=>{
            if (_fileAccessState === state && !names.signal.aborted && fileAccessVisible() && owner === fileAccessOwner() && status)
              status.textContent = 'Account names are unavailable. Account IDs are shown.';
          }).finally(()=>{ if (_fileAccessNamesController === names) _fileAccessNamesController = null; });
      }
      return state;
    } catch (error) {
      if (_fileAccessRead !== attempt || !fileAccessVisible() || owner !== fileAccessOwner() || epoch !== _fileAccessEpoch) return null;
      _fileAccessNeedsRetry = true;
      clearFileAccessAuthority();
      setFileAccessReadError(error.status ? error.message : 'Could not connect to the host to read file access.');
      return null;
    } finally {
      clearTimeout(timeout);
      if (_fileAccessRead === attempt) _fileAccessRead = null;
    }
  })();
  return attempt.promise;
}

/* ═══════════════════════════════════════════
   PUBLIC API
   ═══════════════════════════════════════════ */
export function open(tab, options = {}) {
  const requested = String(tab || '').trim().toLowerCase();
  const destination = PANEL_ALIASES[requested]?.field;
  if (destination && !options.field) options = {...options, field:destination};
  const legacyTarget = {desktop:'settings-desktop-permissions','desktop permissions':'settings-desktop-permissions','added-models':'settings-connected-models','added models':'settings-connected-models','model management':'settings-connected-models',search:'settings-web-search','web search':'settings-web-search',email:'set-email-open-library-settings',mail:'set-email-open-library-settings',logging:'settings-logging-section',logs:'settings-logging-section','advanced logging':'settings-logging-section','deep research':'settings-deep-research'}[requested];
  if (tab) {
    const normalized = normalizeSettingsPanel(tab);
    if (!normalized) { uiModule.showToast('Unknown settings panel: ' + tab); tab = 'ai'; }
    else tab = normalized;
  }
  if (!initialized) initAll();
  cancelPendingSettingsClose();
  modalEl?.querySelector('.modal-content, .settings-modal-content')?.classList.remove('modal-closing');
  syncAppearanceCheckboxes();
  syncCopalNotesSettings();
  if (tab === 'appearance' || !tab) initCopalAppearanceControls();
  const wasClosed = modalEl.classList.contains('hidden');
  if (wasClosed) resetWindowPlacement();
  modalEl.classList.remove('hidden');
  settingsWidth = modalEl.querySelector('.settings-modal-content').clientWidth;
  syncAdminVisibility();
  settingsDrawer?.close({restoreFocus:false});
  dismissSettingsFinder();
  if (wasClosed) {
    const heading = modalEl.querySelector('.modal-header h4');
    heading.tabIndex = -1;
    heading.focus({preventScroll:true});
  }
  if (tab) {
    if (ADMIN_ONLY_TABS.has(tab) && !window._isAdmin) tab = 'ai';
  }
  // Auto-init admin data if showing an admin tab
  let activeTab = tab || settingsSelectedPanel;
  if (ADMIN_ONLY_TABS.has(activeTab) && !window._isAdmin) {
    activeTab = 'ai';
  }
  // One activation path shared with nav clicks / finder / deep-link.
  let preferCategories = true;
  try { preferCategories = localStorage.getItem(SETTINGS_VIEW_PREF) !== 'list'; } catch {}
  if (wasClosed && !tab && settingsWidth >= 820 && preferCategories) {
    settingsShowCategories = true;
    syncSettingsLayout();
    return;
  }
  activatePanel(activeTab);
  const panel = modalEl.querySelector(`[data-settings-panel="${activeTab}"]`);
  if (options.focusPanel || options.field) {
    const panels = modalEl.querySelector('.settings-panels');
    panels.scrollTop = 0;
    panel.tabIndex = -1;
    panel.focus({preventScroll:true});
  }
  if (legacyTarget && el(legacyTarget)?.getClientRects().length) el(legacyTarget).scrollIntoView({block:'start'});
  if (options.field) {
    Promise.resolve(window.__agentSettingsReady).then(() => {
      if (modalEl.classList.contains('hidden') || settingsShowCategories || settingsSelectedPanel !== activeTab) return;
      if (options.field.startsWith('reference:')) {
        if (!focusNativeSettingsReference(options.field.slice(10))) uiModule.showToast('Unknown native settings reference');
        return;
      }
      if (options.field === 'workspace-hex-review') {
        const workspaceId = getWorkspaceId();
        if (workspaceId) window.dispatchEvent(new CustomEvent('hex-open', { detail: { workspaceId } }));
        else uiModule.showToast('Select an authorized workspace first.');
        return;
      }
      const field = el(options.field) || [...modalEl.querySelectorAll('input,select,textarea')]
        .find(node => node.dataset.nativeSetting === options.field || node.dataset.uiKey === options.field);
      if (field && panel.contains(field) && !field.closest('[hidden], .hidden') &&
          (window._isAdmin || !field.closest('.admin-only, [data-settings-scope="global-admin"]'))) {
        if (!field.matches('input, select, button, textarea, [tabindex]')) field.tabIndex = -1;
        focusSettingsControl(field);
      } else uiModule.showToast('This setting is not available: ' + options.field);
    });
  }
  if (ADMIN_MODULE_TABS.has(activeTab) && window._isAdmin && window.adminModule && !window.adminModule._initialized) {
    window.adminModule._initData();
  }
}

export function setCopalModule(copalModule) {
  _copalModule = copalModule;
  syncCopalNotesSettings();
  _copalAppearanceRefresh?.();
}

// Files supplies an explicit, owned Workspace ID. Open the surface before
// delivering context so this also works before the library's first mount.
window.addEventListener('hex-open', (event) => {
  const workspaceId = String(event.detail?.workspaceId || '').trim();
  if (!workspaceId) return;
  open('hexes');
  modalEl?.querySelector('[data-general-hex-library]')?.dispatchEvent(
    new CustomEvent('hex-context', { detail: Object.freeze({ workspaceId }) }),
  );
});

export async function openFileLocationWizard({ suggestedPath = '', showSettings = true } = {}) {
  if (showSettings) open('file-access');
  const controller = await import('./fileLocationController.js');
  return controller.openFileLocationWizard({
    suggestedPath,
    onAdded: async ({ path, agentAccess, appAccess }) => {
      if (initialized) await loadFileAccessSettings();
      const status = el('odysseus-file-root-status');
      if (status) status.textContent = `Added ${path}. ${appAccess ? 'Available in Files and Editor.' : 'Location registered.'} Agent access is ${agentAccess ? 'enabled within this Location' : 'off'}.`;
    },
  });
}

export function close() {
  if (!modalEl) return;
  hideDevices();
  installerUpdate?.dispose();
  installerUpdate = null;
  modalEl.querySelector('[data-workflow-limits-host]')?.replaceChildren();
  settingsDrawer?.close({restoreFocus:false});
  dismissSettingsFinder();
  resetWorkImport();
  modalEl.querySelector('[data-skeleton-key]')?.dispatchEvent(new Event('skeleton-reset'));
  cancelFileAccessRead();
  modalEl.querySelector('[data-logging-settings]')?._storageHide?.();
  const closeEpoch = cancelPendingSettingsClose();
  // Always clear the appearance-tab body class so the rest of the app
  // doesn't keep its dimmed state if the modal got closed mid-tab.
  document.body.classList.remove('settings-appearance-open');
  syncAppearanceOpacity(false); // clear any opacity-slider fade
  const content = modalEl.querySelector('.modal-content, .settings-modal-content');
  const finishClose = event => {
    if (event && event.target !== content) return;
    if (closeEpoch !== _closeEpoch) return;
    cancelPendingSettingsClose();
    const changed = !modalEl.classList.contains('hidden');
    modalEl.classList.add('hidden');
    content?.classList.remove('modal-closing');
    // Presentation invalidation only: not the manager's close/input lifecycle.
    // Emit after actual hiding, including reduced-motion/timer fallback.
    if (changed) window.dispatchEvent(new CustomEvent('openclank:presentation-visibility-changed', {
      detail: { source: 'settings', visible: false },
    }));
  };
  if (content && !content.classList.contains('modal-closing')) {
    content.classList.add('modal-closing');
    _closeAnimationTarget = content;
    _closeAnimationHandler = finishClose;
    content.addEventListener('animationend', finishClose);
    _closeTimer = setTimeout(finishClose, 250);
  } else {
    finishClose();
  }
}

// Handle redirect back from Google OAuth2 — open settings to integrations and show status.
(function _handleOauthRedirect() {
  const sp = new URLSearchParams(window.location.search);
  if (!sp.has('email_oauth_success') && !sp.has('email_oauth_error')) return;
  // Strip params from URL without a page reload.
  const clean = window.location.pathname + window.location.hash;
  window.history.replaceState(null, '', clean);
  const success = sp.has('email_oauth_success');
  const errMsg = sp.get('email_oauth_error') || '';
  // Open settings → integrations after the app has initialised.
  function _tryOpen() {
    if (window.settingsModule && typeof window.settingsModule.open === 'function') {
      window.settingsModule.open('integrations');
      // Brief toast-style banner.
      const banner = document.createElement('div');
      setControlMessage(banner, success
        ? '✓ Google account connected — email is ready'
        : `Google OAuth failed: ${errMsg || 'unknown error'}`);
      Object.assign(banner.style, {
        position: 'fixed', bottom: '24px', left: '50%', transform: 'translateX(-50%)',
        background: success ? 'var(--accent, #50fa7b)' : 'var(--red, #ff5555)',
        color: '#000', padding: '8px 18px', borderRadius: '6px', fontSize: '12px',
        fontWeight: '600', zIndex: '99999', pointerEvents: 'none',
        boxShadow: '0 2px 12px rgba(0,0,0,0.3)',
      });
      document.body.appendChild(banner);
      setTimeout(() => banner.remove(), 4000);
    } else {
      setTimeout(_tryOpen, 100);
    }
  }
  _tryOpen();
})();

// Direct navigation: ?settings=<panel> opens Settings to that panel once.
// /settings/<panel> is handled by the shell applet registry (app.js).
(function _handleSettingsDeepLink() {
  const sp = new URLSearchParams(window.location.search);
  const raw = sp.get('settings');
  if (!raw) return;
  const panel = normalizeSettingsPanel(raw);
  if (!panel) return;
  sp.delete('settings');
  const q = sp.toString();
  const clean = window.location.pathname + (q ? `?${q}` : '') + window.location.hash;
  window.history.replaceState(null, '', clean);
  function _tryOpen() {
    if (window.settingsModule && typeof window.settingsModule.open === 'function') {
      window.settingsModule.open(raw);
    } else {
      setTimeout(_tryOpen, 100);
    }
  }
  _tryOpen();
})();

export function getCommandCatalogEntries() {
  const panels = availableSettings().map(([panel, item]) => ({
    identity: 'settings:' + panel, token: 'settings ' + panel, aliases: [],
    help: item.consumer, category: 'Settings', origin: 'host', executor: 'settings',
    scope: item.scope, destination: {panel},
    availability: 'available',
  }));
  const root = modalEl || document.getElementById('settings-modal');
  const presentation = [...(root?.querySelectorAll('[data-ui-key]') || [])].map(control => ({
    identity:'setting:appearance:' + control.dataset.uiKey, token:'settings appearance ' + control.dataset.uiKey,
    aliases:[], help:control.closest('label')?.textContent.trim() || control.dataset.uiKey,
    category:'Settings', origin:'host', executor:'settings', scope:'browser-local',
    destination:{panel:'appearance',field:control.dataset.uiKey}, availability:'available',
  }));
  const importAndVibe = [
    {panel:'integrations', field:'settings-import-work', label:'Import work', aliases:['work-import','import-work','import work & memories'], help:'Import a conversation export into chat history', availability:'available'},
    {panel:'memery', field:'settings-import-memory', label:'Import memory', aliases:['memory-import', 'import-memory','import memories'], help:'Preview a memory export and send it for review', availability:'available'},
    {panel:'ai', field:'learning-role-preferences', label:'Learning roles', aliases:['tutor prompts','role model','cache retention'], help:'Edit shared learning prompts and model choices', availability:'available'},
    {panel:'ai', field:'vibe-check-preferences', label:'Vibe Check', aliases:['vibe-check'], help:'Configure your Vibe Check preferences', availability:'available'},
  ];
  const named = namedSettingsControls().concat(importAndVibe).map(control => ({
    identity: 'setting:' + control.field, token: 'settings ' + control.label.toLowerCase(),
    aliases: control.aliases, help: control.help, category: 'Settings', origin: 'host', executor: 'settings',
    scope: SETTINGS_OWNERSHIP[control.panel].scope, destination: {panel: control.panel, field: control.field},
    availability: control.availability, reason: control.availability === 'unavailable' ? control.help : '',
  }));
  return panels.concat(presentation, named, agentSettingsCatalogEntries(), nativeReferenceCatalogEntries());
}

export function openSettings(name, options = {}) {
  const value = String(name || '').trim();
  if (normalizeSettingsPanel(value)) return open(value,options);
  const field = value.match(/^(.*)\s+(\S+)$/);
  return field && normalizeSettingsPanel(field[1]) ? open(field[1], {field:field[2]}) : open(value, options);
}

const settingsModule = {
  open, openSettings, getCommandCatalogEntries, close, openFileLocationWizard, setCopalModule, initIntegrations, initUnifiedIntegrations,
  syncAdminVisibility, refreshAiModelEndpoints,
  panelIds: SETTINGS_PANEL_IDS, normalizePanel: normalizeSettingsPanel,
};


export default settingsModule;

function setControlMessage(node, message) {
  if (!node) return;
  const text = String(message || '');
  const ids = { '✓':'check', '✗':'close', '⚠':'warning' };
  const id = ids[text.charAt(0)];
  if (id) setUiIconText(node, id, text.slice(1).trimStart());
  else node.textContent = text;
}
