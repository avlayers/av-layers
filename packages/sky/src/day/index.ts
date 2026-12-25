/** Joins hours into things that last: this lid from 6 to 11, that front at 14. Pictures and words both work from things. */
import type { Hour } from '../hour.ts';
import { read, type Air, type Band } from '../read/index.ts';
import { arrivals } from './arrivals.ts';
import { follow, type Follow } from './follow.ts';
import type { Day, Kind, Thing } from './model.ts';

export type { Day, Kind, Thing } from './model.ts';

type Rule = (airs: readonly Air[]) => Thing[];
const rule =
  <B extends Band>(kind: Kind, how: Follow<B>): Rule =>
  airs =>
    follow(airs, kind, how);
/** However far apart, there is only one of these at a time. */
const ANYWHERE = 9e9;
const falling = (kind: 'rain' | 'sleet' | 'snow' | 'glaze'): Rule =>
  rule(kind, {
    bands: ({ wet, hour }) => (wet?.kind === kind ? [{ lo: hour.ground, hi: wet.from, k: wet.rate }] : []),
    fact: (_, { wet }) => ({ melts: wet?.melts ?? 0 }),
    reach: ANYWHERE
  });
const heaps = (isTower: boolean, reach: number): Rule =>
  rule('heap', {
    bands: ({ heap }) => (heap && (heap.kind === 'tower') === isTower ? [heap] : []),
    fact: ({ kind, ice, suck }) => ({ kind, ice, suck }),
    reach
  });
/** Thinner cloud high up and thinner haze than this are not followed, shares of the sky. */
const THIN = { veil: 0.3, haze: 0.25 };
/** Depth of high cloud, of haze without lift, and the base and the least height of a storm without a cloud in the forecast, m. */
const DEPTH = { veil: 2000, haze: 800, stormBase: 1500, storm: 6000 };
/** What is followed through the day, and how. */
const FOLLOWED: readonly Rule[] = [
  rule('veil', {
    bands: ({ veil, hour: { bands } }) =>
      veil > THIN.veil ? [{ lo: bands.mid, hi: bands.mid + DEPTH.veil, k: veil }] : []
  }),
  rule('sink', { bands: ({ sink }) => sink, reach: 1500 }),
  rule('wave', { bands: ({ wave }) => wave, reach: 1500 }),
  rule('lid', { bands: ({ lids }) => lids, fact: ({ strength }) => ({ strength }), reach: 180 }),
  rule('lift', {
    bands: ({ lift, hour }) => (lift ? [{ ...lift, lo: hour.ground, hi: lift.top, k: lift.climb }] : []),
    fact: ({ blue, torn }) => ({ blue, torn })
  }),
  rule('shear', { bands: ({ shear }) => shear }),
  rule('deck', { bands: ({ decks }) => decks, fact: ({ ice, level, guess }) => ({ ice, level, guess }), reach: 200 }),
  heaps(false, 600),
  heaps(true, ANYWHERE),
  rule('icing', { bands: ({ icing }) => icing }),
  falling('rain'),
  falling('sleet'),
  falling('snow'),
  falling('glaze'),
  rule('storm', {
    bands({ storm, heap, wet, hour }) {
      if (!storm) return [];
      const lo = heap?.lo ?? wet?.from ?? hour.ground + DEPTH.stormBase;
      return [{ lo, hi: Math.max(heap?.hi ?? 0, hour.ground + DEPTH.storm), k: storm }];
    },
    fact: (_, { storm }) => ({ dry: storm === 1 }),
    reach: ANYWHERE
  }),
  rule('fog', { bands: ({ fog, hour }) => (fog === null ? [] : [{ lo: hour.ground, hi: fog, k: 1 }]) }),
  rule('haze', {
    bands: ({ haze, hour, lift }) =>
      haze > THIN.haze ? [{ lo: hour.ground, hi: lift?.top ?? hour.ground + DEPTH.haze, k: haze }] : []
  })
];

export function readDay(hours: readonly Hour[]): Day {
  const airs = hours.map(read);
  return { airs, things: [...FOLLOWED.flatMap(find => find(airs)), ...arrivals(airs)] };
}
