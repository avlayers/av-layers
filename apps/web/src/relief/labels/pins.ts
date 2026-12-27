/** Marks with a command: launches with their verdict, and the other marks of the flat map. */
import { callText, type Spot } from '@av/pilot';
import { markSvg } from '@av/ui';
import { assessNow, markOf } from '../../core/assessment.ts';
import { launchesInView, TAB_STOPS, type Shown } from '../../map/launches.ts';
import { standingMarks } from '../../map/standing.ts';
import { openTool, opening } from '../../map/tools.ts';
import { footOf } from '../objects/index.ts';
import { showsLaunches, type OpenView } from '../open.ts';
import type { LabelSheet } from './sheet.tsx';

const LOOKS = { open: { size: 'lg' }, near: { size: 'md' }, far: { size: 'sm', form: 'dot' } } as const;
function launch(sheet: LabelSheet, { spot, assessment: { call } }: Shown, look: keyof typeof LOOKS, isPassed = false) {
  const { size, ...form } = { form: undefined, ...LOOKS[look] };
  sheet.pin({
    ...{ id: spot.id, at: spot.at, isPassed, ...form },
    z: footOf(sheet.context, spot),
    art: markSvg(markOf(call), size, { soft: call.soft }),
    name: `${spot.name}, ${callText(call)}`,
    act: opening(spot.at, `pin:${spot.id}`)
  });
}
/** Half the space of a launch, px. */
const ROOM = 12;
function launches(sheet: LabelSheet, open: Spot | null): void {
  const { context, room } = sheet;
  let count = 0;
  for (const shown of launchesInView()) {
    const { spot } = shown;
    const point = spot.id === open?.id ? null : sheet.at(spot.at, footOf(context, spot));
    if (!point) continue;
    const [x, y] = point;
    if (!room.free([x - ROOM, y - ROOM, x + ROOM, y + ROOM])) continue;
    launch(sheet, shown, context.world.inside(...spot.at) ? 'near' : 'far', count >= TAB_STOPS);
    count++;
  }
}
/** All except the handles that only a drag uses, and the wing, which is not on the ground. */
function others(sheet: LabelSheet): void {
  const { world } = sheet.context;
  const marks = [...(openTool()?.marks?.() ?? []), ...standingMarks()];
  for (const mark of marks.filter(({ kind }) => kind !== 'middle' && kind !== 'wing'))
    if (world.ground(...mark.at) !== null) sheet.pin({ ...mark, z: world.land(...mark.at) });
}
export function pins(sheet: LabelSheet, view: OpenView): void {
  const { spot } = view;
  others(sheet);
  const open = spot?.kind === 'launch' ? spot : null;
  /* in the view from launch the camera is at the mark */
  if (open && !sheet.context.isFromLaunch) launch(sheet, { spot: open, assessment: assessNow(open) }, 'open');
  if (showsLaunches(view)) launches(sheet, open);
}
