/** The contract of a feed: until the data change, the same question has the same object as its answer. */
import { squareAround, xy, type LatLon, type Spot } from '@av/pilot';
import type { Choice, Feed } from '../src/feed.ts';
import { valueOf, type Reading } from '../src/reading.ts';
import { utcDay } from './xc.ts';

type Method = Exclude<
  keyof Feed,
  | 'subscribe'
  | 'beginDraw'
  | 'endDraw'
  | 'ahead'
  | 'aheadLost'
  | 'canCompare'
  | 'canPrime'
  | 'retry'
  | 'online'
  | 'clock'
  | 'finds'
  | 'savesAreas'
  | 'invented'
  | 'layerLack'
>;
type Questions = Readonly<Record<Method | 'ridge', () => Reading<unknown>>>;
interface Subject {
  readonly place: LatLon;
  readonly spot: Spot;
  readonly ms: number;
}
const CHOICE: Choice = { model: null };
/** Half of the side of the map view, units. */
const HALF = 300;
export function questionsTo(feed: Feed, { place, spot, ms }: Subject): Questions {
  const at = xy(place.lat, place.lon);
  const end = xy(place.lat, place.lon + 0.05);
  const view = squareAround(at, HALF);
  return {
    runs: () => feed.runs(place),
    week: () => feed.week(place, CHOICE),
    day: () => feed.day(place, CHOICE, ms),
    along: () => feed.along([at, end], CHOICE, ms),
    cut: () => feed.cut(at, end, ms, CHOICE),
    launches: () => feed.launches(view),
    launchHours: () => feed.launchHours(view, ms, CHOICE, 0),
    hoursAt: () => feed.hoursAt([spot], ms, CHOICE),
    launchWeek: () => feed.launchWeek(spot, [spot], CHOICE),
    spot: () => feed.spot(place),
    find: () => feed.find('el', place),
    relief: () => feed.relief(view, 200),
    field: () => feed.field('top', ms, view, CHOICE, 0),
    ridge: () => feed.field('ridge', ms, view, CHOICE, 0),
    xc: () => feed.xc({ shape: 'open', window: 'hour', polar: 'pg-sport' }, ms, view, CHOICE, utcDay(ms)),
    xcRoutes: () => feed.xcRoutes(spot, ms, 'pg-sport', CHOICE),
    wind: () => feed.wind({ kind: 'top' }, ms, view, CHOICE, 0),
    winds: () => feed.winds(ms, view, CHOICE),
    lines: () => feed.lines('pressure', ms, view, CHOICE),
    airspace: () => feed.airspace(view),
    areas: () => feed.areas()
  };
}
/** The methods whose second answer is another object. */
export const madeAnew = (questions: Questions): readonly string[] =>
  Object.entries(questions)
    .filter(([, ask]) => valueOf(ask()) !== valueOf(ask()))
    .map(([method]) => method);

/** Whether `savesAreas` disagrees with `areas()`: it says so exactly when `areas()` is not missing with gap `'areas'`. */
export function misstatesAreas(feed: Feed): boolean {
  const areas = feed.areas();
  return feed.savesAreas === (areas.state === 'blank' && areas.gap === 'areas');
}
