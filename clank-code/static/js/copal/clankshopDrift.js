import { factoryLandmark } from './clankshopScenes.js';

export function districtArt() {
  return `<g id="cs-facade-4" stroke-linejoin="round">
    <path d="M1 0v-64h82V0Z" fill="#43394e" stroke="#211f30" stroke-width="3"/>
    <g transform="translate(0 -112) scale(.7)">${factoryLandmark()}</g>
    <path d="M7 0v-37h47V0M61 0v-37h16V0" fill="#171d32"/>
    <path d="M10 -31h41m-41 7h41m-41 7h41m-41 7h41" stroke="#60546e" stroke-width="4"/>
    <path d="M1 -46h82" stroke="var(--drive-gold)" stroke-width="7"/>
    <path d="M4 -42l6-8m5 8 6-8m5 8 6-8m5 8 6-8m5 8 6-8m5 8 6-8m5 8 6-8" stroke="#211f30" stroke-width="4"/>
    <path d="M64 -33h10v11H64Z" fill="var(--cs-lamp,#ffbc59)"/>
  </g>`;
}

export function districtFacade(travel, pair, side) {
  // A building keeps its identity when it advances to the next depth slot.
  const block = Math.floor(travel) - pair;
  if ((block + (side < 0 ? 4 : 0)) % 10 === 0) return 4;
  return (block % 4 + 4) % 4;
}

export function paintDistrict(fields, road, still, visible) {
  fields.get('storefronts').classList.toggle('cs-busy-street', visible >= 3);
  const boost = !still && road.manual && road.glint > .32 && road.streak > 0 && road.streak % 5 === 0;
  fields.get('car-trails').classList.toggle('cs-exhaust', boost);
}
