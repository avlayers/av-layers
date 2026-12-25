/** Marks beside the launches on every map: your position, the landing of the open launch, a selected place. */
import { valueOf } from '@av/feed';
import { iconSvg, markSvg } from '@av/ui';
import { assessNow, markOf } from '../core/assessment.ts';
import { momentText } from '../core/clock.ts';
import { landingAt } from '../core/forecast.ts';
import { hasPosition, S } from '../core/state.ts';
import { opening, type Extra } from './tools.ts';

export function standingMarks(): readonly Extra[] {
  const marks: Extra[] = [];
  const { me } = S;
  if (me) {
    const { at, ms } = me;
    const how = hasPosition()
      ? ({ kind: 'me', name: 'You are here' } as const)
      : ({ kind: 'was', name: `You were here at ${momentText(ms)}` } as const);
    marks.push({ id: 'me', at, act: opening(at), ...how });
  }
  const open = S.pane === 'launch' ? S.site : null;
  if (!open) return marks;
  const landing = valueOf(landingAt(open));
  if (landing)
    marks.push({
      id: 'landing',
      at: landing.at,
      kind: 'landing',
      art: iconSvg('flag', 'sm'),
      act: opening(landing.at),
      name: `Landing ${landing.name}`
    });
  if (open.kind === 'pin') {
    const { call } = assessNow(open);
    const art = markSvg(markOf(call), 'lg', { soft: call.soft });
    marks.push({ id: 'pin', at: open.at, kind: 'place', art, name: open.name, act: 'close' });
  }
  return marks;
}
