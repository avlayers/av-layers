/** Marks beside the launches on every map: your position, a selected place, and the centre while its forecast stands for a view without launches. */
import { assessNow, markOf, momentText, openPlace, positionNow, representative, S } from '@av/state';
import { markParts } from '@av/ui';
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
    const art = markParts(markOf(call), 'md', { soft: call.soft });
    marks.push({ id: 'pin', at: open.at, kind: 'place', art, name: open.name, act: 'leave' });
  }
  return marks;
}
