/** Marks with a command: launches with their verdict, turnpoints, and the landing. */
import { callText, type Pos, type Spot } from '@av/pilot';
import { drawing, words } from '@av/sky/svg';
import type { MarkSize } from '@av/tokens';
import { iconSvg, markSvg } from '@av/ui';
import { assessNow, markOf, type Assessment } from '../../core/assessment.ts';
import { S } from '../../core/state.ts';
import { launchesInView } from '../../map/launches.ts';
import { footOf } from '../objects/index.ts';
import type { LabelSheet } from './sheet.tsx';

const numberSvg = (i: number): string =>
  drawing('', { width: 17, height: 17 }, words('pin-number', 8.5, 13.5, String(i), { size: 'md', anchor: 'middle' }));
function turnSvg(i: number, last: number): string {
  if (i === 0) return iconSvg('glide', 'sm');
  return i === last ? iconSvg('flag', 'xs') : numberSvg(i);
}
function turnpoints(sheet: LabelSheet): void {
  const { points } = S.route;
  points.forEach((at, i) =>
    sheet.pin({
      id: `turn${i}`,
      at,
      z: sheet.context.world.land(...at),
      art: turnSvg(i, points.length - 1),
      name: `Turnpoint ${i}`,
      act: `route-pick:${i}`,
      kind: 'turn'
    })
  );
}
function launch(sheet: LabelSheet, spot: Spot, { call }: Assessment, size: MarkSize): void {
  sheet.pin({
    id: spot.id,
    at: spot.at,
    z: footOf(sheet.context, spot),
    art: markSvg(markOf(call), size, { soft: call.soft }),
    name: `${spot.name}, ${callText(call)}`,
    act: `pin:${spot.id}`
  });
}
/** Half the space of a launch, px. */
const ROOM = 12;
function launches(sheet: LabelSheet): void {
  const { context, room } = sheet;
  for (const { spot, assessment } of launchesInView()) {
    if (!context.world.inside(...spot.at)) continue;
    const point = sheet.at(spot.at, footOf(context, spot));
    if (!point) continue;
    const [x, y] = point;
    if (room.free([x - ROOM, y - ROOM, x + ROOM, y + ROOM])) launch(sheet, spot, assessment, 'md');
  }
}
/** `landing` belongs to the open launch or glide. */
export function pins(sheet: LabelSheet, landing: Pos | null): void {
  const { pane, site } = S;
  const isOpen = (pane === 'launch' || pane === 'glide') && site !== null;
  if (pane === 'route') turnpoints(sheet);
  else if (isOpen) {
    /* in the view from launch the camera is at the mark */
    if (!sheet.context.isFromLaunch) launch(sheet, site, assessNow(site), 'lg');
  } else launches(sheet);
  if (!landing) return;
  const z = sheet.context.world.land(...landing);
  const art = iconSvg('flag', 'sm');
  sheet.pin({ id: 'goal', at: landing, z, art, name: 'Landing', act: 'none', kind: 'landing' });
}
