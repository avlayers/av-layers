import type { Spot } from '@av/pilot';
import { Svg } from '@av/ui';
import { U } from '../core/world.ts';
import { chipSvg } from './marks.ts';
import { freshOf, isOver, stationAt } from './stations.ts';

/** The current measured wind at a launch, for lists. */
export function LiveChip({ spot }: { readonly spot: Spot }) {
  const near = stationAt(spot);
  if (!near) return null;
  const { now } = near;
  return (
    <span class="live-chip" data-verdict={isOver(now) ? 'no' : undefined}>
      <Svg of={chipSvg(now, freshOf(near))} />
      {U().wind(now.speed)}
    </span>
  );
}
