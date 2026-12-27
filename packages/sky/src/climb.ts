/** The climb rate in thermals by height: the updraft of mixed air (Lenschow and Stephens, 1980) minus the sink rate of the glider. */
import { LENSCHOW_F_MAX, lenschowNormalizedUpdraft, SINK_RATE_MPS, usableLiftDepthM } from '@av/soaring/velocity';

/** The air that the sun mixes from the ground up. */
export interface Mixed {
  /** The ground of the forecast map at the place, m above the sea. At a launch it is above the valley. */
  readonly foot: number;
  readonly depth: number;
  /** Velocity scale of the updrafts (w*), m/s. */
  readonly velocity: number;
}
/** The mixed air in which a glider stops climbing at `top`. Null if it does not climb at all. */
export function mixedUpTo(top: number, foot: number, velocity: number): Mixed | null {
  const share = usableLiftDepthM(1, velocity);
  return share !== null && top > foot ? { foot, depth: (top - foot) / share, velocity } : null;
}
/** The mixed air for a top and a greatest climb rate, m/s. Its foot is below the top even if the ground is not. */
export function mixedFor(top: number, ground: number, climb: number): Mixed {
  const velocity = (climb + SINK_RATE_MPS) / LENSCHOW_F_MAX;
  const foot = Math.min(ground, top - 1);
  return { foot, depth: (top - foot) / (usableLiftDepthM(1, velocity) ?? 1), velocity };
}
/** The climb rate at a height, m/s. Negative where the glider sinks. */
export const climbIn = ({ foot, depth, velocity }: Mixed, z: number): number =>
  velocity * lenschowNormalizedUpdraft((z - foot) / depth) - SINK_RATE_MPS;
/** The climb rate of a glider at a height below the top of the lift, m/s; 0 where it does not climb. */
export const climbAt = (lift: { readonly top: number; readonly mixed: Mixed } | null, z: number): number =>
  lift && z > lift.mixed.foot && z <= lift.top ? Math.max(0, climbIn(lift.mixed, z)) : 0;
/** Where a glider stops climbing without clouds, m above the sea. */
export const dryTopOf = ({ foot, depth, velocity }: Mixed): number => foot + (usableLiftDepthM(depth, velocity) ?? 0);
