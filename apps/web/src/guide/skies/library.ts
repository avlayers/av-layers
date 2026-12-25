/** The example skies: test days of v1, some of them recorded, and cases that those do not have. They load with the first visit to the guide. */
import { blank, LOADING, ready, type Reading } from '@av/feed';
import { readDay, type Day, type Place } from '@av/sky';
import { render } from '../../core/frames.ts';
import { watch } from '../../core/run.ts';
import { openHour, type Sky } from './packed.ts';
import file from './skies.json?url';

let all: ReadonlyMap<string, Sky> = new Map();
let state: Reading<readonly Sky[]> | null = null;
async function load(): Promise<void> {
  try {
    const response = await fetch(file);
    const list = (await response.json()) as readonly Sky[];
    all = new Map(list.map(sky => [sky.id, sky]));
    state = ready(list);
  } catch {
    state = blank('failed');
  }
  render();
}
/** Loads them on first use, and again after a failure and a retry. */
export function skies(): Reading<readonly Sky[]> {
  if (!state) {
    state = LOADING;
    void load();
  }
  return state;
}
watch(name => {
  if (name === 'retry' && state?.state === 'blank') state = null;
});

const days = new Map<string, Day>();
export function dayOf(id: string): Day {
  const cached = days.get(id);
  if (cached) return cached;
  const { hours, at } = all.get(id)!;
  const day = readDay(hours.map(hour => openHour(hour, at)));
  days.set(id, day);
  return day;
}
export const groundOf = (id: string): number => dayOf(id).airs[0]!.hour.ground;

/** Height of the launch above the landing, and of the landing above the ground of the forecast, m. */
const LAUNCH = 700;
const LANDING = 20;
/** Points and length of the slope in front of the launch and of the ridge behind it, m. */
const FRONT = { points: 40, reach: 2600 };
const BACK = { points: 20, reach: 1200, high: 160 };
/** Share of the front that is flat valley. */
const FLOOR = 0.24;
const steps = (count: number): readonly number[] => Array.from({ length: count + 1 }, (_, i) => i / count);
const places = new Map<string, Place>();
/** All examples have the same hill. */
export function placeOf(id: string): Place {
  const cached = places.get(id);
  if (cached) return cached;
  const { lat, lon } = all.get(id)!;
  const landing = groundOf(id) + LANDING;
  const launch = landing + LAUNCH;
  const slope = (share: number): number => Math.max(0, (share - FLOOR) / (1 - FLOOR)) ** 1.25;
  const place: Place = {
    name: '',
    lat,
    lon,
    kind: 'slope',
    launch,
    landing,
    faces: 180,
    front: steps(FRONT.points).map(share => [-FRONT.reach * (1 - share), landing + LAUNCH * slope(share)]),
    back: steps(BACK.points).map(share => [BACK.reach * share, launch + BACK.high * Math.sin(share * Math.PI * 0.8)])
  };
  places.set(id, place);
  return place;
}
