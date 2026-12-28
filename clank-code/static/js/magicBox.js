import { actions, privateChat, remoteActions, scope, t } from './magicBoxActions.js';
import ui from './ui.js';
import { uiIcon } from './uiIcons.js';

const dialog = document.getElementById('search-overlay');
const input = dialog.querySelector('#search-input');
const list = dialog.querySelector('#search-results');
const preview = dialog.querySelector('.magic-preview');
const status = dialog.querySelector('[role=status]');
const scopes = { '':'All', '>':'Commands', '@':'Chats', '#':'Files', '?':'Help', '!':'Workspaces', ':':'Themes', '~':'Models' };
const icons = { Commands:'sliders', Chats:'chat', Files:'folder', Help:'help', Settings:'settings', Apps:'magic-box',
  Tabs:'document', Windows:'computer', Themes:'hue', Models:'agents', Workspaces:'folder', Calculator:'add' };
const recent = []; // Only action IDs. Never retain typed queries, paths, previews or transcripts.
let current;
export function clearHistory() { recent.length = 0; }

function node(tag, text) {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  return result;
}

function score(text, query) {
  if (!query) return 1;
  const title = text.toLowerCase();
  if (title === query) return 1000;
  if (title.startsWith(query)) return 800;
  if (title.includes(query)) return 600;
  let cursor = 0;
  for (const character of query) {
    const next = title.indexOf(character,cursor);
    if (next < 0) return 0;
    cursor = next + 1;
  }
  return cursor > query.length * 3 + 5 ? 0 : Math.max(1,300 - cursor);
}

// Decimal arithmetic only. No expression compiler or dynamic evaluation.
function calculate(source) {
  if (source.length > 128 || !/[+*/-]/.test(source)) return;
  const tokens = source.match(/\d*\.?\d+|\S/g) || [];
  let i = 0;
  function value() {
    if (tokens[i] === '-') { i++; return -value(); }
    if (tokens[i] === '(') { i++; const number = sum(); return tokens[i++] === ')' ? number : NaN; }
    return Number(tokens[i++]);
  }
  function product() {
    let number = value();
    while (['*','/'].includes(tokens[i])) number = tokens[i++] === '*' ? number * value() : number / value();
    return number;
  }
  function sum() {
    let number = product();
    while (['+','-'].includes(tokens[i])) number = tokens[i++] === '+' ? number + product() : number - product();
    return number;
  }
  const result = sum();
  if (Number.isFinite(result) && i === tokens.length) return String(Number(result.toPrecision(14)));
}

export function close() {
  if (!current) return;
  const {origin,controller,requests,timer} = current;
  current = null;
  clearTimeout(timer);
  controller.abort();
  requests?.abort();
  input.setAttribute('aria-expanded','false');
  input.removeAttribute('aria-activedescendant');
  input.value = '';
  list.replaceChildren();
  preview.replaceChildren();
  status.textContent = '';
  dialog.close();
  if (origin?.isConnected) origin.focus?.({preventScroll:true});
}

