import type { Spot } from '@av/pilot';
import { Svg } from '@av/ui';
import { U } from '../core/world.ts';
import { chipSvg } from './marks.ts';
import { freshOf, isOver, witnessOf } from './stations.ts';

/** In a list of launches: the wind measured there right now. */
export function LiveChip({ spot }: { readonly spot: Spot }) {
  const near = witnessOf(spot);
  if (!near) return null;
  const { now } = near;
  return (
    <span class="live-chip" data-over={isOver(now) ? '' : undefined}>
      <Svg of={chipSvg(now, freshOf(near))} />
      {U().wind(now.speed)}
    </span>
  );
}
