/** An arrival has a time only if the wing can reach the selected place. */
import type { Pos } from '@av/pilot';

interface Position {
  readonly at: Pos;
}
type Reached = Position & {
  readonly kind: 'departure' | 'ready';
  /** Time on the departure clock, hours. */
  readonly t: number;
  /** Height of the wing, metres above sea level. */
  readonly z: number | null;
};
export type Arrival =
  | Reached
  | (Position & {
      readonly kind: 'stalled' | 'pending' | 'unavailable';
      readonly t: null;
    });

export function toolsFor(place: Arrival | null, ground: number | null, ms: number | null) {
  const forecast = place?.t != null && ms !== null ? { ...place, ms } : null;
  const height = ground !== null && forecast?.z != null ? Math.max(0, Math.round(forecast.z - ground)) : null;
  return {
    forecast,
    /* Without a flight the pilot can still begin an independent glide at the launch. */
    glide: forecast && (height !== null || forecast.kind === 'departure') ? { ...forecast, height } : null
  };
}
