import { get as storedValue, set as storeValue } from './storage.js';
import { request } from './util/request.js';

const STORAGE_KEY = 'openclank.locale';
const ATTRIBUTES = ['title', 'placeholder', 'aria-label', 'aria-description', 'aria-valuetext', 'alt'];
const USER_CONTENT_SELECTOR = [
  '[data-user-content]', '.msg .body', '.document-content', '.document-title', '.note-editor', '.note-content-preview', '.note-title',
  '.memory-item-content', '.session-title', '.email-reader-body', '.email-subject', '.email-sender',
  '.research-job-report-body', '.task-log-row-body',
].join(',');
const SKIP_SELECTOR = [
  'script', 'style', 'code', 'pre', '[contenteditable="true"]', '[data-i18n-skip]', '[data-user-content]',
  '.msg .body', '.document-content', '.document-title', '.note-editor', '.note-content-preview', '.note-title',
  '.memory-item-content', '.session-title', '.email-reader-body', '.email-subject', '.email-sender',
  '.research-job-report-body', '.task-log-row-body',
].join(',');
const PROMPTS = {
  fr: ['Afficher l’interface en français ?', 'Passer au français', 'Pas maintenant'],
  'zh-Hans': ['是否将语言切换为简体中文？', '切换', '暂不'],
  'zh-Hant': ['要將介面語言切換為繁體中文嗎？', '切換', '暫時不要'],
  'es-419': ['¿Quieres cambiar el idioma a español latinoamericano?', 'Cambiar', 'Ahora no'],
  ja: ['言語を日本語に変更しますか？', '変更する', '今はしない'],
  ko: ['언어를 한국어로 변경하시겠습니까?', '변경', '나중에'],
  es: ['¿Quieres cambiar el idioma a español?', 'Cambiar', 'Ahora no'],
  hi: ['क्या आप भाषा हिन्दी में बदलना चाहेंगे?', 'बदलें', 'अभी नहीं'],
  ar: ['هل تريد تغيير اللغة إلى العربية؟', 'تغيير', 'ليس الآن'],
  ru: ['Хотите переключить язык на русский?', 'Переключить', 'Не сейчас'],
  pt: ['Gostaria de mudar o idioma para português?', 'Mudar', 'Agora não'],
  id: ['Apakah Anda ingin mengubah bahasa ke Bahasa Indonesia?', 'Ubah', 'Jangan sekarang'],
  'pa-Guru': ['ਕੀ ਤੁਸੀਂ ਭਾਸ਼ਾ ਪੰਜਾਬੀ ਵਿੱਚ ਬਦਲਣਾ ਚਾਹੁੰਦੇ ਹੋ?', 'ਬਦਲੋ', 'ਹੁਣ ਨਹੀਂ'],
  bn: ['আপনি কি ভাষা বাংলায় পরিবর্তন করতে চান?', 'পরিবর্তন করুন', 'এখন নয়'],
  sw: ['Je, ungependa kubadilisha lugha iwe Kiswahili?', 'Badilisha', 'Si sasa'],
  ur: ['کیا آپ زبان اردو میں تبدیل کرنا چاہیں گے؟', 'تبدیل کریں', 'ابھی نہیں'],
  fa: ['آیا می‌خواهید زبان را به فارسی تغییر دهید؟', 'تغییر', 'فعلاً نه'],
};
const LANGUAGE_CHANGED = {
  fr: 'L’interface est maintenant en français.',
  en: 'Language changed to English.', 'zh-Hans': '语言已切换为简体中文。', ja: '言語を日本語に変更しました。',
  'zh-Hant': '介面語言已切換為繁體中文。', 'es-419': 'Se cambió el idioma a español latinoamericano.',
  ko: '언어가 한국어로 변경되었습니다.', es: 'El idioma cambió a español.', hi: 'भाषा हिन्दी में बदल दी गई है।',
  ar: 'تم تغيير اللغة إلى العربية.', ru: 'Язык изменён на русский.', pt: 'O idioma foi alterado para português.',
  id: 'Bahasa diubah ke Bahasa Indonesia.', 'pa-Guru': 'ਭਾਸ਼ਾ ਪੰਜਾਬੀ ਵਿੱਚ ਬਦਲ ਦਿੱਤੀ ਗਈ ਹੈ।', bn: 'ভাষা বাংলায় পরিবর্তন করা হয়েছে।',
  sw: 'Lugha imebadilishwa kuwa Kiswahili.', ur: 'زبان اردو میں تبدیل کر دی گئی ہے۔', fa: 'زبان به فارسی تغییر کرد.',
};
const CSS_MESSAGES = {
  '--i18n-css-copied': '✓ Copied',
  '--i18n-css-editing': 'EDITING',
  '--i18n-css-enabled': 'Enabled',
  '--i18n-css-drop-to-attach': 'Drop to attach',
  '--i18n-css-write-email': 'Write your email…',
  '--i18n-css-planning-goal': 'AI is planning your goal…',
  '--i18n-css-no-title': 'No title',
  '--i18n-css-table-malformed': '⚠ This table has formatting issues — showing raw source',
};

