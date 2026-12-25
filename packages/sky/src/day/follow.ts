/** Follows layers from hour to hour. */
import type { Air, Band } from '../read/index.ts';
import type { Facts, Kind, Thing } from './model.ts';

/** Number of hours without a forecast that ends everything. */
const BREAK = 3.5;
interface Open {
  readonly hours: number[];
  readonly lo: number[];
  readonly hi: number[];
  readonly k: number[];
  fact: Facts;
}
/** Overlap of two layers, m; negative for a gap between them. */
const overlap = (band: Band, { lo, hi }: Open): number => Math.min(band.hi, hi.at(-1)!) - Math.max(band.lo, lo.at(-1)!);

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
  readonly fact?: (band: B, air: Air) => Facts;
  /** Two layers are the same thing if they overlap or are at most this far apart, m. */
  readonly reach?: number;
}
export function follow<B extends Band>(
  airs: readonly Air[],
  kind: Kind,
  { bands, fact = () => ({}), reach = 250 }: Follow<B>
): Thing[] {
  const done: Thing[] = [];
  let open: readonly Open[] = [];
  airs.forEach((air, i) => {
    const { hour } = air.hour;
    const before = i > 0 && hour - airs[i - 1].hour.hour > BREAK ? [] : open;
    const taken = new Set<Open>();
    for (const band of bands(air)) {
      let fit = -reach;
      let thing: Open = { hours: [], lo: [], hi: [], k: [], fact: {} };
      for (const one of before)
        if (!taken.has(one) && overlap(band, one) > fit) {
          fit = overlap(band, one);
          thing = one;
        }
      taken.add(thing);
      thing.hours.push(hour);
      thing.lo.push(band.lo);
      thing.hi.push(band.hi);
      thing.k.push(band.k);
      thing.fact = merged(thing.fact, fact(band, air));
    }
    done.push(...open.filter(one => !taken.has(one)).map(one => ({ kind, ...one })));
    open = [...taken];
  });
  return [...done, ...open.map(one => ({ kind, ...one }))];
}
