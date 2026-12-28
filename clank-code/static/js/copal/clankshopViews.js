// A view changes layout only. Keep the live controls, pending decisions and
// renderer mounted, and leave the shell's saved bounds and tile state alone.
export function mountShopViews({root, bar, side, cardsEl, el}) {
  const doc = root.ownerDocument;
  const buttons = {};
  const history = side.querySelector(':scope > .cs-history');
  const afterHistory = history?.nextElementSibling;
  let mode = '', returnTo = null, revision = 0;
  const label = (key, text) => {
    buttons[key].title = text;
    buttons[key].setAttribute('aria-label', text);
  };
  function render(next) {
    // Keep the reading and tab order aligned with the compact worker list.
    if (history && next === 'compact') side.append(history);
    else if (mode === 'compact' && afterHistory) afterHistory.before(history);
    mode = next;
    if (mode) root.dataset.shopView = mode;
    else delete root.dataset.shopView;
    label('compact', mode === 'compact' ? 'Restore window' : 'Compact monitor');
    label('full', mode === 'full' ? 'Exit fullscreen' : 'Fullscreen');
  }
  function leave(focus = true) {
    revision++;
    if (!mode) return;
    const target = returnTo;
    returnTo = null;
    render('');
    if (doc.fullscreenElement === root) doc.exitFullscreen().catch(() => {});
    if (focus && target?.isConnected) target.focus({preventScroll:true});
  }
  async function toggle(next) {
    if (mode === next) return leave();
    leave(false);
    returnTo = buttons[next];
    const ticket = ++revision;
    render(next);
    side.scrollTop = 0;
    // CSS also fills the host viewport on browsers without native fullscreen.
    if (next === 'full' && doc.fullscreenEnabled) {
      try {
        await root.requestFullscreen();
        if (ticket !== revision && doc.fullscreenElement === root && mode !== 'full') {
          await doc.exitFullscreen();
        }
      } catch { /* The in-app fullscreen layout stays available. */ }
    }
    if (ticket === revision) buttons[next].focus({preventScroll:true});
  }
  function changed() {
    if (mode === 'full' && doc.fullscreenElement !== root) leave();
  }
  function escape(event) {
    if (!mode || event.key !== 'Escape' || event.isComposing || event.defaultPrevented ||
        !root.contains(event.target) || event.target.closest('input,textarea,select,[role="menu"],[role="dialog"]')) return;
    event.preventDefault();
    event.stopPropagation();
    leave();
  }
  const controls = el('div', {class:'cs-view-buttons'});
  for (const [key, icon] of [['compact','▤'], ['full','⛶']]) {
    const button = el('button', {type:'button', class:'copal-btn', text:icon});
    button.addEventListener('click', () => toggle(key));
    buttons[key] = button;
    controls.append(button);
  }
  render('');
  bar.firstElementChild.after(controls);
  cardsEl.classList.add('cs-requests');
  const jump = el('button', {type:'button',class:'copal-btn cs-review-requests',text:'Review requests'});
  jump.addEventListener('click', () => {
    const card = cardsEl.querySelector('.permission-card:not([data-permission-receipt="true"])');
    if (!card) return;
    card.tabIndex = -1;
    card.focus({preventScroll:true});
    card.scrollIntoView({block:'start'});
  });
  bar.append(jump);
  doc.addEventListener('fullscreenchange', changed);
  doc.defaultView.addEventListener('keydown', escape, true);
  return {
    commands: () => ['compact','full'].map(key => ({
      id:'clankshop.'+key, menu:'View', label:buttons[key].title,
      checked:mode === key, run:() => toggle(key),
    })),
    reset: () => leave(false),
    dispose() {
      doc.removeEventListener('fullscreenchange', changed);
      doc.defaultView.removeEventListener('keydown', escape, true);
      leave(false);
    },
  };
}
