/** Joins hours into features with a duration: an inversion from 6 to 11, a front at 14. Pictures and texts use them. */
import type { Hour } from '../hour.ts';
import { read, type Air, type Band } from '../read/index.ts';
import { arrivals } from './arrivals.ts';
import { follow, type Follow } from './follow.ts';
import type { Day, Feature, Kind } from './model.ts';

export type { Day, Feature, Kind } from './model.ts';

type Rule = (airs: readonly Air[]) => Feature[];
const rule =
  <B extends Band>(kind: Kind, options: Follow<B>): Rule =>
  airs =>
    follow(airs, kind, options);
/** For features that exist only once at a time. */
const ANY_DISTANCE = 9e9;
const falling = (kind: 'rain' | 'sleet' | 'snow' | 'freezing-rain'): Rule =>
  rule(kind, {
    bands: ({ precipitation, hour }) =>
      precipitation?.kind === kind ? [{ lo: hour.ground, hi: precipitation.from, value: precipitation.rate }] : [],
    facts: (_, { precipitation }) => ({ melts: precipitation?.melts ?? 0 }),
    reach: ANY_DISTANCE
  });
const cumulus = (isTower: boolean, reach: number): Rule =>
  rule('cumulus', {
    bands: ({ thermalCloud: cloud }) => (cloud && (cloud.kind === 'tower') === isTower ? [cloud] : []),
    facts: ({ kind, ice, cloudSuck }) => ({ kind, ice, cloudSuck }),
    reach
  });
/** Least cover of high cloud and least density of haze, 0 to 1. */
const MIN = { highCloud: 0.3, haze: 0.25 };
/** Assumed depth of high cloud and of haze without lift, and assumed base and least height of a storm without a cloud in the forecast, m. */
const DEPTH = { highCloud: 2000, haze: 800, stormBase: 1500, storm: 6000 };
/** The features that are followed through the day. */
const FOLLOWED: readonly Rule[] = [
  rule('high-cloud', {
    bands: ({ highCloud, hour: { bands } }) =>
      highCloud > MIN.highCloud ? [{ lo: bands.mid, hi: bands.mid + DEPTH.highCloud, value: highCloud }] : []
  }),
  rule('sink', { bands: ({ sink }) => sink, reach: 1500 }),
  rule('wave', { bands: ({ wave }) => wave, reach: 1500 }),
  rule('inversion', {
    bands: ({ inversions }) => inversions,
    facts: ({ strength }) => ({ strength }),
    reach: 180
  }),
  rule('lift', {
    bands: ({ lift, hour }) => (lift ? [{ ...lift, lo: hour.ground, hi: lift.top, value: lift.climb }] : []),
    facts: ({ blue, torn }) => ({ blue, torn })
  }),
  rule('shear', { bands: ({ shear }) => shear }),
  rule('deck', {
    bands: ({ decks }) => decks,
    facts: ({ ice, level, isEstimate }) => ({ ice, level, isEstimate }),
    reach: 200
  }),
  cumulus(false, 600),
  cumulus(true, ANY_DISTANCE),
  rule('icing', { bands: ({ icing }) => icing }),
  falling('rain'),
  falling('sleet'),
  falling('snow'),
  falling('freezing-rain'),
  rule('storm', {
    bands({ storm, thermalCloud: cloud, precipitation, hour }) {
      if (!storm) return [];
      const lo = cloud?.lo ?? precipitation?.from ?? hour.ground + DEPTH.stormBase;
      return [{ lo, hi: Math.max(cloud?.hi ?? 0, hour.ground + DEPTH.storm), value: storm }];
    },
    facts: (_, { storm }) => ({ dry: storm === 1 }),
    reach: ANY_DISTANCE
  }),
  rule('fog', { bands: ({ fog, hour }) => (fog === null ? [] : [{ lo: hour.ground, hi: fog, value: 1 }]) }),
  rule('haze', {
    bands: ({ haze, hour, lift }) =>
      haze > MIN.haze ? [{ lo: hour.ground, hi: lift?.top ?? hour.ground + DEPTH.haze, value: haze }] : []
  })
];

export function readDay(hours: readonly Hour[]): Day {
  const airs = hours.map(read);
  return { airs, features: [...FOLLOWED.flatMap(find => find(airs)), ...arrivals(airs)] };
}
