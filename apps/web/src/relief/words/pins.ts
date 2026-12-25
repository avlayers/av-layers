/** The things you came for: launches with their calls, the turnpoints of a route, and where you land. */
import { sayCall, type Pos, type Spot } from '@av/pilot';
import { iconSvg, markSvg } from '@av/ui';
import { S } from '../../core/state.ts';
import { kindOf, lookNow, type Look } from '../../core/world.ts';
import { launchesInView } from '../../map/launches.ts';
import { footOf } from '../things/index.ts';
import type { Sheet } from './sheet.tsx';

const numberSvg = (i: number): string =>
  `<svg width="17" height="17" viewBox="0 0 17 17"><text x="8.500" y="13.500" font-size="14" font-weight="800" text-anchor="middle" fill="currentColor">${i}</text></svg>`;
function turnSvg(i: number, last: number): string {
  if (i === 0) return iconSvg('glide', 17, 2.6);
  return i === last ? iconSvg('flag', 15, 2.8) : numberSvg(i);
}
function turnpoints(sheet: Sheet): void {
  const { points } = S.route;
  points.forEach((at, i) =>
    sheet.pin({
      id: `turn${i}`,
      at,
      z: sheet.kit.world.land(...at),
      art: turnSvg(i, points.length - 1),
      name: `Turnpoint ${i}`,
      act: `route-pick:${i}`,
      kind: 'turn'
    })
  );
}
const OPEN = 29;
const OTHER = 24;
function launch(sheet: Sheet, spot: Spot, { call }: Look, size: number): void {
  sheet.pin({
    id: spot.id,
    at: spot.at,
    z: footOf(sheet.kit, spot),
    art: markSvg(kindOf(call), size, call.soft),
    name: `${spot.name}, ${sayCall(call)}`,
    act: `pin:${spot.id}`
  });
}
/** Half the room a launch needs beside the others, px. */
const ROOM = 12;
function launches(sheet: Sheet): void {
  const { kit, room } = sheet;
  for (const { spot, look } of launchesInView()) {
    if (!kit.world.inside(...spot.at)) continue;
    const point = sheet.at(spot.at, footOf(kit, spot));
    if (!point) continue;
    const [x, y] = point;
    if (room.free([x - ROOM, y - ROOM, x + ROOM, y + ROOM])) launch(sheet, spot, look, OTHER);
  }
}
/** `landing` is where the open launch or glide ends. */
export function pins(sheet: Sheet, landing: Pos | null): void {
  const { pane, site } = S;
  const isOpen = (pane === 'launch' || pane === 'glide') && site !== null;
  if (pane === 'route') turnpoints(sheet);
  else if (isOpen) {
    /* on launch the eye is where the mark would be */
    if (!sheet.kit.standing) launch(sheet, site, lookNow(site), OPEN);
  } else launches(sheet);
  if (!landing) return;
  const z = sheet.kit.world.land(...landing);
  const art = iconSvg('flag', 17, 2.6);
  sheet.pin({ id: 'goal', at: landing, z, art, name: 'Landing', act: 'none', kind: 'landing' });
}
