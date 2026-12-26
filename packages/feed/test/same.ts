/** The contract of a feed: until the data change, the same question has the same object as its answer. */
import { squareAround, xy, type LatLon, type Spot, type Station } from '@av/pilot';
import type { Choice, Feed } from '../src/feed.ts';
import { valueOf, type Reading } from '../src/reading.ts';

type Method = Exclude<keyof Feed, 'subscribe' | 'beginDraw' | 'retry' | 'online' | 'clock' | 'finds' | 'invented'>;
export type Questions = Readonly<Record<Method, () => Reading<unknown>>>;
interface Subject {
  readonly place: LatLon;
  readonly spot: Spot;
  readonly station: Station;
  readonly ms: number;
}
const CHOICE: Choice = { model: null };
/** Half of the side of the map view, units. */
const HALF = 300;
export function questionsTo(feed: Feed, { place, spot, station, ms }: Subject): Questions {
  const at = xy(place.lat, place.lon);
  const end = xy(place.lat, place.lon + 0.05);
  const view = squareAround(at, HALF);
  return {
    runs: () => feed.runs(place),
    week: () => feed.week(place, CHOICE),
    along: () => feed.along([at, end], CHOICE, ms),
    cut: () => feed.cut(at, end, ms, CHOICE),
    launches: () => feed.launches(view),
    launchHours: () => feed.launchHours(view, ms, CHOICE),
    hoursAt: () => feed.hoursAt([spot], ms, CHOICE),
    launchWeeks: () => feed.launchWeeks(view, CHOICE),
    spot: () => feed.spot(place),
    landing: () => feed.landing(spot),
    landings: () => feed.landings(view),
    lift: () => feed.lift(place),
    find: () => feed.find('el', place),
    relief: () => feed.relief(view, 200),
    field: () => feed.field('top', ms, view, CHOICE, 0),
    wind: () => feed.wind({ kind: 'top' }, ms, view, CHOICE),
    winds: () => feed.winds(ms, view, CHOICE),
    lines: () => feed.lines('pressure', ms, view, CHOICE),
    airspace: () => feed.airspace(view),
    areas: () => feed.areas(),
    stations: () => feed.stations(view),
    observed: () => feed.observed(station)
  };
}
/** The methods whose second answer is another object. */
export const madeAnew = (questions: Questions): readonly string[] =>
  Object.entries(questions)
    .filter(([, ask]) => valueOf(ask()) !== valueOf(ask()))
    .map(([method]) => method);
