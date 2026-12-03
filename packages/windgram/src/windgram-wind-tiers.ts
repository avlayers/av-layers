// WMO 5-knot wind-speed tiers shared by chart barbs, the key, and the hover tile.

import { WIND_SPEED_KNOT_THRESHOLDS } from '@av/contracts/units';

export { classifyParagliderWind, WIND_SPEED_KNOT_THRESHOLDS, windBarbSpeedColor, type ParagliderWindLevel } from '@av/contracts/units';

/** Chart barb CSS tier; lapse mode keeps the two-tone 9 kt split. */
export function windBarbTierClass(speedKt: number, hybrid: boolean): string {
  if (!hybrid) return speedKt < 9 ? 'wg-barb-ok' : 'wg-barb-mod';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt) return 'wg-barb-ok';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return 'wg-barb-mod';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return 'wg-barb-caution';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.redMaxKt) return 'wg-barb-danger';
  return 'wg-barb-pennant';
}
