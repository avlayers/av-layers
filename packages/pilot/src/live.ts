/** Measured wind: the age of a reading, the difference from the forecast, and how well a station represents a launch. */
import type { Fresh, Measured } from '@av/sky';

/** The station types of the Stations API. They decide how fast a reading gets old. */
export type StationKind = 'freeflight' | 'mountain' | 'synoptic' | 'marine' | 'pws';
export interface Station {
  readonly id: string;
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  /** m above the sea; null if the network does not tell. */
  readonly z: number | null;
  readonly kind: StationKind;
}
export interface Observation extends Measured {
  /** Time of the measurement, epoch ms; null if it is not known. */
  readonly at: number | null;
}

/** Minutes until a reading counts as old, and until it counts as stale, the same as `pilotFreshness` in av-stations. */
const WINDOW: Record<StationKind, readonly [aging: number, stale: number]> = {
  freeflight: [4, 15],
  synoptic: [10, 30],
  pws: [10, 30],
  marine: [10, 30],
  mountain: [15, 45]
};
export function freshness(kind: StationKind, minutes: number | null): Fresh {
  if (minutes === null) return 'stale';
  const [aging, stale] = WINDOW[kind];
  if (minutes <= aging) return 'live';
  return minutes <= stale ? 'aging' : 'stale';
}

/** The median difference between measured wind and forecast, m/s; null with fewer than three pairs. */
export function medianDifference(
  pairs: readonly { readonly measured: number | null; readonly forecast: number | null }[]
): number | null {
  const off = pairs
    .flatMap(({ measured, forecast }) => (measured === null || forecast === null ? [] : [measured - forecast]))
    .sort((a, b) => a - b);
  return off.length < 3 ? null : off[off.length >> 1];
}
/** The size of a difference in height, m. A station without a height counts as 400 m away, so it is never `here`. */
export const heightApart = (up: number | null): number => (up === null ? 400 : Math.abs(up));
/** How well a station represents a launch: `here` is at the launch, `near` is close and at a similar height. */
export function closeness(km: number, up: number | null): 'here' | 'near' | 'far' {
  const height = heightApart(up);
  if (km <= 1.2 && height <= 150) return 'here';
  return km <= 6 && height <= 500 ? 'near' : 'far';
}
