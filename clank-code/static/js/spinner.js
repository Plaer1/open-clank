// static/js/spinner.js

/**
 * ASCII Spinner Module for AI thinking/processing status
 *
 * One loop for every animation kind, on the window's frame clock. A spinner
 * does frame or timer work only while it is running, its document is visible
 * and its element is on screen; one shared IntersectionObserver reports the
 * last. A spinner whose element was removed without stop() therefore goes
 * idle and can be collected.
 */

import { frameTask } from './frameTask.js';
import { MAX_FRAME_STEP_MS } from './graphics/scene-owner.js';

const spinnersByElement = new WeakMap();
let onScreenObserver = null;
function watchOnScreen(spinner) {
  if (typeof IntersectionObserver === 'undefined') { spinner._onScreen = true; return; }
  onScreenObserver ||= new IntersectionObserver((entries) => {
    for (const entry of entries) spinnersByElement.get(entry.target)?._setOnScreen(entry.isIntersecting);
  });
  spinnersByElement.set(spinner.element, spinner);
  onScreenObserver.observe(spinner.element);
}

class Spinner {
  constructor(message = "AI is processing", style = "right", animation = "spinner") {
    // Different animation frames
    this.animations = {
      spinner: ['|', '/', '-', '\\'],
      wave: ['▁▂▃', '▂▃▄', '▃▄▅', '▄▅▆', '▅▆▅', '▆▅▄', '▅▄▃', '▄▃▂', '▃▂▁']
    };

    this.animation = animation;
    this.frames = this.animations[animation] || this.animations.spinner;
    this.message = message;
    this.style = style; // "left", "right", or "clean"
    this.isRunning = false;
    this.currentFrame = 0;
    this.element = null;
    this._task = null;
    this._onScreen = false;
    this._speed = 150;
    this._textStartedAt = 0;
  }

  _setOnScreen(onScreen) {
    if (this._onScreen === onScreen) return;
    this._onScreen = onScreen;
    if (onScreen && this.isRunning) {
      this._wavePrev = performance.now();
      this._task.request();
    }
  }

  // One frame of whichever animation this spinner uses; asks for the next.
  _frame(time) {
    if (!this.isRunning || !this._onScreen) return;
    if (this.animation === 'sinewave') {
      this._drawSineWave(time);
      this._task.request();
    } else if (this.animation === 'whirlpool') {
      this._drawWhirlpool(time);
      this._task.request();
    } else {
      // The frame shown is a function of elapsed time; the clock sleeps on
      // its timer until the next change instead of polling every frame.
      const index = Math.max(0, Math.floor((time - this._textStartedAt) / this._speed));
      if (index !== this.currentFrame) { this.currentFrame = index; this.updateDisplay(); }
      this._task.request(this._textStartedAt + (index + 1) * this._speed);
    }
  }

  /**
   * Create and return the spinner HTML element
   */
  createElement() {
    const element = this._createElement();
    // start() before createElement(): the loop begins once there is an element.
    if (this.isRunning) watchOnScreen(this);
    return element;
  }

  _createElement() {
    if (this.animation === 'sinewave') {
      return this._createSineWaveElement();
    }
    if (this.animation === 'whirlpool') {
      return this._createWhirlpoolElement();
    }
    const span = document.createElement('span');
    span.className = 'ai-spinner';
    span.style.cssText = 'font-family: monospace; white-space: pre;';
    this.element = span;
    this.updateDisplay();
    return span;
  }

  _createSineWaveElement() {
    const wrapper = document.createElement('span');
    wrapper.className = 'ai-spinner ai-spinner-sinewave';
    wrapper.style.cssText = 'font-family: monospace; white-space: pre; display: inline-flex; align-items: center; gap: 6px;';

    const canvas = document.createElement('canvas');
    canvas.width = 50;
    canvas.height = 18;
    canvas.style.cssText = 'display: inline-block; vertical-align: middle;';

    const msgSpan = document.createElement('span');
    msgSpan.textContent = this.message;
    this._msgSpan = msgSpan;

    if (this.style === 'left') {
      wrapper.appendChild(canvas);
      wrapper.appendChild(msgSpan);
    } else if (this.style === 'right') {
      wrapper.appendChild(msgSpan);
      wrapper.appendChild(canvas);
    } else {
      wrapper.appendChild(msgSpan);
    }

    this._canvas = canvas;
    this._ctx = canvas.getContext('2d');
    this._waveT = 0;
    this._wavePrev = performance.now();
    this.element = wrapper;
    return wrapper;
  }

