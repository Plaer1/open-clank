const messages = {
  "chat.print.chat_changed": "You switched chats while the PDF was being prepared. Open the chat you want and export again.",
  "chat.print.opening": "Wait for the chat to open, then export again.",
  "chat.print.history_http": "Couldn’t load the whole chat (HTTP {status}).",
  "chat.print.history_invalid": "The chat history changed or couldn’t be read. Export again.",
  "chat.print.network": "Couldn’t reach the server to load the chat. Check your connection and try again.",
  "chat.print.failed": "Couldn’t prepare the chat for PDF export.",
  "chat.print.failed_detail": "Couldn’t prepare the chat for PDF export. {detail}"
};

function printLabel(key, values = {}) {
  const localized = window.openClankI18n?.key(key, values);
  if (localized && localized !== key) return localized;
  return messages[key].replace(/\{(\w+)\}/g, (placeholder, slot) => values[slot] ?? placeholder);
}

export class ChatPrintError extends Error {
  constructor(key, values) {
    super(key);
    this.key = key;
    this.values = values;
  }
}

// The print stylesheet exposes only the prepared transcript.
export function bindChatPrint(button, menu, sessions, ui) {
  if (!button) return;
  button.addEventListener('click', async event => {
    event.stopPropagation();
    menu?.classList.remove('open');
    if (button.disabled) return;
    button.disabled = true;
    let cleanup;
    try {
      const {root, assertCurrent} = await sessions.prepareHistoryForPrint();
      await window.openClankI18n?.ready;
      assertCurrent();
      window.openClankI18n?.translateTree(root);
      const title = root.querySelector('h1').textContent;
      const oldTitle = document.title;
      const titleElement = document.querySelector('title');
      const skipTitle = titleElement?.hasAttribute('data-i18n-skip');
      titleElement?.setAttribute('data-i18n-skip', '');
      cleanup = () => {
        root.remove();
        if (document.title === title) document.title = oldTitle;
        if (!skipTitle) titleElement?.removeAttribute('data-i18n-skip');
        window.removeEventListener('afterprint', cleanup);
        document.removeEventListener('odysseus:session-selected', cleanup);
        button.disabled = false;
      };
      document.title = title;
      document.body.append(root);
      window.addEventListener('afterprint', cleanup);
      document.addEventListener('odysseus:session-selected', cleanup);
      window.print();
    } catch (error) {
      cleanup?.();
      button.disabled = false;
      const message = error instanceof ChatPrintError ? printLabel(error.key, error.values)
        : error?.message ? printLabel('chat.print.failed_detail', { detail: error.message })
        : printLabel('chat.print.failed');
      ui.showError(message);
    }
  });
}
