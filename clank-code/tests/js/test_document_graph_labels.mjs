import assert from 'node:assert/strict';
import test from 'node:test';
import {createCodeMapScene} from '../../static/js/copal/codeMapScene.js';
import {layoutCodeMap} from '../../static/js/copal/codeMapLayout.js';

test('Journal links paint readable labels through every shared layout and retain document zoom bounds',()=>{
  let paint,job;
  const worker={postMessage(value){job=value;},terminate(){}};
  const scene=createCodeMapScene({
    id:'journal-labels',zoomFamily:'documents',ownerHost:{},workerFactory:()=>worker,
    ResizeObserverClass:null,consumerFactory:options=>{
      paint=options.draw;
      return {canvas:{},resize(){},invalidate(){},dispose(){}};
    },
  });
  const batch={line(){},rect(){},circle(){},glyph(){}};
  const rows=new Map(['First','Second'].map((label,i)=>['d'+i,{id:'d'+i,label,parent:null,kind:'file'}]));
  const links=[{from:'d0',to:'d1',relation:'link',state:'exact'}];
  try{
    scene.resize(800,600);
    for(const mode of ['gravity','web','map']){
      scene.setSettings({motion:'off',documentZoomMax:4500},mode);
      scene.updateGeometry('journal',rows,links);
      for(let i=0;i<4 && scene.snapshot().status==='layout-pending';i++)worker.onmessage({data:layoutCodeMap(job)});
      scene.fit();paint({batch});
      const view=scene.snapshot();
      assert.equal(view.status,'ready');
      assert.equal(view.presentation,mode);
      assert.equal(view.drawn.nodes,2);
      assert.equal(view.drawn.edges,1);
      assert.equal(view.labels.length,2);
      assert(view.labels.every(label=>label.fontSize===12));
      const positions=scene.positions();
      scene.zoom(1e4);
      assert.equal(scene.snapshot().camera.scale,45);
      assert.deepEqual(scene.positions(),positions);
    }
  }finally{scene.dispose();}
});
