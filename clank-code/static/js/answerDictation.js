import { transcribeOnServer } from './voiceRecorder.js';

async function monoAudio(recording, local) {
  const decoder = new OfflineAudioContext(1, 1, 16000);
  const audio = await decoder.decodeAudioData(await recording.arrayBuffer());
  const n = Math.min(960000, audio.length);
  const offset = local ? 0 : 44;
  const bytes = new DataView(new ArrayBuffer(offset + n * 2));
  if (!local) {
    const tag = (at, text) => [...text].forEach((c,i)=>bytes.setUint8(at+i,c.charCodeAt(0)));
    tag(0,'RIFF'); tag(8,'WAVEfmt '); tag(36,'data');
    for (const [at,value] of [[4,36+n*2],[16,16],[24,16000],[28,32000],[40,n*2]])
      bytes.setUint32(at,value,true);
    for (const [at,value] of [[20,1],[22,1],[32,2],[34,16]]) bytes.setUint16(at,value,true);
  }
  const channel = audio.getChannelData(0);
  for (let i=0;i<n;i++) bytes.setInt16(offset+2*i,Math.max(-1,Math.min(1,channel[i]))*32767,true);
  return new Blob([bytes], {type:local ? 'audio/pcm' : 'audio/wav'});
}

const modelPath = '/api/stt/parakeet';
async function request(path, signal, method='GET') {
  const response = await fetch(path, {signal, method, credentials:'same-origin', cache:'no-store'});
  if (!response.ok) throw new Error('Speech service unavailable.');
  return response;
}

