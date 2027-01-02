/** The airspace at the wing, or the nearest one above or below it, and the height to its limit. */
import type { Airspace } from '@av/feed';
import { isRestrictive, isUnder, limitsOver, type Pos } from '@av/pilot';
import { minBy } from '@av/air/math';
import { format, placeText } from '@av/state/view';
import { zoneWords } from '@av/charts';

interface ZoneAtProps {
  readonly at: Pos;
  /** Heights of the wing and of the ground, m above the sea. */
  readonly z: number;
  readonly ground: number;
  readonly zones: readonly Airspace[];
  /** It is what the place is warned of. */
  readonly isWarning?: boolean;
}
/** A zone this far above or below the wing is named, m. */
const NEAR = 300;
export function ZoneAt({ at, z, ground, zones, isWarning = false }: ZoneAtProps) {
  const near = zones
    .filter(zone => isRestrictive(zone) && isUnder(zone, at))
    .map(zone => {
      const limits = limitsOver(zone, ground);
      return { zone, limits, inside: Math.min(z - limits[0], limits[1] - z) };
    })
    .filter(({ inside }) => inside > -NEAR);
  const nearest = minBy(near, ({ inside }) => -inside);
  if (!nearest) return null;
  const { zone, limits, inside } = nearest;
  const side = z < limits[0] ? 'below' : 'above';
  return (
    <em data-verdict={isWarning || inside > 0 ? 'care' : undefined}>
      <button data-act={`zone:${zone.id};${placeText(at)}`} data-hold={zone.name}>
        {zoneWords(format(), zone, limits, limits[0] <= ground)}, {format().rise(Math.abs(inside))}{' '}
        {inside > 0 ? 'inside' : side}
        <span class="sr-only">, {zone.name}</span>
      </button>
    </em>
  );
}