let registry;
let english = {};
let catalog = {};
let locale = 'en';
let observer;
let localeRequest = 0;
let translationQueued = false;
const pendingTranslationRoots = new Set();
const rendered = new WeakMap();
const renderedAttrs = new WeakMap();
let templates = [];
const nativeDialogs = {
  alert: window.alert.bind(window),
  confirm: window.confirm.bind(window),
  prompt: window.prompt.bind(window),
};

// Catalogs are shared, retried reads: two callers of one catalog cost one fetch.
const fetchJson = name => request(`/static/i18n/${name}.json`, { cache: 'no-cache' })
  .catch(cause => { throw new Error(`Unable to load language resource: ${name}`, { cause }); });

const normalize = value => String(value ?? '').replace(/[\t\n ]+/g, ' ').trim();
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A rendered string no longer exposes which interpolation was empty. Only
// accept branches recorded at its renderer. Generic slots retain their data.
function slotFormPattern(form, captureValues = false) {
  if (form === '#') return '[0-9][0-9,.]*';
  if (form === '@') return '[A-Za-z0-9_./:@-]+';
  if (form === '*') return '[^\\s·][^·]*?';
  return form.split(/(\{\d+\})/u).map(piece => {
    if (!/^\{\d+\}$/u.test(piece)) return escapeRegex(piece);
    return captureValues ? '([^·]+?)' : '[^·]+?';
  }).join('');
}

function localizeSlotForm(value, variants) {
  if (!value) return value;
  for (const { regex, key } of variants) {
    const match = regex.exec(value);
    if (!match) continue;
    return value.match(/^\s*/u)[0] + catalogMessage(key, match.slice(1)) + value.match(/\s*$/u)[0];
  }
  return value;
}

