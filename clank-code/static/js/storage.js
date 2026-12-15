// static/js/storage.js
// Centralized localStorage access with key constants and JSON parse safety

import { STORAGE_KEYS, AREAS, describeKey } from './storageKeys.js';

// ── Key constants ──
// Declared once in storageKeys.js; KEYS is the view of the rows that carry an id.
export const KEYS = Object.freeze(Object.fromEntries(
  STORAGE_KEYS.filter((row) => row[7]).map((row) => [row[7], row[0]]),
));

/**
 * Safely get and parse a JSON value from localStorage.
 * Returns fallback on any error.
 */
export function getJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback !== undefined ? fallback : null;
    return JSON.parse(raw);
  } catch (e) {
    console.warn('[Storage] Failed to parse key "' + key + '":', e.message);
    return fallback !== undefined ? fallback : null;
  }
}

/**
 * Set a JSON-serialized value in localStorage.
 */
export function setJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    console.warn('[Storage] Failed to set key "' + key + '":', e.message);
    return false;
  }
}

/**
 * Get a raw string value from localStorage.
 */
export function get(key, fallback) {
  try {
    const val = localStorage.getItem(key);
    return val !== null ? val : (fallback !== undefined ? fallback : null);
  } catch (e) {
    return fallback !== undefined ? fallback : null;
  }
}

/**
 * Set a raw string value in localStorage.
 */
export function set(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e) {
    console.warn('[Storage] Failed to set key "' + key + '":', e.message);
    return false;
  }
}

/**
 * Remove a key from localStorage.
 */
export function remove(key) {
  try {
    localStorage.removeItem(key);
  } catch (e) {
    // Ignore removal errors
  }
}

/**
 * What this browser holds, against the registry: one row per stored key with
 * its size in UTF-16 bytes and its declaration (null when unregistered).
 */
export function inventory() {
  const rows = [];
  for (const [area, name] of Object.entries(AREAS)) {
    try {
      const store = globalThis[name];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key === null) continue;
        rows.push({ key, area, bytes: 2 * (key.length + (store.getItem(key) || '').length), declared: describeKey(key, area) });
      }
    } catch (e) { /* storage unavailable: nothing is held */ }
  }
  return rows;
}

// ── Toggle state helpers ──

export function loadToggleState() {
  const state = getJSON(KEYS.TOGGLES, {});
  if (Object.prototype.hasOwnProperty.call(state, 'mode')) {
    delete state.mode;
    setJSON(KEYS.TOGGLES, state);
  }
  return { ...state, mode: 'agent' };
}

export function saveToggleState(state) {
  const durable = { ...(state || {}) };
  delete durable.mode;
  setJSON(KEYS.TOGGLES, durable);
}

export function getToggle(name, fallback) {
  const state = loadToggleState();
  return state[name] !== undefined ? state[name] : (fallback !== undefined ? fallback : false);
}

export function setToggle(name, value) {
  const state = loadToggleState();
  state[name] = value;
  saveToggleState(state);
}

const Storage = {
  KEYS,
  inventory,
  getJSON,
  setJSON,
  get,
  set,
  remove,
  loadToggleState,
  saveToggleState,
  getToggle,
  setToggle
};

export default Storage;
