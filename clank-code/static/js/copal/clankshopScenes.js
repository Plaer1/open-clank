// Original Clankshop artwork. Scene geometry is independent of actor and turn state.
const ink = 'var(--clanker-outline,#0e0f12)';
const base = 'var(--bg,#191a1e)';
const well = 'var(--clanker-well,#15161a)';
const panel = 'var(--panel,#25272c)';
const raised = 'var(--clanker-raised,#34373e)';
const edge = 'var(--border,#555a62)';
const paper = 'var(--fg,#fff4d6)';
const gold = 'var(--accent-primary,#f6be48)';
const sky = 'var(--clanker-sky,#62c7e8)';
const coral = 'var(--color-error,#ff776e)';

function bolts(points) {
  return points.map(([x,y]) => `<circle cx="${x}" cy="${y}" r="3.5" fill="${ink}"/><path d="M${x-1.7} ${y+1.7}l3.4-3.4" stroke="${edge}" stroke-width="1.3"/>`).join('');
}

const stationArt = [
  // Optical gantry with scan bed and samples.
  `<path d="M13 78V26L34 7h131l18 19v52M31 72V31h134v41" fill="none" stroke="${sky}" stroke-width="9"/>
  <path d="M27 75h144v14H27zM37 73l20-15h86l20 15" fill="${raised}" stroke="${ink}" stroke-width="4"/>
  <path d="M83 25h34v14H83z" fill="${sky}"/><path d="M92 42 75 69h50l-17-27" fill="${sky}" opacity=".22"/>
  <path d="M67 63h15v10H67zm45 0h15v10h-15z" fill="${gold}" stroke="${ink}" stroke-width="2"/>`,
  // Twin assembly press with carriage, tooling and loose stamped flanges.
  `<path d="M17 86V18L29 6h142l12 12v68H17Z" fill="${raised}" stroke="${ink}" stroke-width="5"/>
  <path d="M28 28h144v47H28Z" fill="${well}"/>
  <path d="M52 19h29v34H52zm66 0h29v34h-29z" fill="${gold}" stroke="${ink}" stroke-width="3"/>
  <path d="M66 51v10m66-10v10M53 62h26m40 0h26" stroke="${paper}" stroke-width="5"/>
  <path d="M27 77h146m-134-6h49m21 0h49" stroke="${gold}" stroke-width="4"/>`,
  // Test rig with spoke meter and a wired workpiece.
  `<path d="M17 86V28L35 7h114l34 25v54Z" fill="${raised}" stroke="${ink}" stroke-width="5"/>
  <circle cx="62" cy="47" r="28" fill="${well}" stroke="${edge}" stroke-width="4"/>
  <path d="M43 54a20 20 0 0 1 39-5M62 49l11-12" fill="none" stroke="${sky}" stroke-width="3"/>
  <path d="M103 24h57v22h-57z" fill="${well}"/><path d="m109 36 9-5 8 10 9-13 16 7" fill="none" stroke="${gold}" stroke-width="2"/>
  <path d="M124 47v12q0 9 12 9h19m-15-8h18v18h-18z" fill="none" stroke="${sky}" stroke-width="4"/>`,
  // Parts bins and adjustable lift.
  `<path d="M15 53h170v11H15zm13 12v21h10V65m124 0v21h10V65" fill="${edge}" stroke="${ink}" stroke-width="3"/>
  <path d="M24 24h43l-7 27H32Zm52 0h43l-7 27H84Z" fill="${gold}" stroke="${ink}" stroke-width="3"/>
  <path d="M35 33h20m32 0h20M132 51l29-34m-30 0 29 34m-31-35h36" stroke="${sky}" stroke-width="5"/>`,
];

const stages = ['Inspection', 'Assembly', 'Calibration', 'Workbench'];

