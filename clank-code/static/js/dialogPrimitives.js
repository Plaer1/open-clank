// The themed confirm and prompt dialogs: one implementation for the whole
// application (ui.js re-exports these).
//
// Keep this module free of top-level DOM access and of heavy imports. Copal's
// model and save helpers are also used by Node based tests and tooling;
// importing a text prompt must not initialize the application's large UI
// module graph. The only import is the DOM-free Escape stack.

import { registerMenuDismiss } from './escMenuStack.js';

// The shell injects its icon labeller (ui.js); without one, buttons carry text.
let labelButton = (button, _icon, text) => { button.textContent = text; };
export function configureDialogs({ labelButton: next } = {}) {
  if (typeof next === 'function') labelButton = next;
}

function overlayFor(id, markup) {
  let overlay = document.getElementById(id);
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = id;
    overlay.className = 'modal';
    overlay.innerHTML = markup;
    (document.body || document.documentElement).appendChild(overlay);
  }
  return overlay;
}

// One lifecycle for both dialogs: show, move focus in, trap Tab, close on
// Escape or the backdrop, restore focus, and settle exactly once. Escape goes
// through the Escape stack, so the shell's arbiter closes this dialog before
// anything under it; the dialog's own key handler covers pages without it.
function runDialog(overlay, { focusables, cancelValue, wire, onKey, focus }) {
  return new Promise(resolve => {
    // A dialog that was hidden from outside without an answer is cancelled
    // before the overlay is reused, so no stale handler can answer later.
    overlay._dismiss?.();
    const previousFocus = document.activeElement;
    overlay.classList.remove('hidden');
    overlay.style.display = '';

    const removers = [];
    const on = (node, type, handler) => {
      node.addEventListener(type, handler);
      removers.push(() => node.removeEventListener(type, handler));
    };
    let settled = false;
    let unregister = () => {};
    function settle(result) {
      if (settled) return;
      settled = true;
      overlay.classList.add('hidden');
      overlay.style.display = 'none';
      for (const remove of removers) remove();
      unregister();
      if (overlay._dismiss === cancel) overlay._dismiss = null;
      try { previousFocus?.focus?.({ preventScroll: true }); } catch (_) {
        try { previousFocus?.focus?.(); } catch (_) {}
      }
      resolve(result);
    }
    const cancel = () => settle(cancelValue);
    overlay._dismiss = cancel;
    unregister = registerMenuDismiss(cancel);

    on(overlay, 'click', (event) => { if (event.target === overlay) cancel(); });
    on(document, 'keydown', (event) => {
      const list = focusables();
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        cancel();
      } else if (event.key === 'Tab') {
        // Trap focus inside the dialog so Tab can't wander to the page behind.
        event.preventDefault();
        const index = list.indexOf(document.activeElement);
        const next = event.shiftKey
          ? (index <= 0 ? list.length - 1 : index - 1)
          : (index >= list.length - 1 ? 0 : index + 1);
        list[next].focus();
      } else onKey?.(event, list);
    });
    // The swipe-dismiss path hides a sheet and reports it; treat that as cancel.
    if (typeof window !== 'undefined') on(window, 'modal-dismissed', (event) => { if (event.detail?.id === overlay.id) cancel(); });
    wire(on, settle);
    focus();
  });
}

/**
 * Open a themed text prompt and resolve with the trimmed value, or null when
 * the user cancels, presses Escape, or clicks the backdrop.
 */
