/** Measured wind: how old is too old, how the day runs against the forecast, and whether a station speaks for a launch. */
import type { Fresh, Measured } from '@av/sky';

/** The Stations project's own categories; they decide how fast a reading goes stale. */
export type StationKind = 'freeflight' | 'mountain' | 'synoptic' | 'marine' | 'pws';
export interface Station {
  readonly id: string;
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  /** Metres above sea level, null when the network does not say. */
  readonly z: number | null;
  readonly kind: StationKind;
}
export interface Observation extends Measured {
  readonly temp: number | null;
  /** Epoch ms of the measurement, null when unknown. */
  readonly at: number | null;
}

/** Minutes until a reading starts to age and until it is stale, as `pilotFreshness` in av-stations has them. */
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

/** How the day runs against the forecast: the middle of the differences, m/s. Under three pairs it says nothing. */
export function runsAt(
  pairs: readonly { readonly seen: number | null; readonly said: number | null }[]
): number | null {
  const off = pairs
    .flatMap(({ seen, said }) => (seen === null || said === null ? [] : [seen - said]))
    .sort((a, b) => a - b);
  return off.length < 3 ? null : off[off.length >> 1];
}
/** A station that does not say how high it stands is never at the launch, but may be near, m. */
const UNKNOWN_HEIGHT = 400;
/** Is a station a fair witness for a launch? Close by and at a similar height; otherwise it is only the nearest one. */
export function witness(km: number, up: number | null): 'here' | 'near' | 'far' {
  const height = up === null ? UNKNOWN_HEIGHT : Math.abs(up);
  if (km <= 1.2 && height <= 150) return 'here';
  return km <= 6 && height <= 500 ? 'near' : 'far';
}