// Replay borrows the factory machinery, never the live workers or their signals.
// All interpolation here is static artwork or a validated numeric gauge width.
export function dailyWorkshopScene(row, activityMax, toolMax) {
  const gauges = [
    ['human', 3, gold, activityMax, 'M-5 5v-1a5 4 0 0 1 10 0v1M0-1a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5'],
    ['completed', 1, 'var(--color-success,#49bc87)', toolMax, 'M-5 0l3 4 7-8'],
    ['failed', 2, coral, toolMax, 'M-4-4l8 8M4-4l-8 8'],
  ];
  return `<svg viewBox="0 0 270 76" aria-hidden="true" focusable="false">
    <rect width="270" height="76" rx="8" fill="${well}"/>
    ${gauges.map(([key, station, color, max, icon], i) => {
      const value = row[key];
      const known = Number.isSafeInteger(value) && value >= 0 && Number.isFinite(max) && max > 0;
      const width = known ? 47 * Math.min(1, value / max) : 0;
      return `<g transform="translate(${4 + i * 89} 4)" data-gauge="${key}" data-state="${known ? 'known' : 'unknown'}">
        <rect width="84" height="68" rx="5" fill="${panel}" stroke="${edge}"/>
        <g transform="translate(2 1) scale(.4)" opacity="${known ? 1 : .45}">${stationArt[station]}</g>
        <path d="M6 39h72" stroke="${edge}" stroke-width="2"/>
        <path d="${icon}" transform="translate(14 52)" stroke="${paper}" stroke-width="2" fill="none" stroke-linecap="round"/>
        <rect x="26" y="46" width="51" height="12" rx="3" fill="${well}" stroke="${edge}" ${known ? '' : 'stroke-dasharray="3 3"'}/>
        ${known
          ? `<rect x="28" y="48" width="${width}" height="8" rx="2" fill="${color}"/>`
          : `<path d="M46 52h11" stroke="${paper}" stroke-width="2"/>`}
      </g>`;
    }).join('')}
  </svg>`;
}
const bays = [
  ['Dispatch', 'M2 14h31m-11-9 11 9-11 9'],
  ['Attention', 'M18 2v15m0 5v3'],
  ['Recharge', 'M20 1 9 16h10l-3 12 13-16H18Z'],
  ['Repair', 'm5 24 13-13m-4-7 4 7 7 3 7-7M7 21l5 5'],
];

// Station artwork and its actors share a two-column floor plan.
export function stationOrigin(index, service = false) {
  return { x: 16 + (index % 2) * 232,
    y: (service ? 734 : 112) + Math.floor(index / 2) * (service ? 150 : 302) };
}

// Four local light samples, interpolated across midnight. No scene clock.
export function factoryLight(date) {
  const hour = date.getHours() + date.getMinutes() / 60;
  const samples = [
    ['#162342','#554665','#ffc763','#8aa4cf'],
    ['#df9079','#ffd8a1','#ffe395','#fff1d6'],
    ['#73bedc','#e3f5ff','#fff0bc','#c2ebff'],
    ['#8e6b9f','#ffa071','#ffbc59','#f7adb1'],
  ];
  const index = Math.floor(hour / 6);
  return samples[index].map((from, i) =>
    `color-mix(in srgb, ${from}, ${samples[(index + 1) % 4][i]} ${(hour % 6 / 6 * 100).toFixed(2)}%)`);
}

export function factoryLandmark() {
  return `<g class="cs-landmark" aria-hidden="true" pointer-events="none" stroke-linejoin="round" stroke="${ink}" stroke-width="2.5">
    <rect x="1" y="1" width="118" height="78" rx="9" fill="var(--cs-sky,#73bedc)"/>
    <path d="M3 44Q22 26 50 38T117 33V70H3Z" fill="var(--cs-haze,#e3f5ff)" stroke="none"/>
    <path d="M14 48V17h8v31m8 0V7h8v41m8 0V13h8v35" fill="${raised}"/>
    <path d="M12 18h12m4-10h12m4 6h12" stroke="${gold}" stroke-width="4"/>
    <path d="M6 75V46l32-18v17l32-18v17l31-18v19h13v30Z" fill="${panel}"/>
    <path d="M60 74V59a12 12 0 0124 0v15Z" fill="var(--cs-lamp,#ffbc59)"/>
    <path d="M64 59q0-8 8-8" stroke="var(--cs-reflection,#fff)" fill="none" stroke-width="4"/>
    <path d="M72 48v26M60 61h24M91 55h17m-17 7h17m-17 7h17" stroke="${ink}"/>
    <circle cx="32" cy="55" r="17" fill="${gold}"/>
    <path d="M19 55q13-17 26 0-13 17-26 0Z" fill="${ink}"/>
    <circle cx="32" cy="55" r="6" fill="${sky}" stroke="none"/>
    <circle cx="30" cy="53" r="2" fill="${paper}" stroke="none"/>
  </g>`;
}

