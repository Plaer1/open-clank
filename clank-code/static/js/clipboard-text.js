// Keep the HTTP fallback synchronous with the tap that opened clipboard access.
export async function writeClipboardText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Some browsers expose the API while denying the write.
    }
  }
  const previous = document.activeElement;
  const selection = window.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;width:2px;height:2px;opacity:0;font-size:16px;pointer-events:none';
  (previous?.closest('dialog[open]') || document.body).append(field);
  try {
    field.focus({ preventScroll:true });
    field.select();
    field.setSelectionRange(0, field.value.length);
    if (!document.execCommand?.('copy')) throw new Error('Clipboard access was blocked.');
  } finally {
    field.remove();
    previous?.focus?.({ preventScroll:true });
    if (selection && ranges.length) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
}

export async function copyOrSelectText(text) {
  try {
    await writeClipboardText(text);
    return true;
  } catch {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('data-openclank-native-context-menu', '');
    const label = document.createElement('label');
    label.textContent = 'Use your device’s Copy command on the selected text.';
    const field = document.createElement('textarea');
    field.readOnly = true;
    field.rows = 6;
    field.value = text;
    field.style.cssText = 'display:block;width:min(70vw,32em);font-size:16px;user-select:text;-webkit-touch-callout:default';
    label.append(field);
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.onclick = () => dialog.close();
    dialog.append(label, close);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once:true });
    dialog.showModal();
    field.focus();
    field.select();
    field.setSelectionRange(0, field.value.length);
    return false;
  }
}
