/** Local time of places. Places in the same time zone share a clock, which is replaced every minute. */
import type { LatLon } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { MINUTE_MS } from '@av/air/math';
import { clockAt, deviceClock, type Clock } from '../clock.ts';
import { blank, LOADING, type Reading } from '../reading.ts';
import { loadWithRetry } from '../retry.ts';

type ZoneOf = (lat: number, lon: number) => string;

export class Clocks {
  private readonly now: () => number;
  /** Time zones by place, rounded to about a kilometre. */
  private readonly zones = new Cache<string, string>(500);
  private readonly clocks = new Cache<string, Clock>(20);
  private zoneOf: ZoneOf | null = null;
  /** The state of the time zones until they have loaded. */
  private lack: Reading<never> = LOADING;
  constructor(now: () => number) {
    this.now = now;
  }
  /** Until the time zones have loaded all places have the one of the device. */
  load(zones: () => Promise<ZoneOf>, onChange: () => void, signal?: AbortSignal): Promise<void> {
    return loadWithRetry(
      zones,
      () => {
        this.lack = blank('failed');
        onChange();
      },
      signal
    ).then(
      zoneOf => {
        if (signal?.aborted) return;
        this.zoneOf = zoneOf;
        onChange();
      },
      () => {}
    );
  }
  at({ lat, lon }: LatLon): Clock {
    const { lack, zoneOf } = this;
    const now = this.now();
    const minute = Math.floor(now / MINUTE_MS);
    if (!zoneOf) return this.clocks.of('', () => deviceClock(now, lack), [minute, lack]);
    const zone = this.zones.of(`${lat.toFixed(2)},${lon.toFixed(2)}`, () => zoneOf(lat, lon));
    return this.clocks.of(zone, () => clockAt(zone, now), [minute]);
  }
}
