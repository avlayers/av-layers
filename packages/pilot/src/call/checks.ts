/** The checks of a call. Each one is a hazard, judged for a pilot at launch and for one in the air. */
import type { AirZone } from '../airspace.ts';
import type { AirAt, Facts, Spot, Wind } from '../facts.ts';
import type { Limits } from '../limits.ts';
import { cloudCheck } from './cloud.ts';
import type { Judgement } from './judge.ts';
import { climbCheck, lightCheck, rainCheck, siteCheck, stormCheck } from './weather.ts';
import { aloftCheck, flyingWindCheck, gustCheck, landingCheck, leeCheck, shearCheck, windCheck } from './wind.ts';
import { zoneCheck } from './zone.ts';

export interface Around {
  /** Wind at the landing, m/s; undefined without a known landing. */
  readonly landing?: number | null;
  /** Airspace that starts at the ground at the launch; undefined if it is not known. */
  readonly airspace?: Pick<AirZone, 'kind'> | null;
}
interface AtLaunch {
  readonly facts: Facts;
  readonly spot: Spot;
  readonly limits: Limits;
  readonly around: Around;
}
interface InAir {
  readonly at: AirAt;
  /** The height that has to be free of cloud, m above the sea. */
  readonly z: number;
  /** Wind at flying height. */
  readonly wind: Wind | null;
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
  /* glides and routes check the airspace on their way, and the landing at its end */
  air: { launch: ({ around }) => zoneCheck(around.airspace), air: never },
  cloud: {
    launch: ({ facts, spot, limits }) => cloudCheck(facts.air, spot.alt, limits.gap),
    air: ({ at, z }) => cloudCheck(at.air, z, 0)
  },
  gust: {
    launch: ({ facts, limits }) => gustCheck(facts, limits),
    air: ({ at, limits }) => gustCheck({ ...at.air.hour, wind: null }, limits)
  },
  wind: {
    launch: ({ facts, spot, limits }) => windCheck(facts, spot, limits),
    air: ({ wind, limits }) => flyingWindCheck(wind, limits)
  },
  aloft: {
    launch: ({ facts }) => aloftCheck(facts),
    air: ({ at, wind }) => aloftCheck({ above: wind && wind.speed, aloft: wind, risks: at.air.hour.risks })
  },
  shear: { launch: ({ facts, spot }) => (spot.flat ? shearCheck(facts) : null), air: never },
  lee: { launch: ({ facts, spot }) => (spot.flat ? null : leeCheck(facts, spot)), air: never },
  land: {
    launch: ({ spot, limits, around: { landing } }) =>
      spot.flat || landing === undefined ? null : landingCheck(landing, limits),
    air: never
  },
  lift: everywhere(({ air: { hour } }, limits) => climbCheck(hour.lift.climb, limits))
} as const satisfies Record<string, Rule>;

export type CheckId = keyof typeof CHECKS;
export interface Check extends Judgement {
  readonly id: CheckId;
}
const RULES = Object.entries(CHECKS) as readonly (readonly [CheckId, Rule])[];
const checksOf = (judge: (rule: Rule) => Judgement | null): readonly Check[] =>
  RULES.flatMap(([id, rule]) => {
    const judged = judge(rule);
    return judged ? [{ id, ...judged }] : [];
  });
export const launchChecks = (launch: AtLaunch): readonly Check[] => checksOf(rule => rule.launch(launch));
export const airChecks = (pilot: InAir): readonly Check[] => checksOf(rule => rule.air(pilot));