export function factoryBackdrop() {
  // Keep the two deck rows aligned with stationPoint. No lights animate or
  // imply work here. All activity indicators belong to real worker sprites.
  const deck = y => `<g transform="translate(0 ${y})">
    <path d="M5 -5h206v24H5Z" fill="${panel}"/>
    <path d="M6 0h204M6 18h204" stroke="${edge}" stroke-width="2"/>
    <g class="cs-lit-bench" display="none">
      <path d="M7-3l10-12h180l12 12v4H7Z" fill="${raised}" stroke="${ink}" stroke-width="2"/>
      <path d="M18-12h178M9 19h198" stroke="${gold}" stroke-width="4"/>
      <path d="M17-10h180l9 9H9Z" fill="${gold}" opacity=".22"/>
      <path d="M17-12h180" stroke="${paper}" stroke-width="1.5"/>
    </g>
    ${[32,82,132,182].map(x => `<ellipse cx="${x}" rx="21" ry="5" fill="${raised}" stroke="${edge}"/>`).join('')}
  </g>`;
  // Mirror the control panels and folded arms outside the worker rows.
  const equipment = `<g stroke-linejoin="round">
    <g class="cs-station-console" display="none">
      <path d="M6 46h32v44H6Z" fill="${raised}" stroke="${ink}" stroke-width="3"/>
      <path d="M8 50h28v22H8Z" fill="${well}" stroke="${sky}" stroke-width="3"/>
      <circle cx="22" cy="61" r="6" fill="none" stroke="${sky}" stroke-width="3"/>
      <path d="M12 81h12m3 0h5" stroke="${gold}" stroke-width="5"/>
    </g>
    <g class="cs-station-arm" display="none">
      <path d="M8 30h48v8H8Z" fill="${gold}" stroke="${ink}" stroke-width="2"/>
      <path d="M19 33 45 46l15 25" stroke="${ink}" stroke-width="13" fill="none"/>
      <path d="M19 33 45 46l15 25" stroke="${gold}" stroke-width="7" fill="none"/>
      <circle cx="45" cy="46" r="7" fill="${raised}" stroke="${gold}" stroke-width="4"/>
      <path d="m50 81 4-10h13l4 10" fill="none" stroke="${paper}" stroke-width="4"/>
    </g>
  </g>`;
  const conduit = (y,accent) => `<g transform="translate(16 ${y})">
    <path d="M0 0h448" stroke="${ink}" stroke-width="12"/>
    <path d="M0 0h448" stroke="${accent}" stroke-width="5"/>
    <path d="M13 0h422" stroke="${raised}" stroke-width="12" stroke-dasharray="11 42"/>
  </g>`;
  return `<rect width="480" height="1036" rx="20" fill="${well}" stroke="${edge}" stroke-width="4"/>
  <g stroke-linejoin="round" stroke="${ink}" stroke-width="4">
    <path d="M12 37 37 12h406l25 25v43H12Z" fill="${raised}"/>
    <path d="M99 23h282l18 19v25H81V42Z" fill="${base}"/>
    <path d="M26 42 42 26h23l11 11v18L64 67H37L26 56Z" fill="${gold}"/>
    <path d="M34 41h33v12l-6 6H40l-6-6Z" fill="${ink}"/>
    <path d="M44 45v7m13-7v7" stroke="${sky}" stroke-linecap="round"/>
    <g transform="translate(385 18) scale(.66)">${factoryLandmark()}</g>
  </g>
  <text x="240" y="56" text-anchor="middle" fill="${paper}" font-size="27" font-weight="800" letter-spacing="4">CLANK WORKS</text>
  ${conduit(95,gold)}
  ${stages.map((name,i) => {
    const {x,y} = stationOrigin(i);
    const accent = i===0 || i===2 ? sky : gold;
    return `<g data-workshop-station="${i}" direction="ltr" transform="translate(${x} ${y})">
      <path d="M0 12 12 0h192l12 12v264l-14 14H14L0 276Z" fill="${base}" stroke="${edge}" stroke-width="3"/>
      <path d="M2 13 13 2h190l11 11v15H2Z" fill="${raised}"/>
      <path d="M5 28h206v66H5Z" fill="${accent}" opacity=".09"/>
      <path d="M12 28h23l12 65H12Zm192 0h-23l-12 65h35Z" fill="${panel}"/>
      <path d="M14 39h19m-19 9h20m-20 9h22m166-18h-19m19 9h-20m20 9h-22" stroke="${edge}" stroke-width="4"/>
      <path d="M12 26h192M9 95h198M9 179h198" stroke="${accent}" stroke-width="3"/>
      <text x="13" y="20" fill="${paper}" font-size="16" font-weight="800" letter-spacing="1">${name.toUpperCase()}</text>
      <g transform="translate(40 30) scale(.68)">${stationArt[i]}</g>
      ${equipment}<g transform="translate(216 0) scale(-1 1)">${equipment}</g>
      ${deck(152)}${deck(247)}
      <path d="M20 270h176l-10 14H30Z" fill="${raised}"/>
      <path d="M62 277h92" stroke="${edge}" stroke-width="6" stroke-dasharray="5 6"/>
      ${bolts([[199,14],[200,275],[16,275]])}
    </g>`;
  }).join('')}
  ${conduit(719,sky)}
  ${bays.map(([label,glyph],i) => {
    const {x,y} = stationOrigin(i,true);
    const accent = [sky,gold,sky,coral][i];
    return `<g data-workshop-station="${i+4}" direction="ltr" transform="translate(${x} ${y})">
      <path d="M2 15 16 1h183l16 14v118l-10 10H12L2 133Z" fill="${base}" stroke="${edge}" stroke-width="3"/>
      <path d="M4 16 17 3h181l15 13v11H4Z" fill="${raised}"/>
      <path d="M4 28h209v105H4Z" fill="${accent}" opacity=".055"/>
      <path d="M7 29h202M7 47V29m202 18V29M7 115v13h14m174 0h14v-13" fill="none" stroke="${accent}" stroke-width="3"/>
      <path d="${glyph}" transform="translate(174 5) scale(.72)" fill="none" stroke="${accent}" stroke-linecap="round" stroke-width="4"/>
      <text x="15" y="21" fill="${paper}" font-size="16" font-weight="800" letter-spacing="1">${label.toUpperCase()}</text>
    </g>`;
  }).join('')}`;
}

