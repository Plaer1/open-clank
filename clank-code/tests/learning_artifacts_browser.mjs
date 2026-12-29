import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const {chromium} = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const calls = [];
  const valid = {title:'</script><img src="https://invalid.local">', x:'Side', y:'Area', min:1, max:5, formula:'x x *'};
  await page.route('**/*',async route=>{
    const path = new URL(route.request().url()).pathname;
    if (path==='/') return route.fulfill({contentType:'text/html', headers:{'content-security-policy':"default-src 'self'; script-src 'self' 'nonce-0123456789abcdef0123456789abcdef'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'"},
      body:'<script nonce="0123456789abcdef0123456789abcdef"></script><main></main>'});
    if (['/learningArtifacts.js','/learningDemo.js'].includes(path))
      return route.fulfill({contentType:'text/javascript',body:await readFile(new URL('../static/js'+path,import.meta.url))});
    calls.push(path);
    if (path.endsWith('/demo')) {
      if (calls.length===2) assert.match(route.request().postDataJSON().error,/non-finite/);
      return route.fulfill({json:{result:JSON.stringify(calls.length===1 ? {...valid,formula:'x 0 /'} : valid)}});
    }
    if (path.endsWith('/source')) return route.fulfill({json:await page.evaluate(()=>{
      const c = Object.assign(document.createElement('canvas'),{width:80,height:40});
      return {page:2,rotation:90,width:80,height:40,pages:3,src:c.toDataURL(),sourceSha256:'original'};
    })});
    return route.abort();
  });
  await page.goto('https://test.local/');
  await page.evaluate(async ()=>{
    const {mountLearningArtifacts} = await import('/learningArtifacts.js');
    mountLearningArtifacts(document.querySelector('main'),{sessionId:'chat',accountId:'id',
      onReference:ref=>{if(ref)window.reference=ref;}});
  });
  const click = text=>page.getByText(text,{exact:false}).first().click();
  await click('Interactive demos');
  await click('Send goal');
  await page.getByText(/Runtime check only/).waitFor();
  assert.equal(calls.length,2);
  assert.equal(await page.locator('iframe').getAttribute('sandbox'),'allow-scripts');
  const draft = page.getByLabel(/Demo JSON/);
  const digest = source=>createHash('sha256').update(source).digest('hex');
  const frame = page.frameLocator('iframe');
  assert.equal(await page.locator('iframe').getAttribute('data-sha256'),digest(JSON.stringify(valid)));
  await click('Load simulation example');
  const simulation = await draft.inputValue();
  assert.equal(await page.locator('iframe').count(),0);
  await draft.fill(simulation.replace('speed t * direction -1 1 if *','1 t 7 - /'));
  await click('Run locally');
  await page.getByText(/non-finite result.*t=7/).waitFor();
  assert.equal(await page.locator('iframe').count(),0);
  await draft.fill(simulation);
  await click('Run locally');
  await page.getByText(/88 samples/).waitFor();
  assert.equal(await page.locator('iframe').getAttribute('data-sha256'),digest(simulation));
  await frame.getByLabel('Speed (m/s)').press('ArrowRight');
  await frame.getByRole('button',{name:'Next step'}).click();
  assert.equal(await frame.locator('output').innerText(),'Displacement (m) 2');
  await frame.getByLabel('Direction').selectOption('1');
  assert.equal(await frame.locator('output').innerText(),'Displacement (m) -2');
  await frame.getByRole('button',{name:'Previous step'}).click();
  assert.equal(await frame.locator('output').innerText(),'Displacement (m) 0');
  await draft.fill(simulation.replace('Motion','Untested motion'));
  assert.equal(await page.getByText(/Runtime check only/).count(),0);
  assert.equal(await page.locator('iframe').count(),0);
  await page.evaluate(()=>{ window.originalCrypto = window.crypto; Object.defineProperty(window,'crypto',{value:{}, configurable:true}); });
  await click('Run locally');
  await page.getByText(/Digest unavailable/).waitFor();
  await page.evaluate(()=>{Object.defineProperty(window,"crypto",{value:window.originalCrypto});});
  await click('Source figures');
  await page.locator('input[type=file]').setInputFiles({name:'scan.pdf',mimeType:'application/pdf',buffer:Buffer.from('scan')});
  await page.getByLabel(/^Page/).fill('2');
  await click('Render page');
  await page.getByAltText('Original page 2').waitFor();
  await page.getByLabel(/Crop in/).fill('2,4,30,30');
  await page.getByLabel(/SVG overlay/).fill('<image href="https://invalid.local"/>');
  await click('Add figure');
  await page.getByText(/Use SVG/).waitFor();
  await page.getByLabel(/SVG overlay/).fill('<circle cx="10" cy="10" r="5" fill="#ff0000"/>');
  await click('Add figure');
  await page.getByText('Use in answer').click();
  await page.getByLabel(/^Page/).fill('1');
  assert.equal(await page.locator('figure').count(),1);
  assert.deepEqual(await page.evaluate(()=>[reference.page,reference.rotation,reference.box,reference.current()]),[2,90,[2,4,30,30],true]);
  await click('Remove source');
  assert.equal(await page.evaluate(()=>reference.current()),false);
  assert.equal(calls.length,3);
  console.log('Chart repair, simulation steps, choices, exact digest, untested revision, missing runtime, crop, SVG, revocation and request count passed.');
} finally { await browser.close(); }
