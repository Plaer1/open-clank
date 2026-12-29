import assert from 'node:assert/strict';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const page = `<textarea id="answer" aria-label="Answer">Keep</textarea><textarea id="note" aria-label="Note"></textarea>
<div id="host"></div><script type="module">
import {mountAnswerMedia} from '/static/js/answerMedia.js';
window.fetch = async (path, options) => {
  if (path.endsWith('/stats')) return Response.json({provider:'managed',destination:'example.test',destination_pin:'pin',model:'sandbox'});
  if (path.endsWith('/parakeet')) return Response.json({installed:false,runtime:false});
  if (path.endsWith('/transcribe') && options.headers['X-STT-Destination']==='pin') {
    window.size = options.body.get('file').size;
    return new Promise(resolve=>window.finishSpeech=()=>resolve(Response.json({text:'hello'})));
  }
  throw Error('Unexpected request');
};
navigator.mediaDevices.getUserMedia = async () => {
  const context = new AudioContext();
  await context.resume();
  const destination = context.createMediaStreamDestination();
  const source = context.createConstantSource();
  source.connect(destination);
  source.start();
  return destination.stream;
};
window.media = mountAnswerMedia({host,fields:[answer,note]});
const [speech,drawing] = host.querySelectorAll('details');
window.drawing = drawing;
window.pad = drawing.querySelector('canvas');
window.speech = speech;
window.buttons = speech.querySelectorAll('button');
window.pick = speech.querySelector('select');
window.start = () => {
  window.finishSpeech=null;
  answer.focus();
  pick.value = 'managed'; pick.onchange(); buttons[0].click();
};
window.key = key => pad.dispatchEvent(new KeyboardEvent('keydown',{key}));
</script>`;

await withCopalBrowser({page}, async ({evaluate,until,cdp})=>{
  await cdp('Emulation.setDeviceMetricsOverride',{width:320,height:720,mobile:false,deviceScaleFactor:1});
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:true});
  await until('!!window.media');
  await evaluate('drawing.open=true;pad.focus();key(" ");key("ArrowRight");key(" ");');
  assert.equal(await evaluate('media.attachment().revision'),1);
  await evaluate('drawing.querySelector("button").click()');
  assert.equal(await evaluate('media.attachment()'),null);
  const point = await evaluate('(()=>{const r=pad.getBoundingClientRect();return {x:r.left+40,y:r.top+35}})()');
  for (const type of ['touchStart','touchMove','touchEnd'])
    await cdp('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x:point.x+(type==='touchMove'?32:0),y:point.y}]});
  assert.ok(await evaluate('media.attachment()?.revision'));
  assert.ok(await evaluate(`(async()=>{
    let valid=true;
    const src=media.attachment().data_url;
    await media.setReference(Object.freeze({src,current:()=>valid}));
    const original=media.attachment().data_url;
    key(' '); key('ArrowDown'); key(' ');
    if (original===media.attachment().data_url) return false;
    drawing.querySelector('button').click();
    if (original!==media.attachment().data_url) return false;
    valid=false;
    return media.attachment()===null;
  })()`));
  for (const [kind,code] of [['SMILES','CC(=O)O'],['ABC','K:C\nCDE|F'],['TikZ','\\draw (0,0) to[R] (1,0);'],['TikZ','\\addplot coordinates {(0,0) (1,2)};']]) {
    const render = source => evaluate(`(()=>{const block=drawing.querySelector('details');
      block.querySelector('select').value=${JSON.stringify(kind)};
      const input=block.querySelector('textarea');input.value=${JSON.stringify(source)};
      block.querySelector('button').click();
      return [input.value,!!block.querySelector('[role=status]').textContent];})()`);
    assert.deepEqual(await render(code),[code,false]);
    assert.deepEqual(await render('<script>'),['<script>',true]);
  }
  assert.equal(await evaluate('document.body.scrollWidth<=innerWidth'),true);
  await evaluate('drawing.open=false;speech.open=true;');
  await until('pick.options.length===3');
  assert.ok(await evaluate('pick.options[1].disabled'));
  for (const action of ['note.focus()', 'window.dispatchEvent(new Event("popstate"))', 'document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))', 'answer.value="edited";']) {
    await evaluate('start()');
    await until('buttons[0].textContent==="Stop recording"');
    await evaluate('new Promise(r=>setTimeout(r,300))');
    await evaluate('buttons[0].click()');
    await until('!!window.finishSpeech');
    assert.ok(await evaluate('size>44'));
    await evaluate(action+';finishSpeech()');
    await evaluate('new Promise(r=>setTimeout(r,20))');
    if (action.includes('edited')) {
      await evaluate('buttons[2].click()');
      assert.equal(await evaluate('answer.value'),'edited hello');
    } else {
      assert.ok(await evaluate('speech.querySelector("textarea").hidden && answer.value==="Keep" && !note.value'));
    }
  }
  await evaluate('media.dispose();media.dispose()');
  console.log('Answer media passed at 320px with touch, keyboard, immutable reference, notation, cancellation and transcript review.');
});