export function factoryRobot({colour, phase, room, state}) {
  const shell = /^#[a-f\d]{6}$/i.test(colour) ? colour : gold;
  const resting = ['idle', 'unavailable', 'done'].includes(state);
  const charging = phase === 'charge';
  const imprint = phase === 'stamp';
  const released = phase === 'landing';
  const toolAngle = charging ? -36 : imprint ? 32 : 0;
  const sensor = resting ? `<path d="M-7-49h14" stroke="${edge}" stroke-width="3"/>`
    : `<circle cy="-50" r="5.5" fill="${sky}"/><circle cx="-1.5" cy="-52" r="1.6" fill="${paper}" stroke="none"/>`;
  const tool = room === 'intake'
    ? `<path d="M17-34h11v16H17Z" fill="${sky}"/><path d="M20-30h5m-5 4h5" stroke="${ink}" stroke-width="1.5"/>`
    : `<path d="M18-34h9v11l-5 4-4-4Z" fill="${gold}"/><path d="M22-19v7" stroke="${paper}" stroke-width="3"/>`;
  return `<ellipse cy="-2" rx="25" ry="5" fill="${ink}" opacity=".42"/>
  <g stroke="${ink}" stroke-width="2.5" stroke-linejoin="round">
    <path d="M-16-17h11v12l-3 3h-11v-5zm21 0h11l3 10v5H8L5-5Z" fill="${edge}"/>
    <path d="M-13-39-21-34l-4 12 5 4 7-9m26-12 10 4 3 11-5 5-7-10" fill="${raised}"/>
    <path d="M-12-42h24l6 8-3 17-7 5H-8l-7-5-3-17Z" fill="${shell}"/>
    <path d="M-21-59-13-69H9l12 10v12l-9 8h-25l-8-8Z" fill="${shell}"/>
    <path d="M-15-57h30v10l-5 4h-20l-5-4Z" fill="${well}"/>
    <path d="M-5-66v-6h11" fill="none" stroke="${edge}" stroke-width="3"/>
    <circle cx="7" cy="-72" r="2.8" fill="${sky}"/>
    ${sensor}
    <path d="m-7-26 5 4 8-8" fill="none" stroke="${well}" stroke-width="3"/>
    ${resting ? '' : `<g transform="rotate(${toolAngle} 21 -29)">${tool}</g>`}
  </g>
  ${imprint || released ? `<path d="m23-13 3-4m3 7 4-1m-8 3 2 4" stroke="${gold}" stroke-width="2.5" stroke-linecap="round"/>` : ''}
  ${released ? driftPickupAtBench() : ''}`;
}

function driftPickupAtBench() {
  return `<path d="m21-10 7-4 7 4v6l-7 4-7-4Z" fill="${gold}" stroke="${ink}" stroke-width="2"/>`;
}

