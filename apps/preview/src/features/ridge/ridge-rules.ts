/**
 * The Ridge Field's rules and hatch colours, shared by the painter (ridge-render.ts) and the key (ridge-key.ts).
 * Evidence: docs/research/ridge-lift.md ("Client Field" and "Stability").
 */
export const TILE_PX = 512, LATTICE = 17;
/** Net climb = steepness factor × w − sink; the factor is exp(−RIX_K × RIX) (owner decision 7). */
export const SINK_MPS = 1.2;
/** Ground with less local relief reads clear (owner decision 5; `RELIEF_MIN_M` in apps/batch/src/ridge/ridge.py). */
export const RELIEF_MIN_M = 30;
export const RIX_K = 2, RIX_STEEP = 0.45;
/** Too strong: 50 m wind of 36 km/h, or 10 m gust of 44 km/h. */
export const TOO_STRONG_MPS = 10, TOO_STRONG_GUST_MPS = 44 / 3.6;
/** Lee: w/U at or below this, in wind of at least `LEE_MIN_MPS`, carried `LEE_CARRY` × relief downwind up to `LEE_MAX_M`. */
export const LEE_WU = -0.15, LEE_MIN_MPS = 15 / 3.6, LEE_CARRY = 5, LEE_MAX_M = 10_000;
/**
 * Stable air hatches up to these 50 m winds, indexed by `STABLE_*` class (@av/contracts/wind-data, which the worker
 * leaves out for its zod): bulk Ri 0.05 at the lower edge of slight (0.5 K) and strong (1 K).
 */
export const STABLE_MAX_MPS: readonly number[] = [-1, -1, 5.7, 8.1];
/** Stable class where the hour's stability failed to load: ground with relief reads unknown, like a missing gust. */
export const STABLE_LOST = 255;

export const RidgeState = { Clear: 0, Climb: 1, TooStrong: 2, Lee: 3, Stable: 4, Unknown: 5 } as const;
export type RidgeState = (typeof RidgeState)[keyof typeof RidgeState];

/** Hatch ink: too strong in near-black, outside Climb's green-to-magenta ramp. */
export const HATCH: Readonly<Record<number, readonly [number, number, number, number]>> = {
  [RidgeState.TooStrong]: [28, 28, 34, 220], [RidgeState.Lee]: [52, 74, 150, 190], [RidgeState.Stable]: [104, 92, 140, 180], [RidgeState.Unknown]: [96, 96, 96, 150]
};
