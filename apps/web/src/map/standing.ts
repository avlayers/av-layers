/** Marks every map has beside its launches: you, the landing of the open launch, a place of your own. */
import { valueOf } from '@av/feed';
import { iconSvg, markSvg } from '@av/ui';
import { S } from '../core/state.ts';
import { kindOf, landingAt, lookNow } from '../core/world.ts';
import type { Extra } from './tools.ts';

export function standingMarks(): readonly Extra[] {
  const marks: Extra[] = [];
  if (S.me) marks.push({ id: 'me', at: S.me, kind: 'me', name: 'You are here' });
  const open = S.pane === 'launch' ? S.site : null;
  if (!open) return marks;
  const landing = valueOf(landingAt(open));
  if (landing)
    marks.push({
      id: 'landing',
      at: landing.at,
      kind: 'landing',
      art: iconSvg('flag', 17, 2.4),
      name: `Landing ${landing.name}`
    });
  if (open.kind === 'pin') {
    const { call } = lookNow(open);
    const art = markSvg(kindOf(call), 29, call.soft);
    marks.push({ id: 'pin', at: open.at, kind: 'place', art, name: open.name, act: 'close' });
  }
  return marks;
}