  _drawSineWave(now = performance.now()) {
    const ctx = this._ctx;
    const W = this._canvas.width;
    const H = this._canvas.height;
    const midY = H / 2;
    const AMP = 7;
    const CYCLES = 2.5;
    const PAD = 3;
    const trackW = W - 2 * PAD;
    const BASE_SPEED = 0.44;
    const MIN_SPEED = 0.4;
    const MAX_SPEED = 2.5;

    // Clamped like every scene step, so a pause does not fling the wave forward.
    const dt = Math.min(MAX_FRAME_STEP_MS, Math.max(0, now - this._wavePrev)) / 1000;
    this._wavePrev = now;

    const dotPhase = 0.5 * CYCLES * 2 * Math.PI + this._waveT;
    const norm = (1 + Math.sin(dotPhase)) / 2;
    const speedMul = MIN_SPEED + (MAX_SPEED - MIN_SPEED) * Math.pow(norm, 1.3);
    this._waveT += dt * BASE_SPEED * speedMul * CYCLES * 2 * Math.PI;

    ctx.clearRect(0, 0, W, H);

    // wave line
    ctx.beginPath();
    for (let i = 0; i <= 80; i++) {
      const frac = i / 80;
      const x = PAD + frac * trackW;
      const phase = frac * CYCLES * 2 * Math.PI + this._waveT;
      const y = midY + Math.sin(phase) * AMP;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(156, 222, 242, 0.5)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // dot
    const cx = W / 2;
    const cPhase = 0.5 * CYCLES * 2 * Math.PI + this._waveT;
    const cy = midY + Math.sin(cPhase) * AMP;
    ctx.beginPath();
    ctx.arc(cx, cy, 1.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(156, 222, 242, 0.9)';
    ctx.fill();
  }

  _createWhirlpoolElement() {
    const wrapper = document.createElement('span');
    wrapper.className = 'ai-spinner ai-spinner-whirlpool';
    wrapper.style.cssText = 'font-family: monospace; white-space: pre; display: inline-flex; align-items: center; gap: 6px;';

    const size = this._wpSize || 18;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    canvas.style.cssText = 'display: inline-block; vertical-align: middle;';

    const msgSpan = document.createElement('span');
    msgSpan.textContent = this.message;
    this._msgSpan = msgSpan;

    if (this.style === 'left') {
      wrapper.appendChild(canvas);
      wrapper.appendChild(msgSpan);
    } else if (this.style === 'right') {
      wrapper.appendChild(msgSpan);
      wrapper.appendChild(canvas);
    } else {
      wrapper.appendChild(canvas);
    }

    this._wpCanvas = canvas;
    this._wpCtx = canvas.getContext('2d');
    this._wpStartedAt = null;
    this.element = wrapper;
    return wrapper;
  }

  _drawWhirlpool(now = performance.now()) {
    const ctx = this._wpCtx;
    const W = this._wpCanvas.width;
    const H = this._wpCanvas.height;
    const cx = W / 2, cy = H / 2;
    const maxR = Math.min(W, H) / 2 - 1;
    const lw = W > 30 ? 3 : W > 20 ? 2 : 1.5;
    const TOTAL_TURNS = 2.7;
    const STEPS = 84;
    const LOOP_MS = 1100;
    if (!this._wpStartedAt) this._wpStartedAt = now;
    const loop = ((Math.max(0, now - this._wpStartedAt)) % LOOP_MS) / LOOP_MS;
    const rot = loop * Math.PI * 2;

    // Colors from CSS vars — read ONCE and cache. Calling getComputedStyle every
    // frame forces a full style recalc per frame, which janks/freezes the canvas
    // animation badly when it's painting over a heavy photo. (Theme changes are
    // rare; the spinner is short-lived, so a stale cache is fine.)
    if (!this._wpColors) {
      const s = getComputedStyle(document.documentElement);
      this._wpColors = {
        fg: s.getPropertyValue('--red').trim() || s.getPropertyValue('--fg').trim() || '#9cdef2',
        track: s.getPropertyValue('--border').trim() || '#355a66',
      };
    }
    const fg = this._wpColors.fg;
    const track = this._wpColors.track;

    function spiralPoint(frac) {
      const eased = Math.pow(frac, 0.82);
      const r = maxR * eased;
      const angle = frac * TOTAL_TURNS * Math.PI * 2 + rot;
      return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
    }

    ctx.clearRect(0, 0, W, H);

    // track ring
    ctx.beginPath();
    ctx.arc(cx, cy, maxR - lw / 2, 0, Math.PI * 2);
    ctx.strokeStyle = track;
    ctx.lineWidth = lw;
    ctx.globalAlpha = 0.35;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Rotating a single continuous spiral keeps the loop seamless: the start
    // and end frames are the same shape, just one full turn apart.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 1; i <= STEPS; i++) {
      const a = (i - 1) / STEPS;
      const b = i / STEPS;
      const p0 = spiralPoint(a);
      const p1 = spiralPoint(b);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.strokeStyle = fg;
      ctx.lineWidth = lw * (0.52 + b * 0.32);
      ctx.globalAlpha = 0.12 + Math.pow(b, 1.8) * 0.72;
      ctx.stroke();
    }

    const head = spiralPoint(1);
    ctx.beginPath();
    ctx.arc(head.x, head.y, Math.max(1.05, lw * 0.48), 0, Math.PI * 2);
    ctx.fillStyle = fg;
    ctx.globalAlpha = 0.9;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  /**
   * Update the spinner display
   */
  updateDisplay() {
    if (!this.element) return;

    const frame = this.frames[this.currentFrame % this.frames.length];

    let display = '';
    if (this.style === "left") {
      display = `${frame} ${this.message}`;
    } else if (this.style === "right") {
      display = `${this.message} ${frame}`;
    } else { // clean
      display = this.message;
    }

    this.element.innerHTML = display;
  }

  /**
   * Start the spinner animation
   */
  start(speed = 150) {
    if (this.isRunning) return;
    this.isRunning = true;
    this._task ||= frameTask((time) => this._frame(time));
    const now = performance.now();
    // Draw the first frame at once: start() runs before the caller inserts
    // the element, and the loop itself waits until the element is on screen.
    if (this.animation === 'sinewave') {
      this._wavePrev = now;
      if (this._ctx) this._drawSineWave(now);
    } else if (this.animation === 'whirlpool') {
      this._wpStartedAt = now;
      if (this._wpCtx) this._drawWhirlpool(now);
    } else {
      this._speed = speed > 0 ? speed : 150;
      this._textStartedAt = now;
      this.currentFrame = 0;
      this.updateDisplay();
    }
    if (this.element) watchOnScreen(this);
    if (this._onScreen) this._task.request();
  }

  /**
   * Stop the spinner
   */
  stop() {
    this.isRunning = false;
    this._task?.cancel();
    this._onScreen = false;
    if (this.element && onScreenObserver) onScreenObserver.unobserve(this.element);
  }

  /**
   * Update the message while spinner is running
   */
  updateMessage(newMessage) {
    this.message = newMessage;
    if ((this.animation === 'sinewave' || this.animation === 'whirlpool') && this._msgSpan) {
      this._msgSpan.textContent = newMessage;
    } else {
      this.updateDisplay();
    }
  }

  /**
   * Update the spinner label text
   */
  updateLabel(newMessage) {
    this.message = newMessage;
    if (this._msgSpan) {
      this._msgSpan.textContent = newMessage;
    } else {
      this.updateDisplay();
    }
  }

  /**
   * Destroy the spinner and clean up
   */
  destroy() {
    this.stop();
    if (this.element && this.element.parentNode) {
      this.element.parentNode.removeChild(this.element);
    }
    this.element = null;
  }
}

// A response may mount several spinners. Only the animation frames advance.
export function chatCaptionIndex() {
    return Math.floor(Math.random() * 34);
}
class ChatSpinner extends Spinner {
    _createElement() {
        const el = super._createElement();
        el.style.cssText += 'white-space:pre-wrap;display:inline-block;max-width:100%;overflow-wrap:anywhere;';
        el.tabIndex = 0;
        el.setAttribute('role', 'img');
        const refresh = () => this.updateDisplay();
        // A shorter status must not move the hover target out from under the pointer.
        el.addEventListener('pointerenter', event => {
            if (event.pointerType === 'touch') return;
            el.style.minWidth = 'min(100%, ' + el.offsetWidth + 'px)';
            el.style.minHeight = el.offsetHeight + 'px';
            this.hovered = true;
            refresh();
        });
        el.addEventListener('pointerleave', () => {
            el.style.minWidth = el.style.minHeight = '';
            this.hovered = false;
            refresh();
        });
        el.addEventListener('focus', refresh);
        el.addEventListener('blur', () => { this.touchDetails = false; refresh(); });
        el.addEventListener('pointerup', event => {
            if (event.pointerType === 'touch') {
                this.touchDetails = !this.touchDetails;
                refresh();
            }
        });
        return el;
    }

    showError(message) {
        this.error = message;
        this.updateDisplay();
    }

    updateMessage(message) {
        this.error = null;
        super.updateMessage(message);
    }

    updateDisplay() {
        const el = this.element;
        if (!el) return;
        const strings = window.openClankI18n;
        if (this.phrase == null && strings) {
            const key = 'chat.waiting.' + String(this.index + 1).padStart(2, '0');
            const phrase = strings.key(key);
            this.phrase = phrase && phrase !== key ? phrase : '';
        }
        const raw = this.error || this.message;
        const status = strings?.t(raw) || raw;
        if (el.title !== status) {
            el.title = status;
            el.setAttribute('aria-label', status);
        }
        const details = this.hovered || this.touchDetails || el.matches(':focus-visible');
        const label = this.error || details ? status : this.phrase || status;
        el.textContent = label + ' ' + this.frames[this.currentFrame % this.frames.length];
    }
}

export function createChat(message, style = "right", animation = "wave", index = chatCaptionIndex()) {
    const spinner = new ChatSpinner(message, style, animation);
    spinner.index = index;
    return spinner;
}

/**
 * Create a new spinner instance
 */
export function create(message, style = "right", animation = "wave") {
  return new Spinner(message, style, animation);
}

/**
 * Create a standalone whirlpool circle spinner (replaces CSS .spinner)
 * Returns { element, start(), stop(), destroy() }
 */
export function createWhirlpool(size = 24) {
  const sp = new Spinner('', 'clean', 'whirlpool');
  sp._wpSize = size;
  const el = sp.createElement();
  // wrap in a div matching .spinner layout
  const wrap = document.createElement('div');
  wrap.className = 'spinner-whirlpool';
  wrap.style.cssText = `width:${size}px;height:${size}px;margin:8px auto;`;
  wrap.appendChild(el);
  sp.start();
  return { element: wrap, stop: () => sp.stop(), destroy: () => sp.destroy() };
}

/**
 * A consistent inline loading row for list/library empty-states: a label plus
 * the whirlpool spinner. Returns a detached element; the spinner goes idle
 * once the element leaves the DOM (see watchOnScreen), so callers can just
 * replace it with results — no manual cleanup needed.
 */
export function createLoadingRow(text = 'Loading…', size = 16) {
  const sp = new Spinner('', 'clean', 'whirlpool');
  sp._wpSize = size;
  const canvas = sp.createElement();
  const row = document.createElement('div');
  row.className = 'lib-loading-row';
  const label = document.createElement('span');
  label.textContent = text;
  row.appendChild(label);
  row.appendChild(canvas);
  sp.start();
  return row;
}

export { Spinner };

const spinnerModule = { create, createChat, chatCaptionIndex, createWhirlpool, createLoadingRow, Spinner };
export default spinnerModule;