export function driftBackdrop() {
  // Each rib frames the exit. Keep the floor clear for the moving lane markers.
  const rib = `<path d="M0 175V77L72 0H288L360 77V175H335V88L277 25H83L25 88V175Z"
      fill="${raised}" stroke="${ink}" stroke-width="4"/>
    <path d="M13 160V83L78 12H282L347 83V160" fill="none" stroke="${edge}" stroke-width="8"/>
    <path d="M13 145V95M26 69L66 25M94 12H145M215 12H266M294 25L334 69M347 95V145"
      stroke="${sky}" stroke-width="5"/>
    ${bolts([[12,83],[78,12],[282,12],[348,83]])}`;
  return `<rect width="360" height="640" fill="${well}"/>
  <path d="M0 0H360V240L228 148H132L0 240Z" fill="${panel}"/>
  <path d="M0 0L162 135M360 0L198 135M0 96L144 138M360 96L216 138" stroke="${ink}" stroke-width="11"/>
  <path d="M0 0L162 135M360 0L198 135" stroke="${gold}" stroke-width="4"/>
  <path d="M117 149V117L145 91H215L243 117V149Z" fill="${sky}" stroke="${ink}" stroke-width="6"/>
  <path d="M119 143V125H241V143Z" fill="${paper}" opacity=".5"/>
  <g transform="translate(147 98) scale(.55)">${factoryLandmark()}</g>
  <g transform="translate(111 80) scale(.383)">${rib}</g>
  <g transform="translate(70 49) scale(.611)">${rib}</g>
  ${rib}
  <g stroke="${ink}" stroke-width="3" stroke-linejoin="round">
    <path d="M151 0H209V21L198 32H162L151 21Z" fill="${gold}"/>
    <path d="M158 5H202V18L196 24H164L158 18Z" fill="${well}"/>
    <circle cx="180" cy="14" r="6" fill="${sky}"/>
  </g>
  <path d="M168 62L180 55L192 62M173 89L180 85L187 89" stroke="${gold}" stroke-width="3" fill="none"/>
  <path d="M0 234 122 134h27L0 455Zm360 0L238 134h-27l149 321Z" fill="${raised}" stroke="${edge}" stroke-width="3"/>
  <path d="M0 290 129 145M360 290 231 145" stroke="${sky}" stroke-width="4" stroke-dasharray="17 10"/>
  <path d="M0 425 63 308m-63 202 34-78m326-7-63-117m63 202-34-78" stroke="${edge}" stroke-width="2"/>
  <path d="M0 135h56v37H0m360-37h-56v37h56" fill="${gold}" stroke="${ink}" stroke-width="3"/>
  <path d="m8 138 19 31m4-31 19 31m302-31-19 31m-4-31-19 31" stroke="${ink}" stroke-width="5"/>`;
}

export function driftCityBackdrop() {
  return `<defs>
    <linearGradient id="cs-mega-sky" x2="0%" y2="100%">
      <stop stop-color="var(--cs-sky,#73bedc)"/><stop offset=".45" stop-color="var(--cs-haze,#e3f5ff)" stop-opacity=".32"/>
      <stop offset=".84" stop-color="${coral}" stop-opacity=".68"/><stop offset="1" stop-color="${gold}"/>
    </linearGradient>
    <linearGradient id="cs-drift-sun" x2="0%" y2="100%">
      <stop stop-color="${paper}"/><stop offset=".28" stop-color="${gold}"/>
      <stop offset="1" stop-color="${coral}"/>
    </linearGradient>
    <pattern id="cs-city-lights" width="13" height="12" patternUnits="userSpaceOnUse">
      <path d="M2 3h5m1 5h2" stroke="${gold}" stroke-width="1.5"/>
      <path d="M9 3h2M2 8h3" stroke="${sky}" stroke-width="1.5"/>
    </pattern>
  </defs>
  <rect width="360" height="640" fill="${well}"/>
  <rect width="360" height="160" fill="url(#cs-mega-sky)"/>
  <path d="M14 43L89 9L26 42ZM261 53L322 26L271 52Z" fill="${sky}" opacity=".55"/>
  <path d="M112 29l2 6 5 2-5 2-2 6-2-6-5-2 5-2ZM264 11l1 4 4 1-4 1-1 4-1-4-4-1 4-1Z" fill="${paper}"/>
  <g transform="translate(193 85)">
    <circle r="69" fill="${gold}" opacity=".1"/>
    <circle r="60" fill="none" stroke="${gold}" opacity=".45"/>
    <path d="M-50 0A50 50 0 0 1 50 0ZM-50 3H50L49 10H-49ZM-48 14H48L46 20H-46ZM-44 24H44L40 30H-40ZM-36 35H36L31 39H-31Z" fill="url(#cs-drift-sun)"/>
  </g>
  <path d="M0 106L52 68L74 91L110 61L163 110L187 96L201 109L248 71L273 91L313 54L360 99V152H0Z" fill="${base}" opacity=".62"/>
  <path d="M110 61L163 110L138 98L125 82L114 83ZM248 71L224 103L229 94L219 95Z" fill="${gold}" opacity=".48"/>
  <defs><path id="cs-drift-skyline" d="M0 149V66h17v-7h13v8h11v36h13V82h8V64h13v15h9v37h14V98h17v21h15v-9h12v22h12v-8h11v16h12v-7h11v8h17v-17h12v-13h16v7h14V90h13v-8h13v21h15V74h15v-9h14v10h8v33h12V56h12v-7h12v100Z"/></defs>
  <use href="#cs-drift-skyline" fill="${raised}" stroke="${ink}" stroke-width="2"/>
  <use href="#cs-drift-skyline" fill="url(#cs-city-lights)" opacity=".72"/>
  <g transform="translate(62 56)" stroke="${ink}" stroke-width="2" stroke-linejoin="round">
    <path d="M-15 52L-5 5H5L15 52M-12 36L10 24H-10L12 36Z" fill="${panel}"/>
    <path d="M-20-5L-12-15H9L20-5V7L11 15H-12L-20 7Z" fill="${gold}"/>
    <path d="M-14-4H14V6L9 10H-9L-14 6Z" fill="${well}"/>
    <circle cy="2" r="5" fill="${sky}"/>
    <path d="M-6-20Q0-26 6-20M-11-25Q0-35 11-25" fill="none" stroke="${sky}"/>
  </g>
  <g transform="translate(245 69) scale(.99)">${factoryLandmark()}</g>
  <path d="M0 148h118l14 5h96l14 -5h118v10H0Z" fill="${panel}"/>
  <path d="M0 150h118m124 0h118" stroke="${coral}" stroke-width="2"/>`;
}

