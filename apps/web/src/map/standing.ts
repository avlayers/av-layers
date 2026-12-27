/** Marks beside the launches on every map: your position, a selected place, and the centre while its forecast stands for a view without launches. */
import { markSvg } from '@av/ui';
import { assessNow, markOf } from '../core/assessment.ts';
import { representative } from '../core/bars.ts';
import { momentText } from '../core/clock.ts';
import { positionNow, openPlace, S } from '../core/state.ts';
import { opening, type Extra } from './tools.ts';

export function standingMarks(): readonly Extra[] {
  const marks: Extra[] = [];
  const { me } = S;
  if (me) {
    const { at, ms } = me;
    const how =
      positionNow() !== null
        ? ({ kind: 'me', name: 'Current location' } as const)
        : ({ kind: 'was', name: `Location at ${momentText(ms)}` } as const);
    marks.push({ id: 'me', at, act: opening(at), ...how });
  }
  const centre = representative();
  if (centre?.kind === 'pin' && centre.id !== S.site?.id)
    marks.push({ id: 'centre', at: centre.at, kind: 'centre', name: 'Centre of the map', act: null, room: 10 });
  const open = openPlace(S);
  if (!open) return marks;
  if (open.kind === 'pin') {
    const { call } = assessNow(open);
    const art = markSvg(markOf(call), 'lg', { soft: call.soft });
    marks.push({ id: 'pin', at: open.at, kind: 'place', art, name: open.name, act: 'leave' });
  }
  return marks;
}