function rebuildIndex() {
  const exact = new Map();
  templates = [];
  window.__openClankI18nExact = exact;
  if (locale === 'en') return;
  const formKeys = new Map();
  for (const slots of Object.values(registry.template_slot_forms || {})) {
    for (const variants of Object.values(slots)) {
      for (const form of variants) formKeys.set(normalize(form), null);
    }
  }
  for (const [key, source] of Object.entries(english)) {
    if (formKeys.has(source)) formKeys.set(source, key);
  }
  for (const [key, source] of Object.entries(english)) {
    if (key.startsWith('docs.') || key.startsWith('theme.preset.') || key.startsWith('welcome.tip.')) continue;
    const target = catalog[key] ?? source;
    exact.set(normalize(source), target);
    if (/\{\d+\}/.test(source)) {
      const normalized = normalize(source);
      const names = [];
      const suffixes = registry.plural_suffix_slots?.[key] || [];
      const forms = registry.template_slot_forms?.[key] || {};
      const localizedForms = {};

      const parts = normalized.split(/(\{\d+\})/u);
      const literals = parts.filter((_, index) => index % 2 === 0);
      const literalLength = literals.join('').length;
      const anchor = literals.reduce((a, b) => a.length >= b.length ? a : b);
      // A naked interpolation or fragments of a computed verb cannot identify
      // a message from visible text. Its renderer can use the catalog key.
      if (!/[a-z0-9]/i.test(anchor) || normalized === '{0}{1}d {2}') continue;
      // Copal planning emits ISO dates. Ordinary prose containing ": ... to ..."
      // must never be treated as a calendar announcement.
      const dateRange = /^\{0\}[:,] \{1\} to \{2\}$/u.test(normalized);
      const unit = /^\{\d+\}(?:ms|s|m|h|d|G|px|px\/day)$/u.test(normalized);
      const pattern = parts.map((part, index) => {
        if (index % 2 === 0) {
          const literal = escapeRegex(part);
          const nextName = parts[index + 1]?.slice(1, -1);
          // Normalization trims trailing space and folds adjacent spaces when
          // an optional field between two words is absent.
          return forms[nextName]?.includes('') && literal.endsWith(' ') ? literal + '??' : literal;
        }
        const name = part.slice(1, -1);
        names.push(name);
        const variants = forms[name];
        if (variants) {
          const messages = [];
          // Prefer the longer receipt when its shorter form could absorb a
          // final field (for example a Git cleanup followed by a commit ID).
          for (const form of [...variants].sort((a, b) => b.length - a.length)) {
            if (!/[a-z]/iu.test(form) || suffixes.includes(Number(name))) continue;
            const formKey = formKeys.get(normalize(form));
            if (formKey) messages.push({ key: formKey, regex: new RegExp(`^${slotFormPattern(form, true)}$`, 'u') });
          }
          if (messages.length) localizedForms[name] = messages;
          const ordered = variants.includes('*') && variants.includes('') ? ['', '*'] : variants;
          return '(' + ordered.map(form => slotFormPattern(form)).join('|') + ')';
        }
        if (suffixes.includes(Number(name))) return '(s?)';
        if (unit) return '([+-]?\\d+(?:[.,]\\d+)?)';
        if (dateRange && name !== '0') {
          return name === '1' ? '(\\d{4}-\\d{2}-\\d{2}|unscheduled)' : '(\\d{4}-\\d{2}-\\d{2}|open end)';
        }
        const left = parts[index - 1];
        const right = parts[index + 1];
        const nextSlot = parts[index + 2];
        if (nextSlot && suffixes.includes(Number(nextSlot.slice(1, -1))) && /^ [a-z ]+$/iu.test(right)) {
          return '([\\d,]+)';
        }
        if (!left && index > 1 && suffixes.includes(Number(parts[index - 2].slice(1, -1)))) {
          return '(\\s.*?)?';
        }
        // Adjacent fixed letters delimit words. "Frostworks" is neither a
        // duration ending in s nor a word beginning with a catalog prefix.
        const start = /[a-z]$/iu.test(left) ? '(?!\\p{L})' : '';
        const end = /^[a-z]/iu.test(right) ? '(?<!\\p{L})' : '';
        return start + '(.+?)' + end;
      }).join('');
      templates.push({ literalLength, anchor, regex: new RegExp(`^${pattern}$`, 'u'), names, key, localizedForms });
    }
  }
  // Prefer the most specific matching message, independent of catalog order.
  templates.sort((a, b) => b.literalLength - a.literalLength);
}

function translateValue(value) {
  const normalized = normalize(value);
  if (!normalized || locale === 'en') return value;
  const exact = window.__openClankI18nExact.get(normalized);
  if (exact != null) return exact;
  for (const template of templates) {
    if (!normalized.includes(template.anchor)) continue;
    const match = normalized.match(template.regex);
    if (!match) continue;
    const values = {};
    template.names.forEach((name, index) => {
      const raw = match[index + 1] ?? '';
      values[name] = template.localizedForms[name] ? localizeSlotForm(raw, template.localizedForms[name]) : raw;
    });
    return catalogMessage(template.key, values);
  }
  return value;
}

