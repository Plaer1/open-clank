import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

test('Buddy selects individual composer controls without activating them', async () => {
  const markup = readFileSync('static/index.html', 'utf8');
  const composer = markup.slice(markup.indexOf('<div class="chat-input-bar">'), markup.indexOf('</form>', markup.indexOf('<div class="chat-input-bar">')));
  assert.ok(composer.includes('permission-mode-btn'));
  const page = `<body>${composer}<aside id="buddy"><button id="eye">Buddy</button></aside>
    <script type="module">
      import {startBuddyExplanation} from '/static/js/buddyExplain.js';
      import '/static/js/i18n.js';
      window.selections = [];
      window.activations = 0;
      document.getElementById('permission-mode-btn').addEventListener('click', () => window.activations++);
      window.pick = () => startBuddyExplanation(document.getElementById('buddy'), document.getElementById('eye'),
        new AbortController().signal, label => selections.push(label));
    </script></body>`;
  await withCopalBrowser({page}, async ({evaluate, until}) => {
    await until('typeof pick === "function"');
    await evaluate('window.openClankI18n.ready');
    await evaluate('window.openClankI18n.setLocale("es")');
    await evaluate(`document.getElementById('permission-mode-btn').dataset.permissionMode = 'yolo'; pick();
      document.getElementById('permission-mode-label').dispatchEvent(new PointerEvent('pointermove', {bubbles:true}));`);
    assert.equal(await evaluate("document.querySelector('.bound-buddy-target').id"), 'permission-mode-btn');
    const expected = JSON.parse(readFileSync('static/i18n/es.json'))['ui.permission.mode.value'];
    assert.equal(await evaluate("document.querySelector('.bound-buddy-target-tooltip').textContent"), expected.replace('{0}', 'Yolo'));
    await evaluate("document.getElementById('permission-mode-label').click()");
    const confirm = `[...document.querySelectorAll('.bound-buddy-picker-hint button')].find(button=>button.textContent===window.openClankI18n.t('Confirm selection')).click()`;
    assert.equal(await evaluate('selections.length'), 0);
    await evaluate(confirm);
    for (const [selector, label] of [
      ['#web-toggle-btn svg', 'Web search'], ['#bash-toggle-btn', 'Shell access'],
      ['#chat-mode-picker-label', 'Interaction mode'], ['#model-picker-label', 'Switch model'],
      ['#overflow-attach-btn span', 'Attach files'], ['#message', 'Message input'],
      ['.chat-input-bar', 'Chat composer'],
    ]) {
      await evaluate(`pick(); document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));`);
      await evaluate(confirm);
      assert.equal(await evaluate('selections.at(-1)'), label);
    }
    assert.equal(await evaluate('selections[0]'), 'YOLO permission mode');
    assert.equal(await evaluate('activations'), 0);
  });
});