export function driftStorefronts() {
  const signs=['RADIO','TURBO','HI-FI','NITE'];
  const facades=signs.map((sign,i)=>{
    const h=[76,118,92,104][i], neon=['#ff80a8','#71e1ed','#ffa978','#d49df4'][i];
    const windows=Array.from({length:Math.floor((h-37)/13)},(_,floor)=>
      [12,26,40].map((x,j)=>`<rect x="${x}" y="${12-h+floor*13}" width="8" height="5" fill="${(j+floor+i)%3 ? '#ffe0aa' : '#41334c'}"/>`).join('')).join('');
    return `<g id="cs-facade-${i}" stroke-linejoin="round">
      <path d="M0 0v-${h}l9 -9h48v${h+8}Z" fill="#43394e" stroke="#211f30" stroke-width="2"/>
      <path d="M0 0v-${h}l9 -9v${h+9}Z" fill="#242235"/>${windows}
      <path d="M8 -25h48v9H8Z" fill="${neon}"/><path d="M15 -14h17V0H15Zm21 0h15v11H36Z" fill="#171d32"/>
      <path d="M8 -${h+8}h49M10 -2h47" stroke="#96869b" stroke-width="2"/>
      <path d="M16 -${h+9}v-13m-4 5h12" stroke="#60546e" stroke-width="2"/>
      <rect x="-2" y="-48" width="9" height="20" rx="1" fill="#252437" stroke="${neon}"/>
      <path d="M0 -43h5m-5 5h4m-4 5h5" stroke="${neon}"/>
      <path d="M13 -22h29m-29 3h20" stroke="#312a40"/><title>${sign}</title></g>`;
  }).join('');
  return `<defs>${facades}</defs>`+Array.from({length:18},()=>'<use href="#cs-facade-0"/>').join('');
}

export function driftCar() {
  const paint = 'currentColor';
  // Buddy's visor doubles as the rear glass. Mirror the fenders around the lane centre.
  const fender = `<path d="M26-15 38-24h9l-4 8-13 6Z" fill="${paint}"/>
    <path d="M26-16 38-9l6 13v19l-8 7H22l-8-12Z" fill="${paint}"/>
    <path d="M30-9 36-5l4 10-10-4Z" fill="#fff" opacity=".6" stroke="none"/>
    <path d="M11 10h30l-4 11H15Z" fill="${coral}"/>
    <path d="M17 14h18" stroke="#fff" stroke-width="2"/>
    <path d="M21 26h12v8H21Z" fill="${edge}"/>
    <g class="cs-exhaust" stroke="none" opacity="0">
      <path d="M21 33h12l-5 18Z" fill="${sky}"/>
      <path d="M24 33h6l-3 10Z" fill="#fff"/>
    </g>`;
  return `<ellipse cy="28" rx="49" ry="13" fill="${ink}" opacity=".55"/>
    <ellipse cy="31" rx="40" ry="7" fill="${paint}" opacity=".48"/>
    <g stroke="${ink}" stroke-width="3" stroke-linejoin="round">
      <path d="M-38-5h76v40H25v-4h-50v4h-13Z" fill="${ink}"/>
      <path d="M-33 6-25-33q3-12 14-12h22q11 0 14 12L33 6Z" fill="${gold}"/>
      <path d="M-15-40h30" stroke="#fff" opacity=".7"/>
      <path d="M-24-18q0-17 9-17h30q9 0 9 17v6q0 6-6 6h-36q-6 0-6-6Z" fill="${ink}"/>
      <path d="M-21-20l3-12h25L-4-20Z" fill="${sky}" opacity=".23" stroke="none"/>
      <path d="M-9-25v8m18-8v8" stroke="${sky}" stroke-width="6" stroke-linecap="round"/>
      <path d="M-32 1h64l-9 25h-46Z" fill="${raised}"/>
      ${fender}<g transform="scale(-1 1)">${fender}</g>
      <path d="M-44-5-13-2h26l31-3-3 8-30 4h-22l-30-4Z" fill="${paint}"/>
      <path d="M-9 15H9v8H-9Z" fill="${gold}"/>
      <path d="M-13 27v5m7-5v6m12-6v6m7-6v5" stroke="${edge}" stroke-width="2"/>
    </g>`;
}

