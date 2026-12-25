/** Local time of places. Places in the same time zone share a clock, which is replaced every minute. */
import type { LatLon } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { MINUTE_MS } from '@av/sky/math';
import { clockAt, type Clock } from '../clock.ts';

type ZoneOf = (lat: number, lon: number) => string;

export class Clocks {
  private readonly now: () => number;
  /** Time zones by place, rounded to about a kilometre. */
  private readonly zones = new Cache<string, string>(500);
  private readonly clocks = new Cache<string, Clock>(20);
  /** Until the time zones have loaded, every place has the time zone of the device. */
  private zoneOf: ZoneOf | null = null;
  constructor(now: () => number) {
    this.now = now;
  }
  know(zoneOf: ZoneOf): void {
    this.zoneOf = zoneOf;
  }
  at(place: LatLon): Clock {
    const zone = this.zoneAt(place);
    const now = this.now();
    return this.clocks.of(zone, () => clockAt(zone, now), [Math.floor(now / MINUTE_MS)]);
  }
  private zoneAt({ lat, lon }: LatLon): string {
    const { zoneOf } = this;
    if (!zoneOf) return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    return this.zones.of(`${lat.toFixed(2)},${lon.toFixed(2)}`, () => zoneOf(lat, lon));
  }
}
