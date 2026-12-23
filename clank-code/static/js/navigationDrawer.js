import { registerMenuDismiss } from './escMenuStack.js';

// One trigger remains reachable while its panel is open, including with Tab.
export function navigationDrawer({ menu, sidebar, backdrop, panels, beforeOpen }) {
  let unregister;
  function sync(narrow, hidden = false) {
    const movingToMenu = !menu.hidden && !narrow && document.activeElement === menu;
    const hidingFocus = narrow && !unregister && sidebar.contains(document.activeElement);
    if (!narrow || hidden) close({restoreFocus:false});
    menu.hidden = !narrow;
    sidebar.hidden = hidden || (narrow && !unregister);
    if (hidingFocus) menu.focus();
    if (movingToMenu && !hidden) current()?.focus();
  }
  function current() {
    return sidebar.querySelector('[aria-current="true"]') || sidebar.querySelector('button');
  }
  function show(open) {
    sidebar.hidden = !open;
    sidebar.classList.toggle('settings-drawer-open', open);
    menu.setAttribute('aria-expanded', String(open));
    backdrop.hidden = !open;
    for (const element of panels) element.inert = open;
  }
  function close({restoreFocus = true} = {}) {
    if (!unregister) return;
    unregister();
    unregister = null;
    show(false);
    if (restoreFocus) menu.focus();
  }
  menu.onclick = () => {
    if (unregister) return close();
    beforeOpen?.();
    unregister = registerMenuDismiss(close);
    show(true);
    current()?.focus();
  };
  backdrop.onclick = close;
  function keydown(event) {
    if (!unregister) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      close();
    }
    if (event.key !== 'Tab') return;
    const items = [menu, ...sidebar.querySelectorAll('button:not([hidden]):not(:disabled)')];
    const index = items.indexOf(document.activeElement);
    event.preventDefault();
    items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length].focus();
  }
  menu.onkeydown = sidebar.onkeydown = keydown;
  return { sync, close, get open() { return Boolean(unregister); } };
}
