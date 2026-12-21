/** Metres of clearance required per metre of height lost since launch, until the full clearance. */
const RAMP = 0.5;

/** Least height above the terrain flown over, in m, after losing `lossM` since launch. */
export function clearanceM(minArrival: number, lossM: number) {
  return Math.min(Math.max(50, minArrival), RAMP * lossM);
}
