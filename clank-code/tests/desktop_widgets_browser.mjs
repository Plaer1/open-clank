import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

test('Buddy manages independently movable, account-scoped desktop widgets', async () => {
  const page = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/static/style.css">
<style>
body {margin:0;height:100vh}
#chat-container {position:absolute;inset:0 0 0 100px;margin:0}
.chat-top-bar {height:34px}
#chat-container .chat-input-bar {position:absolute;top:calc(100% - 100px);bottom:0;left:0;height:100px}
#ordinary {position:fixed;inset:35px 0 0 100px;z-index:400;pointer-events:auto}
</style>
<nav id="buddy-section"><button id="buddy-launcher">Buddy</button></nav>
<section id="buddy-settings"></section>
<main id="chat-container"><div class="chat-top-bar">Chat</div>
<div class="chat-input-bar"><button id="send">Send</button></div></main>
<div id="ordinary" class="modal hidden"></div><dialog id="prompt">Blocking prompt</dialog>
<script type="module">
import { mountDesktopWidgets } from '/static/js/desktopWidgets.js?v=buddy2';
import { bindBuddyLauncher, mountBuddyAppearance } from '/static/js/interactiveBuddy.js';
window.setOwner = accountId => document.dispatchEvent(new CustomEvent('openclank:auth-context-changed', {detail:{accountId}}));
mountDesktopWidgets();
bindBuddyLauncher([document.querySelector('#buddy-launcher')], async () => {});
mountBuddyAppearance(document.querySelector('#buddy-settings'));
setOwner('widget-a');
</script>`;
  let owner = 'widget-a';
  let notesRemoved = false;
  await withCopalBrowser({
    page,
    request(req, res) {
      if (req.url === '/api/auth/status') res.end(JSON.stringify({ account_id: owner }));
      else if (req.url === '/api/notes') res.end(JSON.stringify({ notes: notesRemoved ? [] : [
        { pinned: true, title: '<b>Private A</b>' }, { pinned: false, title: 'Unpinned A' },
      ] }));
      else return false;
      return true;
    },
  }, async ({ cdp, evaluate, until }) => {
    const box = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
    const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const control = name => click('[data-control="' + name + '"]');
    const notes = '[data-widget="notes"]';
    const clock = '[data-widget="clock"]';
    const grip = notes + ' .desktop-widget-grip';
    const buddy = '#buddy-settings .buddy-widget-launcher';
    const overlap = () => evaluate(`(() => {
      const rect = document.querySelector('${notes}').getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return hit.closest('${notes}, #ordinary, #prompt')?.id || hit.closest('${notes}')?.dataset.widget;
    })()`);
    const persisted = () => evaluate("JSON.parse(localStorage.getItem('openclank-desktop-widgets:scope:widget-a'))");
    await cdp('Emulation.setDeviceMetricsOverride', { width: 980, height: 730, deviceScaleFactor: 1, mobile: false });
    await until(`document.querySelector('${buddy}')?.disabled === false`);
    assert.equal(await evaluate("document.querySelector('.chat-top-bar button, .desktop-widgets-toggle, [aria-controls=desktop-widgets], #buddy-section .buddy-widget-launcher') === null && document.querySelector('.bound-buddy') === null"), true);
    await click(buddy);
    await control('notes-pin');
    await control('clock-pin');
    await control('close');
    await until(`document.querySelector('${notes}').innerText.includes('<b>Private A</b>')`);
    assert.equal(await evaluate(`document.querySelector('${notes}').innerText.includes('Unpinned') || !!document.querySelector('${notes} .desktop-widget-content b')`), false);

    const oldNotes = await box(notes);
    const oldClock = await box(clock);
    const start = await box(grip);
    const x = Math.round(start.left + start.width / 2);
    const y = Math.round(start.top + start.height / 2);
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 220, y: y + 120, button: 'left', buttons: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x - 220, y: y + 120, button: 'left', clickCount: 1 });
    const movedNotes = await box(notes);
    assert.equal(Math.round(movedNotes.left - oldNotes.left), -220);
    assert.equal(Math.round(movedNotes.top - oldNotes.top), 120);
    assert.deepEqual(await box(clock), oldClock);

    await evaluate(`document.querySelector('${grip}').focus()`);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
    const keyboardNotes = await box(notes);
    assert.equal(Math.round(keyboardNotes.left - movedNotes.left), -20);
    await cdp('Page.reload');
    await until(`document.querySelector('${notes}')?.innerText.includes('Private A')`);
    assert.deepEqual(await box(notes), keyboardNotes);

    await click('#buddy-launcher');
    await click('.bound-buddy-play');
    await click('.bound-buddy-actions button[aria-controls="desktop-widgets-manager"]');
    assert.equal(await evaluate("document.querySelector('#desktop-widgets-manager').open"), true);
    await control('notes-resize');
    assert.ok((await box(notes)).width > oldNotes.width);
    await control('close');

    await evaluate("document.querySelector('#ordinary').classList.remove('hidden'); window.dispatchEvent(new Event('odysseus:modal-opened'))");
    assert.equal(await overlap(), 'notes');
    await evaluate("document.querySelector('#prompt').showModal()");
    assert.equal(await overlap(), 'prompt');
    await evaluate("document.querySelector('#prompt').close(); document.querySelector('#ordinary').classList.add('hidden')");

    // Reach the edges beyond the chat, including over the rail and composer.
    for (const [endX, endY] of [[0,0],[979,0],[979,729],[0,729]]) {
      const handle = await box(grip);
      const point = { x: Math.round(handle.left + 20), y: Math.round(handle.top + 10) };
      await cdp('Input.dispatchMouseEvent', { type:'mousePressed', ...point, button:'left', buttons:1, clickCount:1 });
      await cdp('Input.dispatchMouseEvent', { type:'mouseMoved', x:endX, y:endY, button:'left', buttons:1 });
      await cdp('Input.dispatchMouseEvent', { type:'mouseReleased', x:endX, y:endY, button:'left', clickCount:1 });
      const edge = await box(notes);
      assert.equal(Math.round(endX ? edge.right : edge.left), endX ? 972 : 8);
      assert.equal(Math.round(endY ? edge.bottom : edge.top), endY ? 722 : 8);
    }
    await click(buddy);
    await control('notes-reset');
    await control('close');
    await cdp('Emulation.setDeviceMetricsOverride', { width: 350, height: 570, deviceScaleFactor: 1, mobile: false });
    await until(`document.querySelector('${notes}').getBoundingClientRect().right <= 350`);
    const send = await box('#send');
    assert.equal(await evaluate(`document.elementFromPoint(${send.left + 2}, ${send.top + 2})?.id`), 'send');
    await cdp('Emulation.setTouchEmulationEnabled', { enabled:true });
    const touchStart = await box(grip);
    const beforeCancel = await box(notes);
    await cdp('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:touchStart.left + 15,y:touchStart.top + 8}]});
    await cdp('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x:70,y:380}]});
    await until(`document.querySelector('${notes}').getBoundingClientRect().top > 200`);
    await cdp('Input.dispatchTouchEvent', {type:'touchCancel',touchPoints:[]});
    await until(`document.querySelector('${notes}').getBoundingClientRect().top === ${beforeCancel.top}`);
    assert.equal((await persisted())[0].x, undefined);
    await cdp('Emulation.setDeviceMetricsOverride', { width:570, height:350, deviceScaleFactor:1, mobile:true });
    await until(`document.querySelector('${notes}').getBoundingClientRect().right > 500`);
    notesRemoved = true;
    await evaluate("document.dispatchEvent(new Event('openclank:file-policy-changed'))");
    await until(`document.querySelector('${notes}').innerText.includes('Nothing to show')`);

    owner = 'widget-b';
    await evaluate("setOwner('widget-b')");
    assert.equal(await evaluate("document.querySelectorAll('.desktop-widget').length"), 0);
    await click(buddy);
    assert.equal(await evaluate("Boolean(document.querySelector('[data-control=notes-pin]'))"), true);
    owner = 'widget-a';
    await evaluate("setOwner('widget-a')");
    assert.equal(await evaluate("document.querySelector('#desktop-widgets-manager').open"), false);
    assert.equal(await overlap(), 'notes');
    await click(buddy);
    await control('notes-reset');
    assert.equal((await persisted())[0].x, undefined);
    await control('notes-remove');
    assert.deepEqual((await persisted()).map(entry => entry.id), ['clock']);
    await control('reset');
    await evaluate("[...document.querySelectorAll('#desktop-widgets-manager button')].find(button => button.textContent === 'Remove all').click()");
    assert.deepEqual(await persisted(), []);
  });
});
