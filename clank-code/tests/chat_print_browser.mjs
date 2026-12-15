import assert from 'node:assert/strict';
import test from 'node:test';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

test('PDF menu prints complete history without moving live chat; stale and failed reads never print', async () => {
  const page = `<!doctype html><html data-public-login-theme="true"><head><title>Workspace</title>
    <link rel="stylesheet" href="/static/style.css"></head><body><div id="menu"><button id="export-pdf-btn">PDF</button></div>
    <div id="chat-history" style="height:120px;overflow:auto"><details><summary>Live</summary>closed</details><div style="height:600px">Live tail</div></div>
    <script type="module">
    import {bindChatPrint} from '/static/js/chatPrint.js';
    import sessions from '/static/js/sessions.js';
    await import('/static/js/i18n.js'); await window.openClankI18n.ready;
    window.sessions=sessions;window.errors=[];window.prints=0;
    window.print=()=>{
      prints++;
      const paper=document.querySelector('.chat-print-transcript');
      window.printed=[document.title,paper.querySelector('h1').textContent,paper.querySelector('.role').firstChild.textContent,
        paper.querySelector('.body').textContent,paper.querySelector('.body').getAttribute('dir'),document.documentElement.dir];
    };
    bindChatPrint(document.getElementById('export-pdf-btn'),document.getElementById('menu'),sessions,{showError:s=>errors.push(s)});
    sessions.setCurrentSessionId('long'); document.getElementById('chat-history').scrollTop=61;
    </script></body></html>`;
  let mode='ok', release, started;
  const offsets=[];
  await withCopalBrowser({page, request: async (req,res) => {
    const url=new URL(req.url,'http://fixture');
    if(url.pathname!=='/api/history/long') return false;
    const offset=Number(url.searchParams.get('offset')), limit=Number(url.searchParams.get('limit'));
    offsets.push(offset);
    if(mode==='delayed'){started();await new Promise(r=>{release=r;});}
    if(mode==='failed' && offset){res.statusCode=503;res.end();return true;}
    const history=Array.from({length:Math.min(153-offset,limit)},(_,i)=>({role:'user',content:offset+i===0?'You':'Saved turn '+(offset+i+1)}));
    res.setHeader('content-type','application/json');res.end(JSON.stringify({name:'You',history,offset,limit,total:153}));
    return true;
  }},async({evaluate,until,cdp})=>{
    await until("window.sessions && document.getElementById('chat-history').scrollTop===61");
    await evaluate("openClankI18n.setLocale('ar', {persist:false})");
    const viewTitle=await evaluate('document.title');
    const click=()=>evaluate("document.getElementById('export-pdf-btn').click()");
    await click();await until('prints===1 || errors.length');
    assert.deepEqual(await evaluate('errors'),[]);
    assert.deepEqual(offsets,[0,100]);
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.chat-print-transcript .msg .body'), n=>n.textContent).filter(Boolean)"),Array.from({length:153},(_,i)=>i===0?'You':'Saved turn '+(i+1)));
    assert.deepEqual(await evaluate('printed'), ['You','You','أنت','You','auto','rtl']);
    const pdf=await cdp('Page.printToPDF',{});
    assert(Buffer.from(pdf.data,'base64').toString('latin1').match(/\/Type\s*\/Page\b/g).length>1);
    await evaluate("window.dispatchEvent(new Event('afterprint'))");
    assert.deepEqual(await evaluate("[document.title,document.getElementById('chat-history').scrollTop,document.querySelector('#chat-history details').open,!!document.querySelector('.chat-print-transcript')]"),[viewTitle,61,false,false]);
    mode='failed';await click();await until('errors.length===1');
    assert.equal(await evaluate('errors[0]'),await evaluate("openClankI18n.key('chat.print.history_http',{status:503})"));
    assert.match(await evaluate('errors[0]'),/[\u0600-\u06FF].*503/u);
    mode='delayed';const pending=new Promise(resolve=>{started=resolve;});await click();await pending;
    await evaluate("openClankI18n.setLocale('ru',{persist:false})");
    await evaluate("sessions.setCurrentSessionId('other');sessions.setCurrentSessionId('long')");release();
    await until('errors.length===2');
    assert.equal(await evaluate('errors[1]'),await evaluate("openClankI18n.key('chat.print.chat_changed')"));
    assert.match(await evaluate('errors[1]'),/[а-я]/iu);
    assert.equal(await evaluate('prints'),1);
  });
});