test('Buddy docks by the shell, remembers a manual drag, and confirms whole-word text', async () => {
  const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="/static/css/interactive-buddy.css">
    <style>body {margin:0}.sidebar {margin:12px 60px}.sidebar-brand-title{font:24px monospace}
    #hamburger-btn{position:fixed;left:8px;top:8px;width:44px;height:44px}
    main{position:absolute;top:270px;left:25px;font:18px monospace;line-height:1.8}</style>
    <button id="hamburger-btn">Menu</button><nav class="sidebar"><span class="sidebar-brand-title">Open Clank</span></nav>
    <main><p id="first">Alpha bravo charlie</p><p id="second">Delta echo <b>foxtrot</b></p>
    <p id="private" data-sensitive>Hidden token value</p><p><input id="password" type="password" value="secret"></p>
    <p id="last">Public again</p><p id="hebrew" dir="rtl">שלום עולם</p><p id="chinese" lang="zh">你好世界</p></main>
    <button id="launch">Show Buddy</button>
    <script type="module">
      import {bindBuddyLauncher} from '/static/js/interactiveBuddy.js';
      window.calls=[];
      bindBuddyLauncher([document.getElementById('launch')], async (...args)=>calls.push(args));
      document.dispatchEvent(new CustomEvent('openclank:auth-context-changed',{detail:{accountId:'buddy-fixture'}}));
      window.openText=()=>{
        document.querySelector('.bound-buddy-play').click();
        document.querySelector('.bound-buddy-actions button').click();
      };
      window.action=label=>[...document.querySelectorAll('.bound-buddy-picker-hint button')].find(el=>el.textContent===label);
      window.box=selector=>document.querySelector(selector).getBoundingClientRect().toJSON();
      window.point=(selector,index)=>{const r=document.createRange(),node=document.querySelector(selector).firstChild;
        r.setStart(node,index);r.setEnd(node,index+1);const b=r.getBoundingClientRect();
        return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)};};
    </script>`;
  await withCopalBrowser({page}, async ({evaluate,until,cdp}) => {
    const metrics=(width,height,mobile=false)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,mobile,deviceScaleFactor:1});
    const mouse=async(start,end)=>{
      await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...start});
      await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',button:'left',buttons:1,...end});
      await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...end});
    };
    const textPreview=()=>evaluate("document.querySelector('.bound-buddy-picker-hint [role=status]').textContent");
    await metrics(1100,850);
    await until('window.openText');
    await evaluate("document.getElementById('launch').click()");
    await until("Math.abs(box('.bound-buddy').left-box('.sidebar-brand-title').right-6)<1");
    await evaluate('openText()');
    const word = await evaluate("point('#first',2)");
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...word});
    assert.equal(await evaluate("document.querySelectorAll('.bound-buddy-selection i').length"),1);
    await mouse(word,word);
    assert.equal(await textPreview(),'Alpha');
    assert.equal(await evaluate("document.querySelectorAll('[data-buddy-selection-edge]:not([hidden])').length"),2);
    const end = await evaluate("box('[data-buddy-selection-edge=end]')");
    await mouse({x:Math.round(end.left + end.width/2),y:Math.round(end.top + 5)},
      await evaluate("point('#first',9)"));
    assert.equal(await textPreview(),'Alpha bravo');
    const distinct = await evaluate("point('#first',7)");
    await mouse(distinct, await evaluate("point('#second',8)"));
    assert.equal(await textPreview(),'bravo echo');
    await mouse(word,await evaluate("point('#second b',3)"));
    assert.equal(await textPreview(),'Alpha bravo charlie Delta echo foxtrot');
    assert.deepEqual(await evaluate('calls'),[]);
    await evaluate("action('Confirm selection').click()");
    assert.deepEqual(await evaluate('calls'),[['Selected text','buddy-fixture','Alpha bravo charlie Delta echo foxtrot']]);
    await evaluate('openText()');
    await mouse(await evaluate("point('#first',2)"),await evaluate("point('#private',4)"));
    assert.ok(!(await textPreview()).includes('Hidden token'));
    await mouse(await evaluate("point('#first',2)"),await evaluate("point('#last',4)"));
    assert.ok(!(await textPreview()).includes('Hidden token'));
    const password = await evaluate("box('#password')");
    await mouse({x:password.left+6,y:password.top+7},{x:password.left+36,y:password.top+7});
    assert.equal(await evaluate("action('Confirm selection').disabled"),true);
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true}));`);
    assert.equal(await textPreview(),'Alpha bravo');
    await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    assert.equal(await evaluate('calls.length'),1);
    assert.equal(await evaluate("document.activeElement.matches('.bound-buddy-play')"),true);
    await evaluate("openText(); action('Cancel').click()");
    assert.equal(await evaluate('calls.length'),1);
    await evaluate('openText()');
    for (const [selector,index,expected] of [['#hebrew',2,'שלום'],['#chinese',0,'你好']]) {
      const point = await evaluate(`point('${selector}',${index})`);
      await mouse(point,point);
      assert.equal(await textPreview(),expected);
    }
    await evaluate("document.dispatchEvent(new CustomEvent('odysseus:session-selected'))");
    assert.equal(await evaluate("document.querySelector('.bound-buddy-selection')"),null);
    assert.equal(await evaluate('calls.length'),1);

    await metrics(390,720,true);
    await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    await until("Math.abs(box('.bound-buddy').left-box('#hamburger-btn').right-6)<1");
    await evaluate('openText()');
    await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[await evaluate("point('#first',2)")]});
    await cdp('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[await evaluate("point('#first',9)")]});
    await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    assert.equal(await textPreview(),'Alpha bravo');
    await evaluate("action('Confirm selection').click()");
    assert.deepEqual(await evaluate('calls.at(-1)'),['Selected text','buddy-fixture','Alpha bravo']);

    await cdp('Emulation.setTouchEmulationEnabled',{enabled:false});
    await metrics(1100,850);
    await until("Math.abs(box('.bound-buddy').left-box('.sidebar-brand-title').right-6)<1");
    const buddy=await evaluate("box('.bound-buddy')");
    await mouse({x:Math.round(buddy.left+16),y:Math.round(buddy.top+16)},{x:790,y:560});
    const saved=await evaluate("JSON.parse(localStorage.getItem('openclank-buddy:scope:buddy-fixture')).position");
    assert.ok(saved.x>700 && saved.y>500);
    await cdp('Page.reload');
    await until("document.querySelector('.bound-buddy') && window.box && Math.abs(box('.bound-buddy').left-"+saved.x+")<1");
    await metrics(390,400,true);
    await until("box('.bound-buddy').right<=innerWidth-7 && box('.bound-buddy').bottom<=innerHeight-7");
    await metrics(1100,850);
    await until("Math.abs(box('.bound-buddy').left-"+saved.x+")<1 && Math.abs(box('.bound-buddy').top-"+saved.y+")<1");
  });
});