const pickupShapes = {
  coil: `<circle r="13" fill="${sky}" stroke="${ink}" stroke-width="3"/><path d="M-6 2q0-9 8-8 8 2 3 8-4 4-6 0" fill="none" stroke="${well}" stroke-width="3" stroke-linecap="round"/>`,
  cell: `<rect x="-9" y="-13" width="18" height="26" rx="4" fill="${paper}" stroke="${ink}" stroke-width="3"/><path d="M2-8-4 1h5l-3 7 8-10H0Z" fill="${coral}" stroke="${ink}" stroke-width="1.2"/>`,
  star: `<path d="M0-16 5-6l11 2-8 8 1 11L0 9l-10 6 2-11-8-8 11-2Z" fill="${gold}" stroke="${ink}" stroke-width="3" stroke-linejoin="round"/><circle r="4" fill="${paper}"/>`,
};
export function driftPickup(kind) {
  const chip = `<path d="m0-16 13 7v17L0 16-13 8V-9Z" fill="${gold}" stroke="${ink}" stroke-width="3"/>
    <path d="M-11-8 0-14 11-8 0-2Z" fill="#fff" opacity=".55"/>
    <path d="m0-9 7 4v9L0 9-7 4v-9Z" fill="${well}"/><path d="M0-4v8m-4-4h8" stroke="${paper}" stroke-width="2"/>`;
  return `<ellipse cy="17" rx="14" ry="4" fill="${ink}" opacity=".45"/>
    <circle r="20" fill="${gold}" opacity=".24"/>
    ${Object.hasOwn(pickupShapes,kind) ? pickupShapes[kind] : chip}
    <path d="M11-22l2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" fill="#fff" stroke="${ink}" stroke-width="1"/>`;
}

export const driftHazard = () => `<ellipse cy="13" rx="24" ry="5" fill="${ink}" opacity=".55"/>
  <g stroke="${ink}" stroke-width="3" stroke-linejoin="round">
    <path d="M-22 10-17-10h34l5 20Z" fill="${coral}"/>
    <path d="M-17 7-10-7M10 7 17-7M-23 12h46" stroke-width="5"/>
    <path d="M-10-11-5-16H5l5 5V1L5 6H-5l-5-5Z" fill="${ink}"/>
    <path d="M-5-10 5 0m0-10L-5 0" stroke="#fff" stroke-width="4"/>
  </g>`;