export function open(base, initial, origin) {
  if (current) return;
  const state = current = { origin, controller:new AbortController(), identity:scope(), selected:0, rows:[] };
  const {signal} = state.controller;
  function valid() {
    if (current !== state) return false;
    if (scope() === state.identity) return true;
    close();
    return false;
  }
  function change(prefix, keepQuery = false) {
    const query = keepQuery ? input.value.trimStart().slice(state.prefix.length).trim() : '';
    input.value = (prefix ? prefix + ' ' : '') + query;
    input.focus();
    refresh();
  }
  function select(index) {
    if (!state.rows.length) return;
    list.children[state.selected]?.setAttribute('aria-selected','false');
    state.selected = (index + state.rows.length) % state.rows.length;
    const active = list.children[state.selected];
    active.setAttribute('aria-selected','true');
    active.scrollIntoView({block:'nearest'});
    input.setAttribute('aria-activedescendant',active.id);
    const row = state.rows[state.selected];
    preview.replaceChildren(node('small',t(row.kind)),node('strong',row.label),
      node('p',t(row.disabled || '') || row.detail || ''),node('kbd',row.hint));
  }
  async function run(index) {
    if (!valid()) return;
    const row = state.rows[index];
    if (!row) return;
    if (row.disabled) { status.textContent = t(row.disabled); return; }
    if (row.arguments) { change(row.arguments); return; }
    const remember = !privateChat() && row.remember;
    close();
    try {
      await row.run();
      if (remember && state.identity === scope()) {
        const old = recent.indexOf(row.id);
        if (old >= 0) recent.splice(old,1);
        recent.unshift(row.id);
        recent.length = Math.min(recent.length,8);
      }
    } catch (error) { ui.showError(error.message); }
  }
  function draw(keepSelection = false) {
    const selectedId = keepSelection && state.rows[state.selected]?.id;
    const {query, prefix} = state;
    const history = privateChat() ? [] : recent;
    const result = [];
    for (const row of state.catalog.concat(state.workspaces)) {
      if (prefix === '>' ? !['Apps','Windows','Settings','Commands','Tabs'].includes(row.kind) :
          prefix && scopes[prefix] !== row.kind) continue;
      if (!prefix && !query && !['Windows','Tabs','Apps','Commands','Help'].includes(row.kind) && !history.includes(row.id)) continue;
      let rank = Math.max(score(row.label,query),score(row.aliases || '',query) * .8,
        score(t(row.kind),query) * .6);
      if (!rank) continue;
      const recency = history.indexOf(row.id);
      if (!query && recency >= 0) rank += 100 - recency;
      if (!query && row.hint === t('Running')) rank += 10;
      result.push({row,rank:row.disabled ? rank * .5 : rank});
    }
    const local = result.sort((a,b) => b.rank - a.rank).map(item => item.row);
    const suggestions = local.splice(0,8);
    if (!prefix) {
      const answer = calculate(query);
      if (answer != null) suggestions.unshift({id:'calculator',kind:'Calculator', label:answer, detail:query,
        hint:t('Copy'),run:() => navigator.clipboard.writeText(answer)});
    }
    state.rows = [...suggestions,...state.messages,...state.files,...local].slice(0,80);
    list.replaceChildren();
    preview.replaceChildren();
    input.removeAttribute('aria-activedescendant');
    state.rows.forEach((row,index) => {
      const item = node('div');
      item.id = 'magic-option-' + index;
      item.dataset.index = String(index);
      item.setAttribute('role','option');
      item.setAttribute('aria-selected','false');
      if (row.disabled) item.setAttribute('aria-disabled','true');
      const glyph = node('span');
      glyph.innerHTML = uiIcon(icons[row.kind],16);
      const copy = node('div');
      copy.dataset.i18nSkip = '';
      copy.append(node('span',row.label));
      if (row.detail || row.disabled) copy.append(node('small',t(row.disabled || '') || row.detail));
      item.append(glyph,copy,node('small',row.hint || t(row.kind)));
      list.append(item);
    });
    if (state.rows.length) select(Math.max(0,state.rows.findIndex(row => row.id === selectedId)));
    else list.append(node('p',state.pending ? t('Searching…') : t('No results found')));
    status.textContent = state.errors.join(' · ') || (state.pending ? t('Searching…') : t('Results') + ' · ' + state.rows.length);
  }
  function refresh() {
    if (!valid()) return;
    state.requests?.abort();
    clearTimeout(state.timer);
    state.requests = new AbortController();
    const request = state.requests.signal;
    const raw = input.value.trimStart();
    const prefix = Object.hasOwn(scopes,raw[0]) ? raw[0] : '';
    const query = raw.slice(prefix.length).trim();
    Object.assign(state,{prefix,query:query.toLowerCase(),messages:[],files:[],workspaces:[],errors:[],pending:0});
    for (const button of dialog.querySelectorAll('[data-prefix]')) button.setAttribute('aria-pressed',String(button.dataset.prefix === prefix));
    const providers = [];
    if (!privateChat() && query.length <= 256 && (prefix || !calculate(query))) {
      if (query && (!prefix || prefix === '@')) providers.push(['Chats','messages']);
      if (query && (!prefix || prefix === '#')) providers.push(['Files','files']);
      if (prefix === '!' || (!prefix && query)) providers.push(['Workspaces','workspaces']);
    }
    state.pending = providers.length;
    draw();
    if (!providers.length) return;
    state.timer = setTimeout(() => {
      for (const [kind,key] of providers) {
        remoteActions(kind,query,base,request).then(items => {
          if (!request.aborted && valid()) state[key] = items;
        }).catch(error => {
          if (!request.aborted && valid()) state.errors.push(t(kind) + ' · ' + error.message);
        }).finally(() => {
          if (!request.aborted && valid()) { state.pending--; draw(true); }
        });
      }
    },225);
  }

  try { state.catalog = actions(origin,change); }
  catch (error) { close(); throw error; }
  const buttons = dialog.querySelector('.magic-scopes');
  buttons.replaceChildren();
  for (const [prefix,label] of Object.entries(scopes)) {
    if (privateChat() && ['@','#','!'].includes(prefix)) continue;
    const button = node('button');
    button.type = 'button';
    button.dataset.prefix = prefix;
    if (prefix) button.append(node('kbd',prefix));
    button.append(t(label));
    button.addEventListener('click',() => change(prefix, true),{signal});
    buttons.append(button);
  }
  dialog.querySelector('.magic-hint').textContent = t('↑ ↓ Select · Tab Scope · Enter Open · Esc Close');
  dialog.querySelector('[data-magic-close]').onclick = close;
  dialog.addEventListener('cancel',event => { event.preventDefault(); close(); },{signal});
  dialog.addEventListener('click',event => {
    event.stopPropagation();
    if (event.target === dialog) close();
    const item = event.target.closest('[role=option]');
    if (item) run(Number(item.dataset.index));
  },{signal});
  list.addEventListener('pointermove',event => {
    const item = event.target.closest('[role=option]');
    if (event.pointerType === 'mouse' && item && Number(item.dataset.index) !== state.selected) select(Number(item.dataset.index));
  },{signal});
  input.addEventListener('input',event => { if (!event.isComposing) refresh(); },{signal});
  input.addEventListener('compositionend',refresh,{signal});
  window.addEventListener('keydown',event => {
    if (!valid()) return;
    if (event.isComposing || event.keyCode === 229) { event.stopPropagation(); return; }
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); return; }
    if (event.target !== input || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Backspace' && state.prefix && !state.query) {
      event.preventDefault();
      change('');
      return;
    }
    if (!['Enter','ArrowUp','ArrowDown','Tab'].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Enter') { if (!event.repeat) run(state.selected); }
    else if (event.key === 'Tab') {
      const chips = [...buttons.children];
      const index = chips.findIndex(b => b.dataset.prefix === state.prefix);
      const chip = chips[(index + (event.shiftKey ? -1 : 1) + chips.length) % chips.length];
      change(chip.dataset.prefix, true);
      chip.scrollIntoView({block:'nearest',inline:'nearest'});
    } else select(state.selected + (event.key === 'ArrowUp' ? -1 : 1));
  },{signal,capture:true});
  for (const event of ['odysseus:session-selected','openclank:auth-context-changed']) document.addEventListener(event,close,{signal});
  document.getElementById('incognito-toggle')?.addEventListener('change',close,{signal});
  input.value = initial;
  input.setAttribute('aria-expanded','true');
  dialog.showModal();
  input.focus();
  refresh();
}
