/**
 * Height above the ground on arrival at the end of a glide: red at the ground, orange at the glide's clearance, then yellow, green and
 * blue to violet at 1500 m. A square-root scale gives the first 150 m nearly a third of the ramp. Both apps paint the reach with it.
 */

/** The top of the ramp, m. Higher arrivals take its last colour. */
export const ARRIVAL_TOP_M = 1500;
/** The clearance a glide keeps over the ground, m: GLIDE_CLEARANCE_M of @av/soaring/glide. */
const CLEARANCE_M = 50;
/** Where a height is on the ramp, 0 to 1. */
export const arrivalAt = (m: number): number => Math.sqrt(Math.max(0, Math.min(ARRIVAL_TOP_M, m)) / ARRIVAL_TOP_M);
interface ArrivalStop {
  readonly at: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** Opacity, 0 to 255: a little stronger near the ground. */
  readonly a: number;
}
const stop = (m: number, r: number, g: number, b: number, a = 178): ArrivalStop => ({ at: arrivalAt(m), r, g, b, a });
export const arrivalStops: readonly ArrivalStop[] = [
  stop(0, 187, 18, 46, 224),
  stop(15, 243, 56, 39, 215),
  stop(CLEARANCE_M, 255, 158, 25, 197),
  stop(100, 255, 222, 65, 186),
  stop(160, 176, 223, 80),
  stop(240, 67, 204, 118),
  stop(360, 0, 182, 145),
  stop(530, 0, 180, 205),
  stop(800, 13, 131, 224),
  stop(1100, 54, 89, 212),
  stop(ARRIVAL_TOP_M, 80, 53, 165)
];

/** RGBA of each whole metre from 0 to the top, 4 bytes each. */
export function arrivalRamp(): Uint8Array {
  const out = new Uint8Array((ARRIVAL_TOP_M + 1) * 4);
  for (let m = 0, i = 1; m <= ARRIVAL_TOP_M; m++) {
    const at = arrivalAt(m);
    while (i < arrivalStops.length - 1 && arrivalStops[i]!.at < at) i++;
    const left = arrivalStops[i - 1]!;
    const right = arrivalStops[i]!;
    const t = (at - left.at) / (right.at - left.at);
    out[m * 4] = Math.round(left.r + (right.r - left.r) * t);
    out[m * 4 + 1] = Math.round(left.g + (right.g - left.g) * t);
    out[m * 4 + 2] = Math.round(left.b + (right.b - left.b) * t);
    out[m * 4 + 3] = Math.round(left.a + (right.a - left.a) * t);
  }
  return out;
}
