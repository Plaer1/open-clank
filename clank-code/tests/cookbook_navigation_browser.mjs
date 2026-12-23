// Real applet, inert HTTP endpoints. Never starts downloads or modifies a user's models.
import {withCopalBrowser} from './helpers/copal_browser_fixture.mjs';
import assert from 'node:assert/strict';

const page = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/static/style.css"></head><body class="theme-clanker-dark"><script type="module">
const doc = new DOMParser().parseFromString(await fetch('/static/index.html').then(r=>r.text()),'text/html');
document.body.append(doc.getElementById('cookbook-modal'));
window._isAdmin = true;
document.body.dataset.accountId = 'test';
const cookbook = await import('/static/js/cookbook.js');
window.q = s => document.querySelector(s);
window.btn = b => q('.cookbook-tab[data-backend="'+b+'"]');
await cookbook.open({tab:'Settings'});
</script></body></html>`;

await withCopalBrowser({
  page,
  request(req,res) {
    if (!req.url.startsWith('/api/')) return false;
    res.setHeader('content-type','application/json');
    res.end('{}');
    return true;
  },
}, async ({cdp,evaluate,until}) => {
  await until('window.btn && btn("Settings")?.classList.contains("active")');
  await evaluate('q("#cookbook-modal .modal-content").style.cssText="width:900px;max-width:100%;height:600px"; q("#cookbook-dl-repo").value="preserve my draft"');
  for (const width of [1220,390,320,900]) {
    const narrow = width <= 620;
    await cdp('Emulation.setDeviceMetricsOverride', {width,height:830,deviceScaleFactor:1,mobile:narrow});
    await until('q(".cookbook-navigation-toggle").hidden === ' + !narrow);
    await evaluate(`document.documentElement.dir = "${width === 320 ? 'rtl' : 'ltr'}"`);
    if (narrow) {
      for (const dismissal of ['.cookbook-navigation-toggle', '.settings-drawer-backdrop']) {
        await evaluate(`q(".cookbook-navigation-toggle").click(); q("${dismissal}").click()`);
        assert.equal(await evaluate('q(".cookbook-tabs").hidden && document.activeElement === q(".cookbook-navigation-toggle")'), true);
      }
      await evaluate('q(".cookbook-navigation-toggle").click()');
      await cdp('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      assert.equal(await evaluate('q(".cookbook-tabs").hidden && !q("#cookbook-modal").classList.contains("hidden")'), true);
    }
    for (const backend of ['Running','Search','Serve','Settings','Dependencies']) {
      if (narrow) await evaluate('q(".cookbook-navigation-toggle").click()');
      assert.equal(await evaluate('q(".cookbook-tabs").clientWidth > 0 && q(".cookbook-tabs").scrollWidth <= q(".cookbook-tabs").clientWidth'), true);
      await evaluate(`btn("${backend}").click()`);
      assert.equal(await evaluate('q(".cookbook-tab[aria-current=true]").dataset.backend'),backend);
      assert.equal(await evaluate('q(".cookbook-tabs").hidden'),narrow);
      assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".cookbook-group:not(.hidden)"),g=>g.dataset.backendGroup)'), backend === 'Search' ? [backend,backend] : [backend]);
      assert.equal(await evaluate('q(".cookbook-pages").inert'),false);
    }
  }
  assert.equal(await evaluate('q("#cookbook-dl-repo").value'),'preserve my draft');
});
console.log('Cookbook sidebar, narrow drawer, deep link and draft preservation passed.');
