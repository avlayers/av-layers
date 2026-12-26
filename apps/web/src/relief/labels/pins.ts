/** Marks with a command: launches with their verdict, and the other marks of the flat map. */
import { callText, type Spot } from '@av/pilot';
import type { MarkSize } from '@av/tokens';
import { markSvg } from '@av/ui';
import { assessNow, markOf, type Assessment } from '../../core/assessment.ts';
import { launchesInView } from '../../map/launches.ts';
import { standingMarks } from '../../map/standing.ts';
import { openTool } from '../../map/tools.ts';
import { footOf } from '../objects/index.ts';
import type { OpenView } from '../open.ts';
import type { LabelSheet } from './sheet.tsx';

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
/** All except the handles that only a drag uses. */
function others(sheet: LabelSheet): void {
  const { world } = sheet.context;
  for (const { act, ...mark } of [...(openTool()?.marks?.() ?? []), ...standingMarks()])
    if (mark.kind !== 'middle' && world.inside(...mark.at))
      sheet.pin({ ...mark, z: world.land(...mark.at), act: act ?? 'none' });
}
export function pins(sheet: LabelSheet, { kind, spot }: OpenView): void {
  others(sheet);
  if (spot?.kind === 'launch') {
    /* in the view from launch the camera is at the mark */
    if (!sheet.context.isFromLaunch) launch(sheet, spot, assessNow(spot), 'lg');
  } else if (!spot && kind !== 'route') launches(sheet);
}