export function mountDictation(host, fields, signal, isCurrent) {
  host.innerHTML = '<summary>Dictation</summary><select aria-label="Dictation destination" style="max-width:100%"></select> ' +
    '<button type="button" disabled>Record</button> <button type="button" hidden>Cancel</button>' +
    '<p role="status"></p><textarea hidden aria-label="Review transcript" style="width:100%;box-sizing:border-box"></textarea>' +
    '<button type="button" hidden>Insert transcript</button>' +
    '<p>Parakeet runs on the Open Clank host. Download from Hugging Face · 671 MB · NVIDIA Parakeet TDT v3, istupakov INT8, CC BY 4.0</p>' +
    '<button type="button" disabled>Download Parakeet</button><progress hidden max="1"></progress><p role="status"></p>';
  const [destination,record,cancel,status,review,insert,model,progress,info] =
    host.querySelectorAll('select,button,p[role],textarea,progress');
  const targets = fields.filter(Boolean);
  let target = targets[0], current, pending, local, remote;
  const usable = () => isCurrent() && target?.isConnected && !target.disabled && !target.readOnly;
  const refresh = () => {
    if (!current) record.disabled = !usable() || !destination.value ||
      (destination.value === 'local' && (!local?.runtime || !local?.installed));
    if (!current) record.textContent = 'Record for ' + (target?.getAttribute('aria-label') || target?.labels?.[0]?.firstChild?.textContent?.trim() || target?.placeholder || 'selected field');
  };
  const stop = job => {
    clearTimeout(job.timer);
    if (job.recorder?.state === 'recording') job.recorder.stop();
    job.stream?.getTracks().forEach(track => track.stop());
  };
  function discard() {
    if (!current) return;
    const job = current;
    current = null;
    job.controller.abort();
    stop(job);
    review.hidden = insert.hidden = cancel.hidden = true;
    review.value = status.textContent = '';
    destination.disabled = false;
    refresh();
  }
  const active = job => current === job && !signal.aborted && host.isConnected && usable() && target === job.target;
  document.addEventListener('focusin', event => {
    if (targets.includes(event.target)) {
      if (target !== event.target) discard();
      target = event.target;
      refresh();
    } else if (!host.contains(event.target)) discard();
  }, {signal});
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (current || pending)) {
      event.preventDefault(); event.stopPropagation(); discard(); pending?.abort();
    }
  }, {signal, capture:true});
  const leave = () => { discard(); pending?.abort(); };
  for (const name of ['pagehide','popstate','hashchange']) window.addEventListener(name,leave,{signal});
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) discard(); },{signal});
  signal.addEventListener('abort',leave,{once:true});
  cancel.onclick = discard;
  insert.onclick = () => {
    if (!current || !active(current)) return;
    const text = review.value;
    const end = target.selectionEnd ?? target.value.length;
    const gap = end && !/\s$/.test(target.value.slice(0,end)) ? ' ' : '';
    if (target.maxLength >= 0 && target.value.length + gap.length + text.length > target.maxLength) {
      status.textContent = 'Shorten the transcript to fit this field.'; return;
    }
    target.setRangeText(gap + text, end, end, 'end');
    discard();
    target.dispatchEvent(new Event('input',{bubbles:true}));
    target.focus();
  };
  record.onclick = async () => {
    if (current) { stop(current); return; }
    if (!usable()) return;
    const job = current = {target, controller:new AbortController(), local:destination.value === 'local',
      pin:destination.selectedOptions[0]?.dataset.pin};
    const fail = err => {
      if (current !== job) return;
      discard();
      status.textContent = err.message || 'Could not record speech.';
    };
    destination.disabled = record.disabled = true;
    cancel.hidden = false;
    try {
      if (!job.local && !job.pin) throw new Error('Choose a destination before recording.');
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Microphone unavailable. Use HTTPS or localhost.');
      const stream = await navigator.mediaDevices.getUserMedia({audio:true});
      job.stream = stream;
      if (!active(job)) { stop(job); return; }
      const recorder = job.recorder = new MediaRecorder(stream);
      const parts = [];
      recorder.ondataavailable = event => parts.push(event.data);
      recorder.onerror = () => fail(new Error('Microphone recording failed.'));
      recorder.onstop = async () => {
        stop(job);
        if (!active(job)) return;
        record.disabled = true;
        status.textContent = 'Transcribing…';
        try {
          const audio = await monoAudio(new Blob(parts),job.local);
          if (!active(job)) return;
          const text = await transcribeOnServer(audio, {signal:job.controller.signal,
            parakeet:job.local, destinationPin:job.pin});
          if (!active(job)) return;
          if (!text) throw new Error('No speech detected.');
          status.textContent = 'Review before inserting.';
          review.value = text;
          review.hidden = insert.hidden = false;
          review.focus();
        } catch (err) { fail(err); }
      };
      recorder.start();
      job.timer = setTimeout(()=>stop(job),60000);
      record.disabled = false;
      record.textContent = 'Stop recording';
      status.textContent = 'Recording up to 60 seconds.';
    } catch (err) { fail(err); }
  };
  const disclosure = document.createElement('p');
  destination.after(disclosure);
  destination.onchange = () => {
    disclosure.textContent = destination.value === 'managed' ? destination.selectedOptions[0].textContent : '';
    refresh();
  };
  function modelState() {
    model.disabled = !local || !(local.runtime || local.installed);
    model.textContent = local?.installed ? 'Remove Parakeet' : 'Download Parakeet';
    destination.options[1].disabled = !local?.runtime || !local?.installed;
    refresh();
  }
  model.onclick = async () => {
    if (pending) { pending.abort(); return; }
    if (!isCurrent()) return;
    discard();
    pending = new AbortController();
    info.textContent = '';
    model.textContent = local.installed ? 'Removing…' : 'Cancel download';
    model.disabled = local.installed;
    if (destination.value === 'local') record.disabled = true;
    try {
      const res = await request(modelPath,pending.signal,local.installed ? 'DELETE' : 'POST');
      if (local.installed) {
        local.installed = false;
        if (destination.value === 'local') destination.value = '';
      } else {
        progress.hidden = false;
        let buffer = '';
        for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop();
          for (const line of lines) {
            const item = JSON.parse(line);
            if (item.error) throw new Error(item.error);
            if (item.installed) local.installed = true;
            if (item.received) progress.value = item.received / local.size;
          }
        }
        if (!local.installed) throw new Error('Download interrupted.');
      }
    } catch (err) { info.textContent = pending.signal.aborted ? 'Cancelled.' : err.message; }
    finally { pending = null; progress.hidden = true; modelState(); }
  };
  destination.add(new Option('Choose a speech destination',''));
  destination.add(new Option('Parakeet · Open Clank host only','local'));
  destination.options[1].disabled = true;
  host.addEventListener('toggle',async () => {
    if (!host.open) { discard(); return; }
    refresh();
    if (!isCurrent() || (local && remote)) return;
    const read = path => request(path,signal).then(r=>r.json()).catch(()=>null);
    [local,remote] = await Promise.all([read(modelPath),read('/api/stt/stats')]);
    if (signal.aborted) return;
    if (remote?.provider === 'managed' && remote.destination_pin && destination.options.length === 2) {
      const option = new Option('Send to ' + remote.destination + ' · ' + remote.model,'managed');
      option.dataset.pin = remote.destination_pin;
      destination.add(option);
    }
    info.textContent = !local?.runtime ? 'Parakeet unavailable. Install optional onnx-asr CPU support on the host.' : '';
    modelState();
  },{signal});
}
