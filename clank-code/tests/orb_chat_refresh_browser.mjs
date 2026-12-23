import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const page = `<!doctype html><link rel="stylesheet" href="/static/style.css">
<body class="theme-clanker-dark">
<div id="chat">Hello</div><input id="field" value="hello"><textarea id="area">world</textarea>
<div contenteditable id="rich">editable</div><section id="prefs"></section>
<div id="source" style="height:150px;width:400px"></div></body>`;

test('refresh resumes thinking and recovers a just-settled turn without sending', async () => {
  const marker = 'b1c46fdd-6ca6-4e8c-b64a-a69a597a1cdc';
  const user = {role:'user', content:'Test refresh', metadata:{client_turn_id:marker}};
  const answer = {role:'assistant', content:'Saved answer', metadata:{}};
  let phase = 'active', historyReads = 0, starts = 0, exactReads = 0, resumeReads = 0, sendAnswer;
  const request = (req, res) => {
    const path = new URL(req.url, 'http://fixture').pathname;
    const json = (body, status = 200) => {
      res.writeHead(status, {'content-type':'application/json'});
      res.end(JSON.stringify(body));
      return true;
    };
    if (path === '/api/history/chat') {
      historyReads++;
      return json({history:phase === 'settled' && historyReads >= 3 ? [user, answer] : [user]});
    }
    if (path === '/api/chat/stream_status/chat') {
      if (phase === 'active') return json({status:'streaming'});
      if (req.headers['x-client-turn-id'] === marker) {
        exactReads++;
        return json({status:'saved', client_turn_id:marker});
      }
      return json({}, 404);
    }
    if (path === '/api/chat/resume/chat') {
      if (++resumeReads === 1) return json({}, 503);
      res.writeHead(200, {'content-type':'text/event-stream', 'x-agent-run-id':'test-run'});
      res.write('data: {"delta":"thinking frame payload","thinking":true}\n\n');
      sendAnswer = () => res.end('data: {"delta":"Saved answer"}\n\ndata: [DONE]\n\n');
      return true;
    }
    if (path === '/api/chat_stream') {
      starts++;
      return json({}, 500);
    }
    return false;
  };
  const fixture = '<!doctype html><body data-account-id="account"><div id="chat-history"></div></body>';
  await withCopalBrowser({page:fixture, request}, async ({evaluate, cdp, until}) => {
    const open = `(async () => {
      await import('/static/js/chat.js');
      const sessions = await import('/static/js/sessions.js');
      return sessions.selectSession('chat', {showLoading:false});
    })()`;
    assert.equal(await evaluate(open), true);
    await until("document.querySelector('.resume-thinking-status:not([hidden])')");
    assert.match(await evaluate("document.querySelector('#chat-history').textContent"), /Thinking…/);
    assert.doesNotMatch(await evaluate("document.querySelector('#chat-history').textContent"), /thinking frame payload/);
    sendAnswer();
    await until("document.querySelector('#chat-history').textContent.includes('Saved answer') && !document.querySelector('.resume-thinking-status')");
    phase = 'settled';
    await cdp('Page.reload');
    await until("document.readyState === 'complete' && !window.chatModule");
    assert.equal(await evaluate(open), true);
    await until("document.querySelector('#chat-history').textContent.includes('Saved answer')");
    assert.equal(exactReads, 1);
    assert.equal(resumeReads, 2);
    assert.equal(starts, 0);
  });
});

