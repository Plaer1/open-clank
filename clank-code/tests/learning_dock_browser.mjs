import test from 'node:test';
import assert from 'node:assert/strict';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

const page = `<!doctype html><html><body data-account-id="a"><script type="module">
const state = {revision:1,options:{retention:.9,zone:'UTC',hour:4,learning:[1,10],relearning:[10]},
  cards:[], history:[{kind:'lesson',text:'Start here.',node:'p',id:'one'}],
  phase:'plan', plan:[{id:'p',title:'Pairs',requires:[]},{id:'q',title:'Groups',requires:['p']}]};
window.fetch = async (url,init) => {
  if (init?.body) {
    const data = JSON.parse(init.body);
    window.sent = data;
    if (data.action === 'begin') Object.assign(state,{phase:'check',question:'Which pairs?',choices:['a','b']});
    if (data.action === 'answer') Object.assign(state,{phase:'next',history:[...state.history,
      {kind:'answer',text:'a',reasoning:data.reasoning,drawing:data.drawing},{kind:'passed',text:'Yes'}]});
  }
  return Response.json(state);
};
window.btn = label => [...document.querySelectorAll('button')].find(n => n.textContent === label);
window.URL.createObjectURL = blob => { blob.text().then(text => window.exported = text); return 'blob:mock'; };
HTMLAnchorElement.prototype.click = () => {};
try {
  const {openLearningDock} = await import('/static/js/learningDock.js');
  window.dock = openLearningDock({scope:{chat:'chat',account:'a'},apiBase:'',current:()=>true});
  dock.show();
} catch (err) { window.failure = err.stack; }
</script></body></html>`;

test('navigate a plan, submit a drawn check with edits and export Markdown',async () => {
  await withCopalBrowser({page},async ({evaluate,until}) => {
    await until('window.failure || window.btn?.("Learn") || document.querySelector("p[role=status]")?.textContent');
    assert.equal(await evaluate('window.failure'),undefined);
    assert.equal(await evaluate('document.querySelector("p[role=status]")?.textContent'),'Practice does not grant course credit.');
    assert.deepEqual(await evaluate('[...document.querySelectorAll("button")].filter(n=>n.textContent==="Learn").map(n=>n.disabled)'),[false,true]);
    await evaluate('btn("Learn").click()');
    await until('btn("Submit answer")');
    assert.equal(await evaluate('btn("Submit answer").closest("details").open'),false);
    await evaluate(`(() => {
      const box=btn("Submit answer").closest("details");
      box.open=true;
      box.querySelector('textarea').value="Edited by learner";
      box.querySelector('input').checked=true;
      const canvas=document.querySelector('canvas[aria-label="Answer drawing"]');
      for(const key of [" ","ArrowLeft"," "]) canvas.dispatchEvent(new KeyboardEvent('keydown',{key}));
      btn("Submit answer").click();
    })()`);
    await until('window.sent?.action === "answer"');
    assert.deepEqual(await evaluate('sent.selected'),[0]);
    assert.equal(await evaluate('sent.drawing?.kind'),'drawing');
    await evaluate('btn("Export Markdown").click()');
    await until('window.exported');
    assert.match(await evaluate('exported.slice(0,400)'),/Edited by learner/);
    assert.equal(await evaluate('document.querySelectorAll("img[alt^=Drawing]").length'),1);
    await evaluate('dock.close()');
  });
});
