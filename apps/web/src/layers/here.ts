/** The place for the pictures of the layers, with its hour. */
import { valueOf } from '@av/feed';
import type { Spot } from '@av/pilot';
import { assessNow, type Assessment } from '../core/assessment.ts';
import { placeNow } from '../core/bars.ts';
import { mapHour } from '../map/tools.ts';

export interface Here {
  readonly spot: Spot;
  readonly assessment: Assessment;
}
export function here(): Here | null {
  const spot = valueOf(placeNow());
  return spot && { spot, assessment: assessNow(spot, mapHour()) };
}
