import assert from 'node:assert/strict';
import test from 'node:test';
import { withCopalBrowser } from './helpers/copal_browser_fixture.mjs';

test('Orb routes image drops once to the destination group and preserves explicit targets', async () => {
  const page = `<!doctype html><body><script type="module">
    import {createOrbImageDrop} from '/static/js/copal/orbImageDrop.js';
    import {buildInternalDragPayload,FILES_TRANSFER_MIME,FILES_IMAGES_MIME} from '/static/js/filesSelectionModel.js';
    const canvas = document.createElement('canvas');
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const file = name => new File([png],name,{type:'image/png'});
    const images = new DataTransfer();
    images.items.add(file('1.png')); images.items.add(file('2.png'));
    const scope = {owner:'name',workspace:'files',provider:'host',parentRef:'dir'};
    const key = 'name|files|host:image';
    const payload = buildInternalDragPayload({scope,pane:'files-1',selectedKeys:[key],
      entries:[{resource_id:'image',resource_ref:'old-ref',provider:'host'}]});
    const internal = new DataTransfer();
    internal.setData(FILES_TRANSFER_MIME,JSON.stringify(payload));
    internal.setData(FILES_IMAGES_MIME,'1');
    const calls=[], errors=[];
    const send = (node,data,type='drop') => !node.dispatchEvent(type==='paste' ?
      new ClipboardEvent(type,{clipboardData:data,bubbles:true,cancelable:true}) :
      new DragEvent(type,{dataTransfer:data,bubbles:true,cancelable:true}));
    function pane(id) {
      const group=document.createElement('section');
      group.setAttribute('aria-label',id);
      const child=document.createElement('div');
      group.append(child);
      document.body.append(group);
      createOrbImageDrop({
        capture:()=>({id,scope:{accountId:'account',workspace:'orb'},current:()=>group.isConnected}),
        validate:payload=>({ok:payload.kind==='copy',payload}),
        stat:async ref=>({provider:'host',ref:'fresh-ref',resourceKey:key,capabilities:{open:true},mime:'image/png',
          revision:{kind:'hostFingerprint',value:'fresh'}}),
        openResource:options=>{options.validateResponse({target:{app:'editor'},resource:{provider:'host'},payload:{kind:'host-image'}});
          calls.push([options.imageGroupId,options.resourceRef]);},
        openLocal:options=>{calls.push([options.groupId,options.name]);return {ready:Promise.resolve()};},
        report:message=>errors.push(message),
      }).bind(group);
      return child;
    }
    Object.assign(window,{pane,send,internal,images,calls,errors});
  </script>`;
  await withCopalBrowser({page},async ({evaluate,until})=>{
    await until('!!window.pane');
    assert.deepEqual(await evaluate(`(() => {
      const left=pane('left'),right=pane('right'),closed=pane('closed');
      send(closed,images); send(closed,internal); closed.parentNode.remove();
      const hover=send(right,images,'dragover') && right.parentNode.textContent.includes('right');
      const accepted=send(right,images);
      send(left,internal);
      const text=new DataTransfer(); text.setData('text/plain','hello');
      const unclaimed=send(left,text);
      left.className='copal-codemirror-host';
      const attach=send(left,images);
      left.className=''; left.dataset.filesBody='';
      return [hover,accepted,unclaimed,attach,send(left,internal)];
    })()`),[true,true,false,false,false]);
    await until('calls.length >= 3 || errors.length');
    assert.deepEqual(await evaluate('({calls,errors})'),{calls:[['left','fresh-ref'],['right','1.png'],['right','2.png']],errors:[]});
    await evaluate(`const invalid=new DataTransfer();invalid.items.add(new File(['bad'],'bad.png',{type:'image/png'}));
      send(pane('broken'),invalid);send(pane('paste'),images,'paste')`);
    await until('calls.length >= 5 && errors.length');
    assert.deepEqual(await evaluate('calls.slice(3)'),[['paste','1.png'],['paste','2.png']]);
    assert.match(await evaluate('errors[0]'),/decode/);
  });
});
