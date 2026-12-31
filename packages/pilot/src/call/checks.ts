/** The checks of a call. Each one is a hazard, judged for a pilot at launch and for one in the air. */
import type { Wind } from '@av/air';
import type { AirZone, Heights } from '../airspace.ts';
import { windOnGround, type AirAt, type Facts, type Spot } from '../facts.ts';
import type { Limits } from '../limits.ts';
import { cloudCheck } from './cloud.ts';
import type { Judgement } from './judge.ts';
import { lightCheck, rainCheck, sightCheck, siteCheck, stormCheck } from './weather.ts';
import { aloftCheck, flyingWindCheck, groundWindCheck, gustCheck, leeCheck, shearCheck, windCheck } from './wind.ts';
import { zoneCheck } from './zone.ts';

type Zone = Pick<AirZone, 'kind'>;
export interface Around {
  /** Airspace that starts at the ground at the launch, or around the wing; undefined if it is not known. */
  readonly airspace?: Zone | null;
}
interface AtLaunch {
  readonly facts: Facts;
  readonly spot: Spot;
  readonly limits: Limits;
  readonly around: Around;
}
export interface InAir {
  readonly at: AirAt;
  /** The height or range of heights that has to be free of cloud, m above the sea. */
  readonly z: number | Heights;
  /** Wind at flying height. */
  readonly wind: Wind | null;
  /** Airspace around the pilot; undefined if it is not known. */
  readonly airspace: Zone | null | undefined;
  readonly limits: Limits;
}
/** Null if a check does not apply. */
interface Rule {
  readonly launch: (launch: AtLaunch) => Judgement | null;
  readonly air: (pilot: InAir) => Judgement | null;
}
const never = (): null => null;
/** A cloud base this close above launch is a care, m. */
const LOW_BASE = 150;
/** The same at launch and in the air. */
const everywhere = (judge: (at: AirAt, limits: Limits) => Judgement): Rule => ({
  launch: ({ facts, limits }) => judge(facts, limits),
  air: ({ at, limits }) => judge(at, limits)
});
const CHECKS = {
  site: { launch: ({ spot }) => siteCheck(spot), air: never },
  light: everywhere(({ light }) => lightCheck(light)),
  storm: everywhere(({ air: { hour } }) => stormCheck(hour)),
  rain: everywhere(({ air: { hour } }) => rainCheck(hour)),
  air: { launch: ({ around }) => zoneCheck(around.airspace), air: ({ airspace }) => zoneCheck(airspace) },
  cloud: {
    launch: ({ facts, spot }) => cloudCheck(facts.air, spot.alt, LOW_BASE),
    air: ({ at, z }) => cloudCheck(at.air, z, 0)
  },
  /* it is the one near the ground, so for a flight it counts at the landing */
  sight: { launch: ({ facts, spot }) => sightCheck(facts.hour, spot.alt), air: never },
  gust: {
    launch: ({ facts, limits }) => gustCheck(facts, limits),
    air: ({ at, limits }) => gustCheck({ ...at.air.hour, wind: null }, limits)
  },
  wind: {
    launch: ({ facts, spot, limits }) => windCheck(facts, spot, limits),
    air: ({ wind, limits }) => flyingWindCheck(wind, limits)
  },
  aloft: {
    launch: ({ facts, limits }) => aloftCheck(facts, limits),
    air: ({ at, wind, limits }) =>
      aloftCheck({ above: wind && wind.speed, aloft: wind, risks: at.air.hour.risks }, limits)
  },
  shear: { launch: ({ facts, spot, limits }) => (spot.flat ? shearCheck(facts, limits) : null), air: never },
  lee: { launch: ({ facts, spot }) => (spot.flat ? null : leeCheck(facts, spot)), air: never }
} as const satisfies Record<string, Rule>;

/** Whether an hour is without lift for everybody, whatever its forecast says: at night, in a storm and in rain. */
export const isGrounded = ({ light, hour }: Facts): boolean =>
  [lightCheck(light), stormCheck(hour), rainCheck(hour)].some(({ verdict }) => verdict === 'no');

export type CheckId = keyof typeof CHECKS;
export interface Check extends Judgement {
  readonly id: CheckId;
}
const ALL = Object.entries(CHECKS) as readonly (readonly [CheckId, Rule])[];
const checksOf = (judge: (rule: Rule) => Judgement | null): readonly Check[] =>
  ALL.flatMap(([id, rule]) => {
    const judged = judge(rule);
    return judged ? [{ id, ...judged }] : [];
  });
/** On the ground at the end of a glide or a route. */
export const goalChecks = ({ air }: AirAt, ground: number, limits: Limits): readonly Judgement[] => [
  cloudCheck(air, ground, 0),
  sightCheck(air.hour, ground),
  groundWindCheck(windOnGround(air.hour, ground), limits)
];
export const launchChecks = (launch: AtLaunch): readonly Check[] => checksOf(rule => rule.launch(launch));
export const airChecks = (pilot: InAir): readonly Check[] => checksOf(rule => rule.air(pilot));
