/** Follows layers from hour to hour. */
import type { Air, Band } from '../read/index.ts';
import type { Feature, Kind, Layers } from './model.ts';

/** Number of hours without a forecast that ends everything. */
const MAX_GAP_H = 3.5;
/** Maximum vertical gap between successive layers of one feature. */
export const REACH_M = { default: 250, inversion: 180, deck: 200, verticalMotion: 1500 } as const;
interface OpenFeature<K extends Kind> {
  readonly hours: number[];
  readonly layers: Layers[K][];
}
/** Overlap of two layers, m; negative for a gap between them. */
const overlap = (one: Band, other: Band): number => Math.min(one.hi, other.hi) - Math.max(one.lo, other.lo);

export function featureOf<K extends Kind>(kind: K, hours: readonly number[], layers: readonly Layers[K][]): Feature<K> {
  return {
    kind,
    hours,
    layers,
    lo: layers.map(({ lo }) => lo),
    hi: layers.map(({ hi }) => hi),
    values: layers.map(({ value }) => value)
  };
}

export interface Follow<K extends Kind> {
  readonly layers: (air: Air) => readonly Layers[K][];
  /** Two layers are the same feature if they overlap or are at most this far apart, m. */
  readonly reach?: number;
  /** Decides in place of their distance. */
  readonly areOne?: (before: Layers[K], layer: Layers[K]) => boolean;
}
export function follow<K extends Kind>(
  airs: readonly Air[],
  kind: K,
  { layers, reach = REACH_M.default, areOne }: Follow<K>
): Feature<K>[] {
  const done: OpenFeature<K>[] = [];
  let open: readonly OpenFeature<K>[] = [];
  airs.forEach((air, i) => {
    const { hour } = air.hour;
    const before = i > 0 && hour - airs[i - 1]!.hour.hour > MAX_GAP_H ? [] : open;
    const taken = new Set<OpenFeature<K>>();
    for (const layer of layers(air)) {
      let fit = areOne ? -Infinity : -reach;
      let feature: OpenFeature<K> = { hours: [], layers: [] };
      for (const one of before) {
        const last = one.layers.at(-1)!;
        const common = overlap(layer, last);
        if (taken.has(one) || common <= fit || areOne?.(last, layer) === false) continue;
        fit = common;
        feature = one;
      }
      taken.add(feature);
      feature.hours.push(hour);
      feature.layers.push(layer);
    }
    done.push(...open.filter(one => !taken.has(one)));
    open = [...taken];
  });
  return [...done, ...open].map(({ hours, layers: own }) => featureOf(kind, hours, own));
}
