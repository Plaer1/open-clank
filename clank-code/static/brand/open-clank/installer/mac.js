// WebKit owns the window and the copy operation. The wizard owns page navigation.
(() => {
  const root = document.getElementById('setup');
  const post = action => window.webkit.messageHandlers.setup.postMessage({action});
  const state = {
    platform: 'mac', destination: '~/Applications/OpenClank.app',
    phase: 'welcome', canRetry: true, canLaunch: false, externalNoticeLinks: true
  };
  const wizard = window.OpenClankSetup(root, intent);
  const bar = root.querySelector('.oc-bar');
  const controls = document.createElement('div');
  controls.className = 'window-actions';
  bar.append(controls);
  for (const [action, label, glyph] of [
    ['minimize', 'Minimize', '−'], ['maximize', 'Toggle maximize', '⤢'], ['close', 'Close setup', '×']
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = wizard.t(label);
    button.setAttribute('aria-label', wizard.t(label));
    button.textContent = glyph;
    button.onclick = () => post(action);
    controls.append(button);
  }
  bar.addEventListener('mousedown', event => {
    if (event.button !== 0 || controls.contains(event.target)) return;
    post(event.detail === 2 ? 'maximize' : 'drag');
  });

  function show(phase, message = '') {
    state.phase = phase;
    if (phase !== 'error') delete state.details;
    state.message = message;
    wizard.render(state);
    bar.querySelector('.oc-platform').textContent = wizard.t('Beta 4.2.1 · macOS');
    controls.lastElementChild.disabled = phase === 'working';
    const first = root.querySelector('.oc-actions button');
    if (first?.dataset.intent === 'close') first.remove();
    root.querySelector('.oc-layout').scrollTop = 0;
  }

  function intent({type}) {
    if (type === 'close') { if (state.phase !== 'working') post('close'); return; }
    if (type === 'back') {
      const previous = {terms:'welcome', credits:'terms', review:'credits'}[state.phase];
      if (previous) show(previous);
      return;
    }
    const next = {welcome:'terms', terms:'credits', credits:'review', error:'retry'}[state.phase];
    if (type === next) { show(type === 'retry' ? 'review' : next); return; }
    if (type === 'install' && state.phase === 'review') {
      show('working', 'Copying Open Clank to your Applications folder…');
      post('install');
    }
  }

  window.setupResult = (ok, message) => {
    if (state.phase !== 'working') return;
    const result = String(message || '');
    if (ok) {
      state.destination = result || state.destination;
      show('complete');
    } else if (document.documentElement.lang !== 'en' && wizard.t(result) === result) {
      state.details = result;
      show('error', 'Setup could not finish.');
    } else {
      show('error', result);
    }
  };
  if (window.setupDocuments?.terms && window.setupDocuments.notices?.['ACKNOWLEDGMENTS.md']
      && window.setupDocuments.markdown?.['ACKNOWLEDGMENTS.md']) show('welcome');
  else {
    state.canRetry = false;
    show('error', 'The bundled terms and acknowledgments could not be loaded. Reopen Setup from a complete download.');
  }
})();
