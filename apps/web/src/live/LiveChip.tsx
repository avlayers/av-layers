import type { Spot } from '@av/pilot';
import { Svg } from '@av/ui';
import { format } from '../core/format.ts';
import { chipSvg } from './marks.ts';
import { freshOf, stationAt, warningsOf } from './stations.ts';

/** The current measured wind at a launch, for lists. */
export function LiveChip({ spot }: { readonly spot: Spot }) {
  const near = stationAt(spot);
  if (!near) return null;
  const { now } = near;
  return (
    <span class="live-chip" data-verdict={warningsOf(now).verdict}>
      <Svg of={chipSvg(now, freshOf(near))} />
      {format().wind(now.speed)}
    </span>
  );
}
