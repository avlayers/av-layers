import type { RouteSampleValues } from '@av/client';
import type { Condition } from '@av/client/route/reading';
import { CLIMB_BANDS, climbBandForNet } from '@av/contracts/units';

/**
 * Chip colours per condition, as the line and the verdict show them: the app's hazard red and warning yellow, the
 * line's no-lift grey, and the Windgram's climb bands under (weak) and from (good) its light band.
 */
export const CONDITION_COLOUR: Readonly<Record<Exclude<Condition, 'none'>, string>> = {
  hazard: 'var(--av-hazard)', nolift: '#8a94a3', low: 'var(--av-warn)', unstable: 'var(--av-warn)', advisory: 'var(--av-warn)', weak: CLIMB_BANDS[0].color, good: CLIMB_BANDS[1].color
};

/**
 * Map line colour for one route sample from its accessible subcloud net climb: `'none'` where forecast or hazard data
 * is missing, `CONDITION_COLOUR.nolift` (dashed) when there is no lift or no positive subcloud climb, else the Windgram
 * band of `value.climbMps`. Covered, hazard-checked stretches keep their climb colour when ground is unknown (`NaN`).
 */
export function segmentColour(value: RouteSampleValues | null | undefined, kind: Condition): string {
  if (!value?.covered || value.hazard === 'hazard-data-missing') return 'none';
  if (kind === 'nolift' || value.noLift || value.night || value.climbMps === null) return CONDITION_COLOUR.nolift;
  return climbBandForNet(value.climbMps)?.color ?? CONDITION_COLOUR.nolift;
}
