/** Joins hours into features with a duration: an inversion from 6 to 11, a front at 14. Pictures and texts use them. */
import type { Hour } from '../hour.ts';
import { areOneCloud, read, stormCloud, type Air } from '../read/index.ts';
import { readAt } from '../read/site.ts';
import { RULES } from '../rules.ts';
import { arrivals } from './arrivals.ts';
import { follow, REACH_M, type Follow } from './follow.ts';
import type { Day, Feature, Kind } from './model.ts';

export { featureOf } from './follow.ts';
export type { Arrival, Day, Feature, Kind, Layers } from './model.ts';

type Rule = (airs: readonly Air[]) => Feature[];
const rule =
  <K extends Kind>(kind: K, options: Follow<K>): Rule =>
  airs =>
    follow(airs, kind, options);
/** For features that exist only once at a time. */
const ANY_DISTANCE = 9e9;
const falling = (kind: 'rain' | 'sleet' | 'snow' | 'freezing-rain'): Rule =>
  rule(kind, {
    layers({ precipitation, hour }) {
      if (precipitation?.kind !== kind) return [];
      const { from, rate, melts } = precipitation;
      return [{ lo: hour.ground, hi: from, value: rate, melts }];
    },
    reach: ANY_DISTANCE
  });
/** An inversion that lifts off the ground leaves no cold air there, so it is another one from then on. */
const inversion = (isOnGround: boolean): Rule =>
  rule('inversion', {
    layers: ({ inversions }) => inversions.filter(({ onGround }) => onGround === isOnGround),
    reach: REACH_M.inversion
  });
const deck = (isLens: boolean): Rule =>
  rule('deck', { layers: ({ decks }) => decks.filter(one => (one.isLens ?? false) === isLens), reach: REACH_M.deck });
/** Least cover of high cloud, 0 to 1. */
const HIGH_CLOUD = 0.3;
/** Assumed depth of high cloud, and of haze without lift, m. */
const DEPTH = { highCloud: 2000, haze: 800 };
const CLOUDS: readonly Rule[] = [
  deck(false),
  deck(true),
  rule('cumulus', { layers: ({ thermalCloud }) => (thermalCloud ? [thermalCloud] : []), areOne: areOneCloud })
];
/** The clouds from one air to the next. */
export const cloudsOf = (airs: readonly Air[]): readonly Feature[] => CLOUDS.flatMap(find => find(airs));
/** The features that are followed through the day. */
const FOLLOWED: readonly Rule[] = [
  rule('high-cloud', {
    layers: ({ highCloud, hour: { bands } }) =>
      highCloud > HIGH_CLOUD ? [{ lo: bands.mid, hi: bands.mid + DEPTH.highCloud, value: highCloud }] : []
  }),
  rule('sink', { layers: ({ sink }) => sink, reach: REACH_M.verticalMotion }),
  rule('wave', { layers: ({ wave }) => wave, reach: REACH_M.verticalMotion }),
  inversion(true),
  inversion(false),
  rule('lift', {
    layers: ({ lift }) => (lift ? [{ ...lift, lo: lift.mixed.foot, hi: lift.top, value: lift.climb }] : [])
  }),
  rule('shear', { layers: ({ shear }) => shear }),
  ...CLOUDS,
  rule('icing', { layers: ({ icing }) => icing }),
  falling('rain'),
  falling('sleet'),
  falling('snow'),
  falling('freezing-rain'),
  rule('storm', {
    layers: air => (air.storm ? [{ ...stormCloud(air), value: air.storm }] : []),
    reach: ANY_DISTANCE
  }),
  rule('fog', { layers: ({ fog, hour }) => (fog === null ? [] : [{ lo: hour.ground, hi: fog, value: 1 }]) }),
  rule('haze', {
    layers: ({ haze, hour, lift }) =>
      haze > RULES.hazeMin ? [{ lo: hour.ground, hi: lift?.top ?? hour.ground + DEPTH.haze, value: haze }] : []
  })
];

/** The air of a day; with a launch height, its rain, sleet or snow judged at the launch (`readAt`). */
export function readDay(hours: readonly Hour[], launch?: number): Day {
  const airs = launch === undefined ? hours.map(read) : hours.map(hour => readAt(hour, launch));
  return { airs, features: [...FOLLOWED.flatMap(find => find(airs)), ...arrivals(airs)] };
}
