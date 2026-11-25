// Native notifications and other surfaces outside the DOM need an explicit lookup.
// Substitute runtime values afterwards so names, content and filenames stay intact.
export function uiMessage(source, ...values) {
  const text = globalThis.openClankI18n?.t(source) ?? source;
  return text.replace(/\{(\d+)\}/g, (slot, index) => values[index] ?? slot);
}
