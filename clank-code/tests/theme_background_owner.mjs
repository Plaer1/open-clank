import assert from 'node:assert/strict';
import test from 'node:test';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

test('reapplying a live background retains its canvas and animation owner', async () => {
  const page = `<!doctype html><body><main id="chat-container"></main>
    <script type="module">
      import { applyBgPattern } from '/static/js/theme.js';
      window.applyPattern = applyBgPattern;
    </script></body>`;
  const overrides = { '/static/js/ui.js': 'export default { showToast() {}, closeAllDropdowns() {} };' };
  await withCopalBrowser({ page, overrides }, async ({ evaluate, until }) => {
    await until(`typeof window.applyPattern === 'function' && document.body.classList.contains('theme-clanker-dark')`, 'theme startup');
    for (const pattern of ['clanker-kene-weave', 'clanker-emoji-drift', 'clanker-starfield']) {
      await evaluate(`window.applyPattern(${JSON.stringify(pattern)})`);
      const selector = JSON.stringify('#' + pattern + '-canvas');
      await until(`document.querySelector(${selector})?.isConnected && typeof window.__openClankBackgroundOwner === 'function'`, pattern);
      const result = await evaluate(`(() => {
        const canvas = document.querySelector(${selector});
        const owner = window.__openClankBackgroundOwner;
        const original = window.requestAnimationFrame;
        let scheduled = 0;
        window.requestAnimationFrame = function (cb) { scheduled++; return original.call(window, cb); };
        try {
          for (let i = 0; i < 10; i++) window.applyPattern(${JSON.stringify(pattern)});
          return {
            sameCanvas: document.querySelector(${selector}) === canvas,
            sameOwner: window.__openClankBackgroundOwner === owner,
            count: document.querySelectorAll(${selector}).length,
            scheduled
          };
        } finally { window.requestAnimationFrame = original; }
      })()`);
      assert.deepEqual(result, { sameCanvas: true, sameOwner: true, count: 1, scheduled: 0 }, pattern);
      await evaluate("window.applyPattern('none')");
      assert.equal(await evaluate(`document.querySelector(${selector}) === null && !window.__openClankBackgroundOwner`), true);
    }
  });
});

test('visible winter Buddy reserves one third of Emoji Drift for Santa Hat artwork', async () => {
  const page = `<!doctype html><body><main id="chat-container"></main><section id="buddy-settings"></section>
    <script type="module">
      import { applyBgPattern } from '/static/js/theme.js';
      import { mountBuddyAppearance } from '/static/js/interactiveBuddy.js';
      mountBuddyAppearance(document.querySelector('#buddy-settings'));
      window.applyPattern = applyBgPattern;
    </script></body>`;
  const overrides = { '/static/js/ui.js': 'export default { showToast() {}, closeAllDropdowns() {} };' };
  const santa = Array.from({ length: 174 }, (_, i) => `k:1f385_${(0x1f400 + i).toString(16)}`);
  const regular = Array.from({ length: 720 }, (_, i) => `k:1f346_${(0x1f400 + i).toString(16)}`);
  await withCopalBrowser({ page, overrides, request: (req, res) => {
    if (req.url === '/api/theme-emoji/google/catalog') {
      res.end('{"entries":[]}');
      return true;
    }
    if (req.url === '/api/theme-emoji/kitchen/catalog') {
      res.end([...santa, ...regular].join('\n'));
      return true;
    }
    return false;
  } }, async ({ evaluate, until }) => {
    const canvas = 'document.querySelector("#clanker-emoji-drift-canvas")';
    const pool = `${canvas}?.__backgroundScene?.themeEmojiAssetPool`;
    await until('typeof window.applyPattern === "function"');
    await evaluate(`(() => {
      localStorage.setItem('openclank-buddy:scope:test-account', '{"show":true,"look":"winter"}');
      localStorage.setItem('openclank-theme:scope:test-account', '{"name":"clanker-dark","bgPattern":"clanker-emoji-drift"}');
      document.dispatchEvent(new CustomEvent('openclank:auth-context-changed', {detail:{accountId:'test-account'}}));
      window.applyPattern('clanker-emoji-drift');
      window.driftCanvas = ${canvas};
    })()`);
    await until(`${pool}?.settings.endsWith(":winter")`);
    const assigned = await evaluate(`${pool}.entries.slice(0, 150)`);
    assert.equal(assigned.length, 150);
    for (const [index, id] of assigned.entries()) {
      assert.equal(id.startsWith('k:1f385_'), index % 3 === 1);
    }
    await evaluate(`(() => {
      const look = document.querySelector('[data-buddy-appearance] select');
      look.value = 'standard';
      look.dispatchEvent(new Event('change'));
    })()`);
    await until(`${pool}?.settings === "unified"`);
    assert.equal(await evaluate(`${canvas} === window.driftCanvas`), true);
  });
});

test('native and graphics-backed themes animate through window blur and pause in hidden tabs', async () => {
  const page = `<!doctype html><body><main id="chat-container"></main>
    <script type="module">
      import { applyBgPattern } from '/static/js/theme.js';
      window.applyPattern = applyBgPattern;
      window.sceneOwner = () => window.__openClankGraphicsSceneOwners?.values().next().value;
    </script></body>`;
  const overrides = { '/static/js/ui.js': 'export default { showToast() {}, closeAllDropdowns() {} };' };
  await withCopalBrowser({ page, overrides }, async ({ cdp, evaluate, until }) => {
    await until('typeof window.applyPattern === "function"');
    for (const pattern of ['clanker-kene-weave', 'clanker-matrix-rain', 'clanker-emoji-rain', 'clanker-emoji-drift']) {
      await evaluate(`window.applyPattern(${JSON.stringify(pattern)})`);
      await until('sceneOwner()?.frames >= 2');
      const frames = await evaluate(`(() => {
        window.originalOwner = sceneOwner();
        // Headless tabs cannot remain visible behind another desktop app.
        // Keep visibility real and reproduce just the unfocused window state.
        document.hasFocus = () => false;
        window.dispatchEvent(new FocusEvent('blur'));
        sceneOwner().invalidate();
        return sceneOwner().frames;
      })()`);
      await until(`sceneOwner() === originalOwner && sceneOwner().frames > ${frames}`);
      assert.deepEqual(await evaluate('[document.hidden, document.hasFocus(), sceneOwner().running]'),
        [false, false, true], pattern);
      await evaluate("delete document.hasFocus; window.dispatchEvent(new FocusEvent('focus'))");
    }

    const id = (await cdp('Target.getTargetInfo')).targetInfo.targetId;
    const other = await cdp('Target.createTarget', {url: 'about:blank'});
    try {
      await cdp('Target.activateTarget', {targetId: other.targetId});
      await until('document.hidden && !sceneOwner().running');
      const hiddenFrames = await evaluate('sceneOwner().frames');
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(await evaluate('sceneOwner().frames'), hiddenFrames);
      await evaluate("window.applyPattern('clanker-routefield'); sceneOwner().invalidate()");
      assert.deepEqual(await evaluate('[sceneOwner().frames, sceneOwner().running]'), [0, false]);
      await cdp('Target.activateTarget', {targetId: id});
      await until('sceneOwner().frames >= 2');
    } finally {
      await cdp('Target.closeTarget', {targetId: other.targetId});
    }
  });
});
