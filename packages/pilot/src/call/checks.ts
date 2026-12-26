/** The checks of a call. Each one is a hazard, judged for a pilot at launch and for one in the air. */
import type { Wind } from '@av/sky';
import type { AirZone } from '../airspace.ts';
import { windOnLanding, type AirAt, type Facts, type Spot } from '../facts.ts';
import type { Limits } from '../limits.ts';
import { cloudCheck } from './cloud.ts';
import type { Judgement } from './judge.ts';
import { climbCheck, lightCheck, rainCheck, sightCheck, siteCheck, stormCheck } from './weather.ts';
import { aloftCheck, flyingWindCheck, gustCheck, landingCheck, leeCheck, shearCheck, windCheck } from './wind.ts';
import { zoneCheck } from './zone.ts';

type Zone = Pick<AirZone, 'kind'>;
export interface Around {
  /** Wind at the landing, m/s; undefined without a known landing. */
  readonly landing?: number | null;
  /** Airspace that starts at the ground at the launch; undefined if it is not known. */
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
  /** The height that has to be free of cloud, m above the sea. */
  readonly z: number;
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
/** The same at launch and in the air. */
const everywhere = (judge: (at: AirAt, limits: Limits) => Judgement): Rule => ({
  launch: ({ facts, limits }) => judge(facts, limits),
  air: ({ at, limits }) => judge(at, limits)
});
const CHECKS = {
  site: { launch: ({ spot }) => siteCheck(spot), air: never },
  light: everywhere(({ dark }) => lightCheck(dark)),
  storm: everywhere(({ air: { hour } }) => stormCheck(hour)),
  rain: everywhere(({ air: { hour } }) => rainCheck(hour)),
  air: { launch: ({ around }) => zoneCheck(around.airspace), air: ({ airspace }) => zoneCheck(airspace) },
  cloud: {
    launch: ({ facts, spot, limits }) => cloudCheck(facts.air, spot.alt, limits.gap),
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
  lee: { launch: ({ facts, spot }) => (spot.flat ? null : leeCheck(facts, spot)), air: never },
  /* on flat ground the launch is the landing; glides and routes check the one at their end */
  land: {
    launch({ facts, spot, limits, around: { landing } }) {
      const wind = spot.flat ? (facts.wind?.speed ?? null) : landing;
      return wind === undefined ? null : landingCheck(wind, limits);
    },
    air: never
  },
  lift: everywhere(({ air: { hour } }, limits) => climbCheck(hour.lift.climb, limits))
} as const satisfies Record<string, Rule>;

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
/** At the place and the time of a landing, for glides and routes. */
export const landingChecks = ({ air }: AirAt, ground: number, limits: Limits): readonly Judgement[] => [
  cloudCheck(air, ground, 0),
  sightCheck(air.hour, ground),
  landingCheck(windOnLanding(air.hour, ground)?.speed ?? null, limits)
];
export const launchChecks = (launch: AtLaunch): readonly Check[] => checksOf(rule => rule.launch(launch));
export const airChecks = (pilot: InAir): readonly Check[] => checksOf(rule => rule.air(pilot));
