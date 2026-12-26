/** Marks beside the launches on every map: your position, a selected place. */
import { markSvg } from '@av/ui';
import { assessNow, markOf } from '../core/assessment.ts';
import { momentText } from '../core/clock.ts';
import { hasPosition, openPlace, S } from '../core/state.ts';
import { opening, type Extra } from './tools.ts';

export function standingMarks(): readonly Extra[] {
  const marks: Extra[] = [];
  const { me } = S;
  if (me) {
    const { at, ms } = me;
    const how = hasPosition()
      ? ({ kind: 'me', name: 'Current location' } as const)
      : ({ kind: 'was', name: `Location at ${momentText(ms)}` } as const);
    marks.push({ id: 'me', at, act: opening(at), ...how });
  }
  const open = openPlace(S);
  if (!open) return marks;
  if (open.kind === 'pin') {
    const { call } = assessNow(open);
    const art = markSvg(markOf(call), 'lg', { soft: call.soft });
    marks.push({ id: 'pin', at: open.at, kind: 'place', art, name: open.name, act: 'close' });
  }
  return marks;
}