export function styledPrompt(message, {
  title = 'Name',
  defaultValue = '',
  placeholder = '',
  confirmText = 'Save',
  cancelText = 'Cancel',
  maxLength = 80,
} = {}) {
  // A model-only import should remain usable in Node and other non-DOM
  // renderers.  There is no meaningful prompt result in those environments;
  // resolve as a cancellation instead of throwing at module-import time.
  if (typeof document === 'undefined') return Promise.resolve(null);

  const overlay = overlayFor('styled-prompt-overlay',
    '<div class="modal-content styled-confirm-box styled-prompt-box" role="dialog" aria-modal="true" aria-labelledby="styled-prompt-title" aria-describedby="styled-prompt-msg">' +
      '<div class="modal-header"><h4 id="styled-prompt-title"></h4></div>' +
      '<div class="modal-body">' +
        '<p id="styled-prompt-msg"></p>' +
        '<input type="text" id="styled-prompt-input" class="styled-prompt-input" />' +
      '</div>' +
      '<div class="modal-footer">' +
        '<button id="styled-prompt-cancel" class="confirm-btn confirm-btn-secondary"></button>' +
        '<button id="styled-prompt-ok" class="confirm-btn confirm-btn-primary"></button>' +
      '</div>' +
    '</div>');
  const titleEl = overlay.querySelector('#styled-prompt-title');
  const msgEl = overlay.querySelector('#styled-prompt-msg');
  const input = overlay.querySelector('#styled-prompt-input');
  const okBtn = overlay.querySelector('#styled-prompt-ok');
  const cancelBtn = overlay.querySelector('#styled-prompt-cancel');
  if (!titleEl || !msgEl || !input || !okBtn || !cancelBtn) return Promise.resolve(null);

  titleEl.textContent = title;
  msgEl.textContent = message || '';
  msgEl.style.display = message ? '' : 'none';
  input.value = defaultValue || '';
  input.placeholder = placeholder || '';
  input.maxLength = maxLength;
  labelButton(okBtn, 'check', confirmText);
  labelButton(cancelBtn, 'close', cancelText);

  return runDialog(overlay, {
    focusables: () => [input, cancelBtn, okBtn],
    cancelValue: null,
    wire(on, settle) {
      const accept = () => settle((input.value || '').trim());
      on(okBtn, 'click', accept);
      on(cancelBtn, 'click', () => settle(null));
      on(input, 'keydown', (event) => {
        if (event.key === 'Enter') { event.preventDefault(); accept(); }
      });
    },
    focus() {
      const raf = document.defaultView?.requestAnimationFrame;
      if (typeof raf === 'function') raf(() => { input.focus(); input.select(); });
      else { input.focus(); input.select(); }
    },
  });
}

/**
 * Open a themed confirmation dialog and resolve with true, false, or
 * "alternate" when the optional third action is selected.
 */
export function styledConfirm(message, {
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  alternateText = '',
  title = 'Confirm',
  danger = false,
} = {}) {
  if (typeof document === 'undefined') return Promise.resolve(false);
  // A page may carry a second copy of this module under another URL. Reuse
  // the owner the shell exposed so one overlay never gets two sets of handlers.
  if (typeof window !== 'undefined' && typeof window.styledConfirm === 'function' && window.styledConfirm !== styledConfirm) {
    return window.styledConfirm(message, { confirmText, cancelText, alternateText, title, danger });
  }

  const overlay = overlayFor('styled-confirm-overlay',
    '<div class="modal-content styled-confirm-box" role="dialog" aria-modal="true" aria-labelledby="styled-confirm-title" aria-describedby="styled-confirm-msg">' +
      '<div class="modal-header"><h4 id="styled-confirm-title">Confirm</h4></div>' +
      '<div class="modal-body"><p id="styled-confirm-msg"></p></div>' +
      '<div class="modal-footer">' +
        '<button id="styled-confirm-cancel"></button>' +
        '<button id="styled-confirm-alt" style="display:none;"></button>' +
        '<button id="styled-confirm-ok"></button>' +
      '</div>' +
    '</div>');
  const msgEl = overlay.querySelector('#styled-confirm-msg');
  const titleEl = overlay.querySelector('#styled-confirm-title');
  const okBtn = overlay.querySelector('#styled-confirm-ok');
  const cancelBtn = overlay.querySelector('#styled-confirm-cancel');
  const altBtn = overlay.querySelector('#styled-confirm-alt');
  if (!msgEl || !titleEl || !okBtn || !cancelBtn || !altBtn) return Promise.resolve(false);

  titleEl.textContent = title || 'Confirm';
  msgEl.textContent = message || '';
  labelButton(okBtn, 'check', confirmText);
  labelButton(cancelBtn, 'close', cancelText);
  altBtn.textContent = alternateText || '';
  okBtn.className = danger ? 'confirm-btn confirm-btn-danger' : 'confirm-btn confirm-btn-primary';
  cancelBtn.className = 'confirm-btn confirm-btn-secondary';
  altBtn.className = 'confirm-btn confirm-btn-secondary';
  altBtn.style.display = alternateText ? '' : 'none';

  return runDialog(overlay, {
    focusables: () => (alternateText ? [cancelBtn, altBtn, okBtn] : [cancelBtn, okBtn]),
    cancelValue: false,
    wire(on, settle) {
      on(okBtn, 'click', () => settle(true));
      on(altBtn, 'click', () => settle('alternate'));
      on(cancelBtn, 'click', () => settle(false));
    },
    onKey(event, list) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const index = list.indexOf(document.activeElement);
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      list[(index + direction + list.length) % list.length].focus();
    },
    focus() { okBtn.focus(); },
  });
}

export default { styledConfirm, styledPrompt };
