// A view changes layout only. Keep the live controls, pending decisions and
// renderer mounted, and leave the shell's saved bounds and tile state alone.
export function mountShopViews({root, bar, side, cardsEl, el, activate}) {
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
        !root.contains(event.target) || event.target.closest('input,textarea,select,dialog,.cs-requests,[role="menu"],[role="dialog"]')) return;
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
  const t = text => globalThis.openClankI18n?.t?.(text) ?? text;
  const jump = el('button', {type:'button',class:'copal-btn cs-review-requests'});
  const title = el('strong',{text:t('Choose a request')});
  const cancel = el('button',{type:'button',class:'copal-btn',text:t('Cancel')});
  const picker = el('dialog',{class:'cs-request-chooser','aria-label':title.textContent});
  let items = [], signature = '', opener;
  function restore() {
    const target = opener?.isConnected && !opener.disabled && !opener.hidden ? opener :
      jump.disabled || jump.hidden ? buttons.compact : jump;
    target.focus({preventScroll:true});
    opener = null;
  }
  const close = () => { if (picker.open) picker.close(); };
  cancel.onclick = () => { close(); restore(); };
  picker.oncancel = () => { opener=null; };
  async function open(item) {
    close();
    if (!await activate(item) && root.isConnected) restore();
  }
  function review(expected) {
    if (!items.length || (expected && expected !== signature)) return;
    opener = root.contains(doc.activeElement) ? doc.activeElement : jump;
    if (items.length === 1) return open(items[0]);
    picker.replaceChildren(title, ...items.map((item,index)=>{
      const choice = el('button',{type:'button',class:'copal-btn'},
        t(item.unit ? 'Question' : 'Permission'), ' ' + (index+1) + ' · ',
        el('bdi',{'data-user-content':'',text:item.name}));
      choice.onclick = () => open(item);
      return choice;
    }), cancel);
    picker.showModal();
  }
  function update(itemsNow, unavailable, preview) {
    items = itemsNow;
    const key = JSON.stringify(items.map(item=>item.key));
    jump.hidden = preview;
    jump.disabled = !items.length;
    if (signature !== key) {
      if (picker.open) { close(); restore(); }
      picker.replaceChildren();
      signature = key;
    }
    const label = t('Review') + ' · ' + (unavailable ? (items.length ? items.length+'+' : '—') : items.length);
    if (jump.textContent !== label) jump.textContent = label;
    jump.title = unavailable && !items.length ? t('Review unavailable') : t('Review requests');
    return signature;
  }
  jump.onclick = () => review();
  cardsEl.addEventListener('keydown',event=>{
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      restore();
    }
  });
  bar.append(jump,picker);
  doc.addEventListener('fullscreenchange', changed);
  doc.defaultView.addEventListener('keydown', escape, true);
  return {
    review, update, restore,
    commands: () => ['compact','full'].map(key => ({
      id:'clankshop.'+key, menu:'View', label:buttons[key].title,
      checked:mode === key, run:() => toggle(key),
    })),
    reset: () => leave(false),
    dispose() {
      close();
      doc.removeEventListener('fullscreenchange', changed);
      doc.defaultView.removeEventListener('keydown', escape, true);
      leave(false);
    },
  };
}
