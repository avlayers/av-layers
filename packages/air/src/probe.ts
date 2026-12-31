/** What the pictures of a day show at a position, for the readout of a touch. */
import type { Day, Kind, Layers } from './day/index.ts';
import type { Wind } from './math.ts';
import { airAt, isInAir, windAt, type Air } from './read/index.ts';

/** The wind and the air at a height; null where the forecast has none. */
export function probe({ hour }: Air, z: number): Values {
  const wind = isInAir(hour, z) ? windAt(hour, z) : null;
  const at = airAt(hour, z);
  return {
    wind: wind && { speed: wind.speed, from: wind.from },
    temp: at?.temp ?? null,
    dew: at?.dew ?? null
  };
}
interface Values {
  readonly wind: Wind | null;
  readonly temp: number | null;
  readonly dew: number | null;
}

/** A feature with its layer in one hour. */
export type Found = { readonly [K in Kind]: { readonly kind: K; readonly layer: Layers[K] } }[Kind];
/** The more important one of two at the same position comes first. */
const ORDER = [
  'storm',
  'front',
  'outflow',
  'breeze',
  'fog',
  'freezing-rain',
  'sleet',
  'snow',
  'rain',
  'icing',
  'cumulus',
  'deck',
  'inversion',
  'wave',
  'shear',
  'lift',
  'sink',
  'haze',
  'high-cloud'
] as const satisfies readonly Kind[];
/** A touch this close to a feature still counts: h, and m for an inversion, which is drawn as a line. */
const NEAR = { hours: 0.5, inversion: 60 };
/** The features at an hour and a height, m above the sea, most important first. */
export function featuresAt({ features }: Day, hour: number, z: number): readonly Found[] {
  const found = features.flatMap(({ kind, hours, layers }): Found[] => {
    const layer = layers[hours.findIndex(own => Math.abs(own - hour) <= NEAR.hours)];
    const margin = kind === 'inversion' ? NEAR.inversion : 0;
    if (!layer || z < layer.lo - margin || z > layer.hi + margin) return [];
    return [{ kind, layer } as Found];
  });
  return ORDER.flatMap(kind => found.filter(one => one.kind === kind));
}