function officialArticleTranslation(articleId, field, canonical) {
  if (!/^openclank-docs-[a-z0-9-]+$/.test(articleId) || !['title', 'body'].includes(field)) return null;
  const key = `docs.${articleId}.${field}`;
  const source = english[key];
  const translated = catalog[key];
  if (typeof source !== 'string' || typeof translated !== 'string' || !translated.trim() || typeof canonical !== 'string') return null;
  const installedSource = canonical;
  const lang = registry.locales[locale].html_lang || registry.locales[locale].catalog || locale;
  const dir = registry.locales[locale].dir;
  // Beta 3 shipped these repository links before the source tree moved.
  // Normalize only those Markdown destinations; all other body bytes must match.
  if (field === 'body' && typeof canonical === 'string') {
    canonical = canonical.replace(/(\]\(https:\/\/github\.com\/Plaer1\/open-clank\/blob\/main\/)(docs\/|licenses\/|ACKNOWLEDGMENTS\.md\))/g, '$1clank-code/$2')
      .replace(/(\]\(https:\/\/github\.com\/Plaer1\/open-clank\/blob\/main\/)(SECURITY|CONTRIBUTING)(\.md)(?=[#)])/g, '$1.github/$2$3');
  }
  if (source === translated && !(locale === 'en' && installedSource !== canonical)) return null;
  if (canonical === source) return { text:translated, lang, dir, canonical };
  // The locale catalog has the author body. Provisioning appends media after
  // extraction, so keep that exact suffix from the installed article.
  const body = source.trimEnd();
  if (field === 'body' && canonical.startsWith(`${body}\n\n## Demonstration media\n\n`)) {
    return { text:translated.trimEnd() + canonical.slice(body.length), lang, dir, canonical };
  }
  return null;
}

function shouldSkip(node) {
  const parent = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  return !parent || parent.closest(SKIP_SELECTOR);
}

// Settings and window chrome may clone already-localized markup. Keep the
// rendered/original pair on that markup so replacement nodes can still switch
// languages. A changed value is fresh app text; never reverse-guess its source.
function localizeSlot(element, slot, current, keepSpacing = false) {
  const marker = `data-oc-i18n-${slot}`;
  const saved = element.getAttribute(marker);
  let source = current;
  if (saved) {
    try {
      const pair = JSON.parse(saved);
      if (Array.isArray(pair) && typeof pair[0] === 'string' && pair[1] === current) source = pair[0];
    } catch { /* Unrecognized markup starts with the current value. */ }
  }
  let result = translateValue(source);
  if (keepSpacing && result !== source) {
    result = source.match(/^\s*/u)[0] + result + source.match(/\s*$/u)[0];
  }
  if (result === source) {
    if (saved) element.removeAttribute(marker);
  } else {
    const next = JSON.stringify([source, result]);
    if (saved !== next) element.setAttribute(marker, next);
  }
  return result;
}

function translateText(node) {
  if (shouldSkip(node) || node.parentElement?.closest('textarea')) return;
  const parent = node.parentElement;
  const key = parent.getAttribute('data-i18n-key');
  if (key && parent.childNodes.length === 1) {
    if (Object.hasOwn(english, key)) {
      const result = catalogMessage(key);
      if (result !== node.nodeValue) {
        rendered.set(node, result);
        node.nodeValue = result;
      }
    }
    return;
  }
  if (!normalize(node.nodeValue)) return;
  let index = 0;
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) {
    if (sibling.nodeType === Node.TEXT_NODE) index++;
  }
  const result = localizeSlot(node.parentElement, `text-${index}`, node.nodeValue, true);
  if (result !== node.nodeValue) {
    rendered.set(node, result);
    node.nodeValue = result;
  }
}

function translateElement(element) {
  if (shouldSkip(element)) return;
  const key = element.getAttribute('data-i18n-key');
  if (key && !element.hasChildNodes() && Object.hasOwn(english, key)) {
    element.textContent = catalogMessage(key);
  }
  const attributes = element.localName === 'optgroup' ? [...ATTRIBUTES, 'label'] : ATTRIBUTES;
  for (const attribute of attributes) {
    if (!element.hasAttribute(attribute)) continue;
    const current = element.getAttribute(attribute);
    const result = localizeSlot(element, `attr-${attribute}`, current);
    if (result === current) continue;
    const ownWrites = renderedAttrs.get(element) || {};
    ownWrites[attribute] = result;
    renderedAttrs.set(element, ownWrites);
    element.setAttribute(attribute, result);
  }
}

function translateTree(root = document.documentElement) {
  if (root.nodeType === Node.ELEMENT_NODE && root !== document.documentElement && shouldSkip(root)) return;
  if (root.nodeType === Node.TEXT_NODE) {
    translateText(root);
    return;
  }
  if (root.nodeType === Node.ELEMENT_NODE) translateElement(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (walker.currentNode.nodeType === Node.TEXT_NODE) translateText(walker.currentNode);
    else translateElement(walker.currentNode);
  }
  if (root.nodeType === Node.ELEMENT_NODE) {
    if (root.matches(USER_CONTENT_SELECTOR) && !root.hasAttribute('dir')) root.setAttribute('dir', 'auto');
    root.querySelectorAll(USER_CONTENT_SELECTOR).forEach(element => {
      if (!element.hasAttribute('dir')) element.setAttribute('dir', 'auto');
    });
  }
}

function queueTranslation(root) {
  if (!root) return;
  pendingTranslationRoots.add(root);
  if (translationQueued) return;
  translationQueued = true;
  queueMicrotask(() => {
    translationQueued = false;
    const roots = [...pendingTranslationRoots];
    pendingTranslationRoots.clear();
    for (const candidate of roots) translateTree(candidate);
  });
}

function syncLanguageControls() {
  document.querySelectorAll('[data-language-select]').forEach(select => {
    if (registry?.locales) {
      for (const option of [...select.options]) {
        if (!Object.hasOwn(registry.locales, option.value)) option.remove();
      }
      const known = new Set([...select.options].map(option => option.value));
      for (const [id, descriptor] of Object.entries(registry.locales)) {
        if (known.has(id)) continue;
        const option = document.createElement('option');
        option.value = id;
        option.textContent = descriptor.name || id;
        select.appendChild(option);
      }
    }
    select.value = locale;
  });
  for (const [property, source] of Object.entries(CSS_MESSAGES)) {
    document.documentElement.style.setProperty(property, JSON.stringify(locale === 'en' ? source : translateValue(source)));
  }
}

async function setLocale(next, { persist = true } = {}) {
  if (!Object.hasOwn(registry.locales, next)) next = 'en';
  const descriptor = registry.locales[next];
  const catalogName = descriptor.catalog || next;
  const request = ++localeRequest;
  let nextCatalog;
  try {
    nextCatalog = catalogName === 'en' ? english : await fetchJson(catalogName);
  } catch (error) {
    if (request !== localeRequest) return locale;
    throw error;
  }
  if (request !== localeRequest) return locale;
  locale = next;
  catalog = nextCatalog;
  rebuildIndex();
  // Content language follows the catalog actually rendered. Display aliases
  // (Canadian English over French) must not claim an English lang for French
  // text; English-fallback catalogs must not claim the fallback selection's
  // language for English strings.
  document.documentElement.lang = descriptor.html_lang || catalogName;
  document.documentElement.dir = registry.locales[next].dir;
  const credits = document.getElementById('settings-help-credits');
  if (credits) credits.href = '/api/copal/official/credits?lang=' + encodeURIComponent(next);
  const manifest = document.querySelector('link[rel="manifest"]');
  if (manifest && !manifest.href.startsWith('blob:')) {
    const manifestLocale = descriptor.manifest || descriptor.catalog || next;
    manifest.href = `/static/manifest.${manifestLocale}.json`;
  }
  // Written directly because tests/test_i18n_contract.py pins this statement's text.
  if (persist) { try { localStorage.setItem(STORAGE_KEY, next); } catch (_) { /* storage blocked: the choice lasts for this page */ } }
  translateTree();
  syncLanguageControls();
  if (persist) {
    let status = document.getElementById('i18n-language-status');
    if (!status) {
      status = document.createElement('div');
      status.id = 'i18n-language-status';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      status.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0';
      document.body.appendChild(status);
    }
    status.lang = descriptor.html_lang || catalogName;
    status.dir = registry.locales[next].dir;
    status.textContent = LANGUAGE_CHANGED[next] || `Language changed to ${descriptor.name}.`;
  }
  document.dispatchEvent(new CustomEvent('openclank:languagechange', { detail: { locale: next } }));
  return next;
}

function browserLocale() {
  const aliasFor = value => {
    const exact = registry.aliases?.[value];
    if (exact) return exact;
    const wanted = String(value || '').toLowerCase();
    const match = Object.entries(registry.aliases || {}).find(([key]) => key.toLowerCase() === wanted);
    return match?.[1];
  };
  for (const requested of navigator.languages || [navigator.language]) {
    if (!requested) continue;
    if (registry.do_not_auto_map.some(blocked => requested.toLowerCase().startsWith(blocked.toLowerCase()))) continue;
    // Keep a requested script when falling back from a regional tag (zh-Hant-TW).
    let tag = requested;
    while (tag) {
      const id = Object.keys(registry.locales).find(key => key.toLowerCase() === tag.toLowerCase()) || aliasFor(tag);
      if (id) return id;
      const separator = tag.lastIndexOf('-');
      if (separator < 0) break;
      tag = tag.slice(0, separator);
    }
  }
  return 'en';
}

function offerLocale(candidate) {
  if (!registry?.locales[candidate] || candidate === 'en' || storedValue(`${STORAGE_KEY}.prompted.${candidate}`)) return;
  // An offer that cannot be remembered would return on every load: skip it.
  if (!storeValue(`${STORAGE_KEY}.prompted.${candidate}`, '1')) return;
  if (!document.getElementById('i18n-offer-style')) {
    const style = document.createElement('style');
    style.id = 'i18n-offer-style';
    style.textContent = '.i18n-offer{position:fixed;inset:0;z-index:var(--i18n-offer-z,100000);display:grid;place-items:center;padding:20px;background:#0009}.i18n-offer-card{width:min(420px,100%);box-sizing:border-box;padding:22px;border:1px solid #666;border-radius:14px;background:#181818;color:#f5f5f5;box-shadow:0 18px 60px #0006}.i18n-offer-card p{margin:0 0 18px;font:16px/1.5 system-ui,sans-serif}.i18n-offer-card div{display:flex;justify-content:flex-end;gap:9px}.i18n-offer-card button{min-height:38px;padding:7px 14px;border:1px solid #666;border-radius:8px;background:transparent;color:inherit;cursor:pointer}.i18n-offer-card button[data-accept]{background:#b83232;border-color:#b83232;color:#fff}.i18n-offer-card button:focus-visible{outline:2px solid #e55;outline-offset:2px}';
    document.head.appendChild(style);
  }
  const [message, acceptLabel, declineLabel] = PROMPTS[candidate] || [
    `Switch the interface to ${registry.locales[candidate].name || candidate}?`, 'Switch', 'Not now',
  ];
  const modal = document.createElement('div');
  modal.className = 'i18n-offer';
  modal.dir = registry.locales[candidate].dir;
  modal.lang = candidate;
  modal.innerHTML = `<div class="i18n-offer-card" role="dialog" aria-modal="true" aria-labelledby="i18n-offer-title"><p id="i18n-offer-title"></p><div><button type="button" data-accept></button><button type="button" data-decline></button></div></div>`;
  modal.querySelector('p').textContent = message;
  modal.querySelector('[data-accept]').textContent = acceptLabel;
  modal.querySelector('[data-decline]').textContent = declineLabel;
  const priorFocus = document.activeElement;
  const close = () => { modal.remove(); priorFocus?.focus?.(); };
  modal.querySelector('[data-accept]').addEventListener('click', async () => { await setLocale(candidate); close(); });
  modal.querySelector('[data-decline]').addEventListener('click', close);
  modal.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key !== 'Tab') return;
    const buttons = [...modal.querySelectorAll('button')];
    const index = buttons.indexOf(document.activeElement);
    const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
    event.preventDefault();
    buttons[next].focus();
  });
  document.body.appendChild(modal);
  modal.querySelector('[data-accept]').focus();
}

