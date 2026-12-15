import assert from 'node:assert/strict';
import test from 'node:test';
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';

test('the Pro Tip follows Buddy, returns to its modal and respects dismissal', async () => {
  const page = `<link rel="stylesheet" href="/static/css/interactive-buddy.css">
    <style>.tour-hint{position:fixed;width:215px;height:165px}.hidden{display:none}
    .modal{position:absolute;inset:30px auto auto 20px;width:160px;height:100px}</style>
    <aside class="bound-buddy openclank-annotator"></aside>
    <div id="memory-modal" class="modal hidden"><button>Open memory</button></div>
    <script type="module" src="/static/js/tourHints.js"></script>`;
  await withCopalBrowser({page},async ({evaluate,until,cdp})=>{
    await cdp('Emulation.setDeviceMetricsOverride',{width:1024,height:740,deviceScaleFactor:1,mobile:false});
    await evaluate('window.modal=document.querySelector(".modal");modal.classList.remove("hidden");');
    await until('!!document.querySelector(".tour-hint-in")');
    assert.equal(await evaluate('document.querySelector(".tour-hint").dataset.buddySide'),undefined);
    await evaluate(`window.buddy=document.createElement('aside');buddy.className='bound-buddy';buddy.dataset.look='standard';
      buddy.innerHTML='<button class="bound-buddy-play"><span class="bound-buddy-art"></span></button>';document.body.append(buddy);
      window.tip=document.querySelector('.tour-hint');window.art=buddy.querySelector('.bound-buddy-art');
      window.artColor=()=>getComputedStyle(art,'::before').backgroundColor;`);
    await until('tip.dataset.buddySide==="left"');
    assert.equal(await evaluate('artColor()'),'rgb(255, 214, 98)');
    await evaluate('document.body.classList.add("theme-clanker-light")');
    assert.equal(await evaluate('artColor()'),'rgb(36, 105, 216)');
    await evaluate('buddy.dataset.look="winter"');
    assert.equal(await evaluate('artColor()'),'rgb(36, 105, 216)');
    assert.match(await evaluate("getComputedStyle(art,'::after').backgroundImage"),/buddy-santa-hat/);
    await evaluate('document.body.classList.remove("theme-clanker-light")');
    assert.equal(await evaluate('artColor()'),'rgb(138, 223, 255)');
    await evaluate('buddy.style.left="10px";buddy.style.top="8px";buddy.style.right=buddy.style.bottom="auto"');
    await until('tip.dataset.buddySide==="right" && tip.getBoundingClientRect().left > buddy.getBoundingClientRect().right');
    assert.equal(await evaluate('document.elementFromPoint(32,30).closest(".bound-buddy") === buddy'),true);
    await evaluate('buddy.remove()');
    await until('!tip.dataset.buddySide');
    await evaluate('tip.querySelector("button").click()');
    await until('!tip.isConnected');
    assert.equal(await evaluate('localStorage.getItem("openclank-hint-drag-to-snap-seen")'),'1');
    await evaluate('modal.classList.add("hidden");modal.classList.remove("hidden")');
    assert.equal(await evaluate('document.querySelector(".tour-hint")'),null);
  });
});

test('Buddy keeps the moving reflection inside its pupil in both sizes and looks', async () => {
  const page = `<body class="theme-clanker-light"><section id="settings"></section>
    <script type="module">
      import {mountBuddyAppearance} from '/static/js/interactiveBuddy.js';
      mountBuddyAppearance(document.querySelector('#settings'));
      localStorage.setItem('openclank-buddy:scope:gaze','{"show":true}');
      document.dispatchEvent(new CustomEvent('openclank:auth-context-changed',{detail:{accountId:'gaze'}}));
    </script></body>`;
  await withCopalBrowser({page}, async ({evaluate,until}) => {
    await until("document.querySelector('.bound-buddy-art')?.offsetWidth > 0");
    for (const docked of [true,false]) for (const look of ['standard','winter']) {
      const positions = await evaluate(`(async()=>{
        const root=document.querySelector('.bound-buddy');
        const look=document.querySelector('[data-buddy-appearance] select');
        look.value=${JSON.stringify(look)};look.dispatchEvent(new Event('change'));
        root.classList.toggle('bound-buddy-docked',${docked});
        const art=root.querySelector('.bound-buddy-art').getBoundingClientRect();
        const cx=art.left+art.width*.5,cy=art.top+art.height*.55;
        const measurements=[];
        for(const [x,y] of [[0,-1],[0,1],[1,0],[-1,0],[1,-1],[-1,1],[1,1],[-1,-1]]){
          document.dispatchEvent(new PointerEvent('pointermove',{clientX:cx+8000*x,clientY:cy+8000*y,pointerType:'mouse'}));
          await new Promise(requestAnimationFrame);
          const eye=root.querySelector('.bound-buddy-eye').getBoundingClientRect();
          const dx=(eye.left+eye.width/2-cx)/art.width,dy=(eye.top+eye.height/2-cy)/art.height;
          measurements.push({dx,dy,edge:Math.hypot(dx,dy)+eye.width/(2*art.width)});
        }
        return measurements;
      })()`);
      assert.ok(positions.every(p=>p.edge < .13), JSON.stringify({look,docked,positions}));
      assert.ok(positions[0].dy < -.04 && positions[2].dx > .06);
      assert.ok(Math.abs(positions[0].dy) < positions[2].dx);
    }
  });
});
