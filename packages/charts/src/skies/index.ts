/** The example skies of both guides: test days, some of them recorded, and cases that those do not have. `skies.json` holds them packed. */
import { readDay, type Day, type Place } from '@av/air';
import { perObject } from '@av/air/cache';
import { openHour, type Sky } from './packed.ts';

export type { Sky } from './packed.ts';

export const skyDay = perObject(({ hours, at }: Sky): Day => readDay(hours.map(hour => openHour(hour, at))));

/** Height of the launch above the valley, and of the valley above the ground of the forecast, m. */
const LAUNCH = 700;
const VALLEY = 20;
/** Points and length of the slope in front of the launch and of the ridge behind it, m. */
const FRONT = { points: 40, reach: 2600 };
const BACK = { points: 20, reach: 1200, high: 160 };
/** Share of the front that is flat valley. */
const FLOOR = 0.24;
const steps = (count: number): readonly number[] => Array.from({ length: count + 1 }, (_, i) => i / count);
/** All examples have the same hill. */
export const skyPlace = perObject((sky: Sky): Place => {
  const { lat, lon } = sky;
  const valley = skyDay(sky).airs[0]!.hour.ground + VALLEY;
  const launch = valley + LAUNCH;
  const slope = (share: number): number => Math.max(0, (share - FLOOR) / (1 - FLOOR)) ** 1.25;
  return {
    name: '',
    lat,
    lon,
    kind: 'slope',
    launch,
    faces: 180,
    front: steps(FRONT.points).map(share => [-FRONT.reach * (1 - share), valley + LAUNCH * slope(share)]),
    back: steps(BACK.points).map(share => [BACK.reach * share, launch + BACK.high * Math.sin(share * Math.PI * 0.8)])
  };
});