async function init() {
  [registry, english] = await Promise.all([fetchJson('registry'), fetchJson('en')]);
  const released = new Set(registry.released_locales || ['en']);
  registry.locales = Object.fromEntries(Object.entries(registry.locales).filter(([id]) => released.has(id)));
  registry.aliases = Object.fromEntries(Object.entries(registry.aliases || {}).filter(([, id]) => released.has(id)));
  document.addEventListener('change', event => {
    if (event.target.matches('[data-language-select]')) {
      setLocale(event.target.value).catch(error => {
        console.error('[i18n]', error);
        syncLanguageControls();
      });
    }
  });
  window.addEventListener('storage', event => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try { if (event.storageArea !== localStorage) return; } catch (_) { return; }
    const next = storedValue(STORAGE_KEY) || 'en';
    setLocale(next, { persist: false }).catch(error => console.error('[i18n]', error));
  });
  const saved = storedValue(STORAGE_KEY);
  await setLocale(saved && registry.locales[saved] ? saved : 'en', { persist: false });
  window.alert = message => nativeDialogs.alert(translateValue(message));
  window.confirm = message => nativeDialogs.confirm(translateValue(message));
  window.prompt = (message, defaultValue) => nativeDialogs.prompt(translateValue(message), defaultValue);
  observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'characterData') {
        if (rendered.get(record.target) !== record.target.nodeValue) queueTranslation(record.target);
      } else if (record.type === 'attributes') {
        const attr = record.attributeName;
        if (attr === 'data-i18n-key') queueTranslation(record.target);
        else if (renderedAttrs.get(record.target)?.[attr] !== record.target.getAttribute(attr)) translateElement(record.target);
      } else {
        record.addedNodes.forEach(queueTranslation);
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: [...ATTRIBUTES, 'label', 'data-i18n-key'] });
  if (!saved) offerLocale(browserLocale());
}

