// The chart barbs' CSS class for each WMO 5-knot wind-speed tier.

import { WIND_SPEED_KNOT_THRESHOLDS } from '@av/contracts/units';

/** Chart barb CSS tier. The route profile still passes a second argument, which is ignored. */
export function windBarbTierClass(speedKt: number, ..._ignored: unknown[]): string {
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt) return 'wg-barb-ok';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return 'wg-barb-mod';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return 'wg-barb-caution';
  if (speedKt < WIND_SPEED_KNOT_THRESHOLDS.redMaxKt) return 'wg-barb-danger';
  return 'wg-barb-pennant';
}