export function idleHousing() {
  // The host turns this SVG clockwise. Draw the dynamo upright in a 380 × 640 frame.
  // Mirror one shoulder fitting around the hub. Skins leave the gauge and
  // installed contacts untouched so each remains readable on every finish.
  const finish = (name, paint, fitting) => `
    <g class="cs-idle-${name}" style="opacity:var(--cs-${name},0)">
      ${['','translate(380 0) scale(-1 1)','translate(0 640) scale(1 -1)','translate(380 640) scale(-1 -1)']
        .map(transform => `<g transform="${transform || 'translate(0 0)'}">${fitting}</g>`).join('')}
      <circle cx="190" cy="320" r="178" stroke="${paint}" stroke-width="6" fill="none"/>
    </g>`;
  const copper = 'color-mix(in srgb,var(--clanker-gold,#f6be48) 45%,var(--color-error,#ff776e))';
  const mint = 'var(--color-success,#8dd85d)';
  // Each new part closes one contact around the eye, starting at twelve o'clock.
  const contacts = Array.from({length:16}, (_, i) => `
    <g data-idle-part="${i}" transform="rotate(${i * 22.5} 190 320)">
      <rect x="164" y="146" width="52" height="19" rx="6" fill="${well}" stroke="${ink}" stroke-width="3"/>
      <rect x="167" y="149" width="46" height="13" rx="4" fill="${i % 4 === 3 ? sky : gold}"
        style="opacity:clamp(0,calc(var(--cs-idle-level,0) - ${i}),1)"/>
      <path d="M180 152h20" stroke="${paper}" opacity=".42" stroke-width="3"/>
    </g>`).join('');
  const gauge = (key, y, color) => `
    <g transform="translate(190 ${y})">
      <rect x="-126" y="-27" width="252" height="54" rx="15" fill="${raised}" stroke="${ink}" stroke-width="6"/>
      <rect x="-105" y="-17" width="210" height="34" rx="6" fill="${well}" stroke="${edge}" stroke-width="3"/>
      <g transform="rotate(90)">
        <rect class="cs-idle-${key}-signal" x="-13" y="-100" width="26" height="200" fill="${color}"/>
      </g>
      <path d="M-80-14v28m20-28v28m20-28v28m20-28v28m20-28v28m20-28v28m20-28v28m20-28v28m20-28v28"
        stroke="${well}" stroke-width="4"/>
      <path d="M-97-9H97" stroke="${paper}" stroke-width="3" opacity=".24"/>
      ${bolts([[-115,0],[115,0]])}
    </g>`;
  return `<svg viewBox="0 0 640 380" aria-hidden="true" focusable="false">
    <g transform="translate(0 380) rotate(-90)" stroke-linejoin="round">
      <path d="M82 592v34h61v-34m94 0v34h61v-34" fill="${raised}" stroke="${ink}" stroke-width="8"/>
      <path d="M48 573V115L96 67h188l48 48v458l-34 31H82Z" fill="${panel}" stroke="${ink}" stroke-width="8"/>
      <path d="M83 141h214v371H83z" fill="${well}" stroke="${edge}" stroke-width="4"/>
      ${[0,1].map(side => `<g transform="translate(${side * 380} 0) scale(${side ? -1 : 1} 1)">
        <path d="M43 257V90Q43 53 80 53h55M43 402v127q0 21 24 21" fill="none" stroke="${ink}" stroke-width="29"/>
        <path d="M43 257V90Q43 53 80 53h55" fill="none" stroke="${sky}" stroke-width="15"/>
        <path d="M43 402v127q0 21 24 21" fill="none" stroke="${gold}" stroke-width="15"/>
        <path d="M26 129h34v38H26zm0 337h34v38H26Z" fill="${raised}" stroke="${ink}" stroke-width="5"/>
        <path d="M31 139h24m-24 10h24M31 476h24m-24 10h24" stroke="${edge}" stroke-width="4"/>
        <path d="M87 185h27l16-16M87 455h27l16 16" fill="none" stroke="${gold}" stroke-width="5"/>
      </g>`).join('')}
      <g transform="translate(141 4) scale(.82)">${factoryLandmark()}</g>
      ${gauge('input',101,sky)}
      <circle cx="190" cy="320" r="182" fill="${raised}" stroke="${ink}" stroke-width="8"/>
        ${finish('copper', copper, `
          <path d="M25 62h36v81H25z" fill="${raised}" stroke="${ink}" stroke-width="6"/>
          <path d="M21 82l44-9m-44 28 44-9m-44 28 44-9m-44 28 44-9"
            fill="none" stroke="${copper}" stroke-linecap="round" stroke-width="13"/>
          <circle cx="43" cy="169" r="19" stroke="${ink}" stroke-width="5" fill="${copper}"/>
          <path d="M36 176l14-14" stroke="${ink}" stroke-width="6"/>`)}
        ${finish('glacier', sky, `
          <path d="M56 175 8 135l16-8L12 50l35 24 18-46 25 40-29 13Z"
            fill="${sky}" stroke="${ink}" stroke-width="6"/>
          <path d="M56 164 23 67l24 16 17-42Z" fill="${paper}" opacity=".69"/>
          <path d="M38 156l18 20-18 25-18-25Z" fill="${sky}" stroke="${ink}" stroke-width="5"/>`)}
        ${finish('aurora', mint, `
          <path d="M24 167Q4 12 115 30L96 52Q44 44 60 159Z"
            fill="${mint}" stroke="${ink}" stroke-width="6"/>
          <path d="M33 149Q20 40 95 41Q40 50 52 149Z" fill="${sky}"/>
          <path d="M44 125Q49 160 79 166Q49 171 44 204Q38 171 9 166Q38 160 44 125Z"
            fill="var(--clanker-gold,#f6be48)" stroke="${ink}" stroke-width="5"/>`)}
      <circle cx="190" cy="320" r="149" fill="${base}" stroke="${edge}" stroke-width="5"/>
      ${contacts}
      ${gauge('output',541,gold)}
      <path d="M112 584h156" stroke="${ink}" stroke-width="12" stroke-linecap="round"/>
      <path d="M112 584h156" stroke="${gold}" stroke-width="6" stroke-dasharray="9 12"/>
      ${bolts([[85,584],[295,584],[135,58],[245,58]])}
    </g>
  </svg>`;
}
