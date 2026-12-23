// Files panes share one audible stream. The owner aborts the preview on close.
let playing;
const t = source => window.openClankI18n?.t(source) ?? source;

function clock(seconds) {
  seconds = Math.max(0, Math.floor(seconds));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

// Read only small, uncompressed ID3v2.3/4 frames. No linked artwork, HTML or SVG.
async function readTags(url, signal, title, cover) {
  const limit = 256 * 1024;
  const response = await fetch(url, { signal, mode:'same-origin', headers:{Range:'bytes=0-262143'} });
  const size = Number(response.headers.get('content-length'));
  if (response.status !== 206 || !size || size > limit || response.headers.has('content-encoding')) {
    await response.body?.cancel();
    return;
  }
  const data = new Uint8Array(await response.arrayBuffer());
  const ascii = (start, end) => new TextDecoder('latin1').decode(data.subarray(start,end));
  if (signal.aborted || ascii(0,3) !== 'ID3' || ![3,4].includes(data[3]) || data[5]) return;
  const syncSize = start => data.subarray(start,start+4).reduce((value,n) => value*128+n,0);
  const end = Math.min(10 + syncSize(6), data.length);
  for (let i = 10; i+10 <= end;) {
    const id = ascii(i,i+4);
    const length = data[3] === 4 ? syncSize(i+4) : new DataView(data.buffer).getUint32(i+4);
    const flags = data[i+9];
    const start = i+10;
    i = start + length;
    if (!length || i > end) break;
    if (flags) continue;
    const encoding = data[start];
    if (id === 'TIT2' && length <= 1024 && encoding <= 3) {
      const decoder = new TextDecoder(['latin1','utf-16','utf-16be','utf-8'][encoding]);
      const name = decoder.decode(data.subarray(start+1,i)).replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g,'').trim();
      if (name) title.textContent = name;
    }
    if (id !== 'APIC' || cover.querySelector('img')) continue;
    const frame = data.subarray(start,i);
    const mimeEnd = frame.indexOf(0,1);
    if (mimeEnd < 1 || ![0,3].includes(frame[mimeEnd+1])) continue;
    let j = mimeEnd + 2;
    const step = encoding === 1 || encoding === 2 ? 2 : 1;
    while (j < frame.length && (frame[j] || (step === 2 && frame[j+1]))) j += step;
    const art = frame.subarray(j+step);
    const jpeg = art[0] === 255 && art[1] === 216 && art[2] === 255;
    if (!jpeg && ![137,80,78,71,13,10,26,10].every((v,k) => art[k] === v)) continue;
    const src = URL.createObjectURL(new Blob([art], {type:jpeg?'image/jpeg':'image/png'}));
    signal.addEventListener('abort', () => URL.revokeObjectURL(src), {once:true});
    const image = new Image();
    image.alt = '';
    image.onload = () => { if (!signal.aborted) cover.replaceChildren(image); };
    image.src = src;
    break;
  }
}

export function mountAudioPlayer({el, content, url, name, details, signal, previous, next, settings}) {
  const media = el('audio', {class:'files-preview-audio-engine', preload:'metadata', src:url, 'aria-label':name});
  const button = (label, action) => el('button', {type:'button', class:'files-preview-transport-button', text:t(label), onClick:action, disabled:action ? null : ''});
  const title = el('strong', {text:name, 'data-user-content':''});
  const cover = el('span', {class:'orb-audio-cover', 'aria-hidden':'true', text:'♫'});
  const meta = el('span', {class:'files-preview-meta', text:details});
  const error = el('span', {role:'status'});
  const time = el('span', {class:'files-preview-time', dir:'ltr', text:'0:00 / 0:00'});
  const seek = el('input', {type:'range', class:'files-preview-seek', min:0,max:0,value:0,step:0.1,'aria-label':t('Seek audio preview')});
  const volume = el('input', {type:'range', class:'files-preview-volume', min:0,max:1,value:settings.volume,step:0.05,'aria-label':t('Preview volume')});
  const mute = button('Mute', () => {
    if (!media.volume) { media.volume = 1; media.muted = false; }
    else media.muted = !media.muted;
  });
  const play = button('Play', async () => {
    if (!media.paused) return media.pause();
    playing?.pause();
    playing = media;
    try { await media.play(); }
    catch (e) { if (!signal.aborted && e.name !== 'AbortError' && !media.error) error.textContent = t('Audio playback was blocked'); }
  });
  const update = () => {
    const duration = Number.isFinite(media.duration) ? media.duration : 0;
    seek.disabled = !duration;
    seek.max = duration;
    seek.value = media.currentTime;
    const label = duration ? details + ' · ' + clock(duration) : details;
    if (meta.textContent !== label) meta.textContent = label;
    time.textContent = clock(media.currentTime) + (duration ? ' / −' : ' / ') + clock(duration-media.currentTime);
    seek.setAttribute('aria-valuetext',clock(media.currentTime));
  };
  const syncVolume = () => {
    settings.volume = media.volume;
    settings.muted = media.muted;
    volume.value = media.volume;
    const silent = media.muted || !media.volume;
    mute.textContent = silent ? t('Unmute') : t('Mute');
    mute.setAttribute('aria-pressed', String(silent));
  };
  media.volume = settings.volume;
  media.muted = settings.muted;
  syncVolume();
  update();
  media.onvolumechange = syncVolume;
  media.ondurationchange = media.ontimeupdate = update;
  media.onplay = () => { error.textContent = ''; play.textContent = t('Pause'); };
  media.onpause = () => { play.textContent = t('Play'); };
  media.onerror = () => { error.textContent = t('Audio unavailable or unsupported'); play.disabled = true; };
  seek.oninput = () => { media.currentTime = Number(seek.value); };
  volume.oninput = () => { media.volume = Number(volume.value); if (media.volume) media.muted = false; };
  const visibility = new ResizeObserver(() => { if (!content.getClientRects().length) media.pause(); });
  visibility.observe(content);
  signal.addEventListener('abort', () => {
    visibility.disconnect();
    if (playing === media) playing = null;
    media.onvolumechange = null;
    media.pause();
    media.removeAttribute('src');
    media.load();
  }, {once:true});
  content.classList.add('orb-audio');
  content.append(media, el('div',{class:'orb-audio-row'},cover,el('div',{},title,meta,error)),
    el('div',{class:'orb-audio-row'}, seek,time),
    el('div',{class:'files-preview-transport'},button('Previous track',previous),play,button('Next track',next),mute,volume));
  if (/\.mp3$/i.test(name)) void readTags(url, signal, title, cover).catch(() => {});
}