const ready = init().catch(error => console.error('[i18n]', error));
function catalogMessage(key, parameters = {}) {
  const target = catalog[key] ?? english[key] ?? key;
  const suffixes = target === english[key] ? [] : registry?.plural_suffix_slots?.[key] || [];
  return String(target).replace(/\{([A-Za-z_][A-Za-z0-9_]*|\d+)\}/g, (placeholder, name) => {
    // Translated count phrases own their grammar. Only consume English
    // inflections proven by the source expression, never data supplied by users.
    if (suffixes.includes(Number(name))) return '';
    return Object.hasOwn(parameters, name) ? String(parameters[name]) : placeholder;
  });
}
window.openClankI18n = {
  ready,
  get locale() { return locale; },
  get locales() { return registry?.locales || {}; },
  setLocale,
  officialArticleTranslation,
  translateTree,
  t(value) { return translateValue(value); },
  key: catalogMessage,
  plural(count, forms) { const category = new Intl.PluralRules(locale).select(count); return forms[category] ?? forms.other; },
  formatNumber(value, options) { return new Intl.NumberFormat(locale, options).format(value); },
  formatDate(value, options) { return new Intl.DateTimeFormat(locale, options).format(value); },
  formatRelative(value, unit, options) { return new Intl.RelativeTimeFormat(locale, options).format(value, unit); },
  formatList(values, options) { return new Intl.ListFormat(locale, options).format(values); },
  compare(left, right, options) { return new Intl.Collator(locale, options).compare(left, right); },
};
