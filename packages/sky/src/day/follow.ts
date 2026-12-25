/** Follows layers from hour to hour. */
import type { Air, Band } from '../read/index.ts';
import type { Facts, Feature, Kind } from './model.ts';

/** Number of hours without a forecast that ends everything. */
const MAX_GAP_H = 3.5;
interface OpenFeature {
  readonly hours: number[];
  readonly lo: number[];
  readonly hi: number[];
  readonly values: number[];
  facts: Facts;
}
/** Overlap of two layers, m; negative for a gap between them. */
const overlap = (band: Band, { lo, hi }: OpenFeature): number =>
  Math.min(band.hi, hi.at(-1)!) - Math.max(band.lo, lo.at(-1)!);

/** Merges the facts of a layer: the greatest number, true once true, and the latest text. */
function merged(old: Facts, more: Facts): Facts {
  const out: Record<string, Facts[string]> = { ...old };
  for (const [name, value] of Object.entries(more)) {
    const before = old[name];
    if (typeof value === 'number' && typeof before === 'number') out[name] = Math.max(value, before);
    else out[name] = before === true || value;
  }
  return out;
}

export interface Follow<B extends Band> {
  readonly bands: (air: Air) => readonly B[];
  readonly facts?: (band: B, air: Air) => Facts;
  /** Two layers are the same feature if they overlap or are at most this far apart, m. */
  readonly reach?: number;
}
export function follow<B extends Band>(
  airs: readonly Air[],
  kind: Kind,
  { bands, facts = () => ({}), reach = 250 }: Follow<B>
): Feature[] {
  const done: Feature[] = [];
  let open: readonly OpenFeature[] = [];
  airs.forEach((air, i) => {
    const { hour } = air.hour;
    const before = i > 0 && hour - airs[i - 1].hour.hour > MAX_GAP_H ? [] : open;
    const taken = new Set<OpenFeature>();
    for (const band of bands(air)) {
      let fit = -reach;
      let feature: OpenFeature = { hours: [], lo: [], hi: [], values: [], facts: {} };
      for (const one of before)
        if (!taken.has(one) && overlap(band, one) > fit) {
          fit = overlap(band, one);
          feature = one;
        }
      taken.add(feature);
      feature.hours.push(hour);
      feature.lo.push(band.lo);
      feature.hi.push(band.hi);
      feature.values.push(band.value);
      feature.facts = merged(feature.facts, facts(band, air));
    }
    done.push(...open.filter(one => !taken.has(one)).map(one => ({ kind, ...one })));
    open = [...taken];
  });
  return [...done, ...open.map(one => ({ kind, ...one }))];
}
