import test from 'node:test';
import assert from 'node:assert/strict';
import {createClankshopAudio} from '../static/js/copal/clankshopAudio.js';

const prefs={audio_enabled:true,music_enabled:true,drift_meter:'7/8'};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);

function harness(t, fallback=false) {
  let wall=0, context;
  const timers=new Map(), sources=[];
  t.mock.method(globalThis,'setInterval',(callback,ms)=>{
    timers.set(callback,ms);
    return callback;
  });
  t.mock.method(globalThis,'clearInterval',id=>timers.delete(id));
  const node=()=>({connect(){},disconnect(){this.disconnected=true;}});
  const param=()=>({setValueAtTime(){},linearRampToValueAtTime(){},setTargetAtTime(){}});
  class Context {
    constructor(){ context=this; }
    currentTime=0;
    async resume(){this.state='running';}
    async suspend(){this.state='suspended';}
    async close(){this.state='closed';}
    async decodeAudioData(){return {duration:2,numberOfChannels:1};}
    createGain(){return {...node(),gain:param()};}
    createDynamicsCompressor(){
      return {...node(),threshold:{},knee:{},ratio:{},attack:{},release:{}};
    }
    createBufferSource(){
      const source={...node(),playbackRate:param(),start(time){this.startTime=time;},stop(){}};
      sources.push(source);
      return source;
    }
  }
  const audio=createClankshopAudio({
    Context,now:()=>wall,
    fetchAsset:async url=>({ok:!fallback || url.includes('arcade'),arrayBuffer:async()=>new ArrayBuffer(2)}),
  });
  t.after(()=>audio.close());
  audio.setScene('drift');
  return {
    audio,sources,timers,
    advance(seconds,wallSeconds=seconds){
      wall+=1000*wallSeconds;
      if (context?.state==='running') context.currentTime+=seconds;
      for (const tick of timers.keys()) tick();
    },
  };
}

for (const fallback of [false,true]) {
  test('Drift keeps phase through track, mute and suspension '+(fallback?'(fallback)':'(kit)'),async t=>{
    const {audio,sources,timers,advance}=harness(t,fallback);
    const read=()=>audio.driftTimeline().beat;
    advance(.2);
    const initial=.2*104/60;
    near(read(),initial);
    assert.equal(await audio.enable(prefs),true);
    near(read(),initial);
    const onset=sources[0].startTime;
    advance(onset,2); // While audible only AudioContext time drives the road.
    near(read(),initial+onset*104/60);
    if (!fallback) near(read(),1);
    advance(.14);
    const first=read();
    audio.setTrack(2);
    near(read(),first);
    audio.configure({...prefs,music_volume:0});
    assert.equal(timers.size,0);
    advance(.1,.31);
    near(read(),first+.31*104/60);
    const before=read();
    assert.equal(await audio.enable(prefs),true);
    near(read(),before);
    await audio.visibility(false,true);
    assert.equal(timers.size,0);
    advance(0,3);
    near(read(),before+3*104/60);
    await audio.visibility(true,false);
    await new Promise(resolve=>setImmediate(resolve));
    near(read(),before+3*104/60);
    assert.ok(timers.size);
    audio.close();
    assert.equal(timers.size,0);
    assert.ok(sources.every(s=>s.disconnected));
  });
}

test('seven eighths advance 3.5 quarters and change tempo only at the boundary',async t=>{
  const {audio,sources,advance}=harness(t);
  await audio.enable(prefs);
  const start=sources[0].startTime;
  audio.setActivity(12,800);
  advance(start+3.5*60/104-.08);
  near(audio.driftTimeline().bpm,104);
  advance(.18);
  near(audio.driftTimeline().bpm,107);
  near(audio.driftTimeline().beat,4.5+.1*107/60);
  advance(12); // A delayed scheduler skips missed bars without resetting phase.
  near(audio.driftTimeline().beat,4.5+12.1*107/60);
});
