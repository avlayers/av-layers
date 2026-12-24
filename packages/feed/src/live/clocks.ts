/** The local time of places: one clock for all in the same zone, new every minute. */
import type { LatLon } from '@av/pilot';
import { clockAt, type Clock } from '../clock.ts';

const MINUTE_MS = 60_000;
const MOST_PLACES = 500;
type ZoneOf = (lat: number, lon: number) => string;

export class Clocks {
  private readonly now: () => number;
  /** Zones by place, to about a kilometre. */
  private readonly zones = new Map<string, string>();
  private readonly held = new Map<string, { readonly minute: number; readonly clock: Clock }>();
  /** Until the time zones of the world have loaded every place has the phone's own. */
  private zoneOf: ZoneOf | null = null;
  constructor(now: () => number) {
    this.now = now;
  }
  know(zoneOf: ZoneOf): void {
    this.zoneOf = zoneOf;
  }
  at(place: LatLon): Clock {
    const zone = this.zoneAt(place);
    const minute = Math.floor(this.now() / MINUTE_MS);
    const held = this.held.get(zone);
    if (held?.minute === minute) return held.clock;
    const clock = clockAt(zone, this.now());
    this.held.set(zone, { minute, clock });
    return clock;
  }
  private zoneAt({ lat, lon }: LatLon): string {
    if (!this.zoneOf) return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const place = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const zone = this.zones.get(place) ?? this.zoneOf(lat, lon);
    if (this.zones.size > MOST_PLACES) this.zones.clear();
    this.zones.set(place, zone);
    return zone;
  }
}
