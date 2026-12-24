/** The outside as the sample plays it: with or without a signal, with a late, a slow or a broken server. */
import { blank, clockAt, LOADING, type Clock, type Reading } from '@av/feed';
import type { LatLon, Pos } from '@av/pilot';
import { ORIGIN, REGION } from '../ground.ts';

type Net = 'on' | 'late' | 'loading' | 'failed' | 'off';
export interface Conditions {
  readonly net: Net;
  /** Leave blank what no server supplies today. */
  readonly gaps: boolean;
  /** What the phone holds when there is no signal. */
  holds(place: LatLon, t: number): boolean;
}
const FINE: Conditions = { net: 'on', gaps: false, holds: () => true };
const ZONE = 'Europe/Vienna';

/** Units from the region's north-west corner. */
export const local = ([x, y]: Pos): Pos => [x - ORIGIN[0], y - ORIGIN[1]];
export const isInside = ({ lat, lon }: LatLon): boolean =>
  lat >= REGION.south && lat <= REGION.north && lon >= REGION.west && lon <= REGION.east;

export class Outside {
  readonly clock: Clock;
  private conditions: Conditions;
  private readonly listeners = new Set<() => void>();
  constructor(now: number, conditions: Partial<Conditions>) {
    this.clock = clockAt(ZONE, now);
    this.conditions = { ...FINE, ...conditions };
  }
  get net(): Net {
    return this.conditions.net;
  }
  get gaps(): boolean {
    return this.conditions.gaps;
  }
  holds(place: LatLon, t: number): boolean {
    return this.conditions.holds(place, t);
  }
  change(to: Partial<Conditions>): void {
    this.conditions = { ...this.conditions, ...to };
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  tell(): void {
    for (const listener of this.listeners) listener();
  }
  /** What every door answers while the servers do not, or for a place no server covers. */
  shut(place?: LatLon): Reading<never> | null {
    if (this.net === 'loading') return LOADING;
    if (this.net === 'failed') return blank('failed');
    return place && !isInside(place) ? blank('outside') : null;
  }
}