test('one waiting phrase through remounts, frame updates, status and failure', async () => {
  const strings = Object.fromEntries(Object.entries(JSON.parse(readFileSync('static/i18n/en.json'))).filter(([key]) => key.startsWith('chat.waiting.')));
  await withCopalBrowser({ page }, async ({ evaluate, until }) => {
    await evaluate(`(async () => {
      window.openClankI18n = { t:s=>s, key:k=>(${JSON.stringify(strings)})[k] };
      window.spinners = await import('/static/js/spinner.js');
      window.make = (n) => {
        window.row?.destroy();
        window.row = spinners.createChat('Initializing','right','wave',n);
        document.body.prepend(row.createElement());
        row.start();
      };
      make(10);
    })()`);
    const text = () => evaluate('row.element.textContent');
    assert.match(await text(), /^Teaching a line to oscillate/);
    await until('row.currentFrame > 0');
    await evaluate(`row.updateMessage('Receiving response'); row._frame(performance.now()+15_000)`);
    assert.match(await text(), /^Teaching a line to oscillate/);
    await evaluate("row.element.dispatchEvent(new PointerEvent('pointerenter'))");
    assert.match(await text(), /^Receiving response/);
    await evaluate("row.element.dispatchEvent(new PointerEvent('pointerleave')); make(10)");
    assert.match(await text(), /^Teaching a line to oscillate/);
    await evaluate("row.showError('No available model')");
    assert.match(await text(), /^No available model/);
    await evaluate('make(33)');
    assert.match(await text(), /^Reticulating Splines/i);
  });
});

test('Buddy follows local December until an explicit look is saved', async () => {
  await withCopalBrowser({ page }, async ({ evaluate, cdp, until }) => {
    const setup = `(async () => {
      const RealDate = Date;
      let month = 10;
      window.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [2026, month, month === 10 ? 30 : 1])); }
      };
      window.go = m => { month = m; document.dispatchEvent(new Event('visibilitychange')); };
      window.account = accountId => document.dispatchEvent(new CustomEvent('openclank:auth-context-changed',{detail:{accountId}}));
      const buddy = await import('/static/js/interactiveBuddy.js');
      buddy.mountBuddyAppearance(document.getElementById('prefs'));
      window.look = value => {
        const el = document.querySelector('#prefs select');
        el.value = value;
        el.dispatchEvent(new Event('change'));
      };
      account('a');
    })()`;
    const winter = "document.documentElement.hasAttribute('data-buddy-winter')";
    await evaluate(setup);
    assert.equal(await evaluate("document.querySelector('#settings-show-buddy').click(); " + winter), false);
    assert.equal(await evaluate("go(11); " + winter), true);
    assert.equal(await evaluate("go(12); " + winter), false);
    assert.equal(await evaluate("look('winter'); " + winter), true);
    assert.equal(await evaluate("look('standard'); go(11); " + winter), false);
    await cdp('Page.reload');
    await until("document.readyState === 'complete' && !window.go");
    await evaluate(setup);
    assert.equal(await evaluate('go(11); '+winter), false);
    assert.equal(await evaluate("look('auto'); "+winter), true);
    assert.equal(await evaluate("account('b'); "+winter), false);
  });
});

test('theme selection reaches forms, prose and multiple CodeMirror ranges', async () => {
  await withCopalBrowser({page}, async ({ evaluate, until }) => {
    await evaluate(`(async () => {
      const cm = await import('/static/js/copal/codemirror.js');
      window.editor = cm.createSourceEditor({parent:document.querySelector('#source'),doc:'hello world hello'});
      editor.setSelection({ranges:[{anchor:0,head:5},{anchor:12,head:17}]});
      editor.focus();
    })()`);
    await until("document.querySelectorAll('.cm-selectionBackground').length >= 2");
    for (const theme of ['clanker-dark','clanker-light','custom']) {
      const fill = theme === 'custom' ? 'rgb(33, 197, 159)' : 'rgb(246, 190, 72)';
      const result = await evaluate(`(() => {
        document.body.className = 'theme-${theme}';
        if ('${theme}' === 'custom') document.body.style.setProperty('--accent-selection','#21c59f');
        const color = el => getComputedStyle(el, '::selection').backgroundColor;
        return { plain:['chat','field','area','rich'].map(id=>color(document.getElementById(id))),
          ranges:[...document.querySelectorAll('.cm-selectionBackground')].map(el=>getComputedStyle(el).backgroundColor) };
      })()`);
      assert.deepEqual(result.plain, Array(4).fill(fill));
      assert.ok(result.ranges.length >= 2 && result.ranges.every(s=>s === result.ranges[0] && s !== 'rgba(0, 0, 0, 0)'));
      if (theme === 'custom') assert.match(result.ranges[0], /0\.129|33, 197, 159/);
    }
  });
});
