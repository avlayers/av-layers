/**
 * The one door between the screens and the outside. Every method answers at once from what is already here, starts the load when
 * something is missing, and tells subscribers when the answer changed. `live/` asks the servers; @av/sample invents a week for tests.
 */
import type { AirZone, Box, LatLon, Observation, Pos, Relief, Spot, Station } from '@av/pilot';
import type { Hour } from '@av/sky';
import type { Areas } from './areas.ts';
import type { Clock } from './clock.ts';
import type { Reading } from './reading.ts';

export interface Run {
  readonly model: string;
  /** The way pilots say it: `ICON-EU`. */
  readonly name: string;
  readonly gridKm: number;
  /** Epoch ms: when the model started, its last hour on the map, its last hour at one place. */
  readonly cycle: number;
  readonly mapEnd: number;
  readonly end: number;
  /** A newer run should have been here by now. */
  readonly late: boolean;
}

/** One place through every day its runs cover. Moments are epoch ms, here and in every other door. */
export interface Week {
  /** The air at a moment: null where no run has it, undefined while it is on its way. */
  at(ms: number): Hour | null | undefined;
  /** The run it comes from, or will come from: the finest one that has it. */
  run(ms: number): Run | null;
}

/** Which forecast to read: the best one for the place, or one model; `before` counts runs back from the newest. */
export interface Choice {
  readonly model: string | null;
  readonly before?: number;
}

/** What can colour the map. */
export type FieldId =
  | 'climb'
  | 'top'
  | 'stars'
  | 'ridge'
  | 'vertical'
  | 'cape'
  | 'sight'
  | 'gust'
  | 'rain'
  | 'storm'
  | 'base'
  | 'cover'
  | 'low-cloud';
/** Values over a view, in SI units. null where the model says nothing. */
export interface Field {
  at(x: number, y: number): number | null;
}
/** Wind at launch height, at the top of the lift, or at metres above the sea or the ground. */
export type WindHeight =
  { readonly kind: 'launch' | 'top' } | { readonly kind: 'sea' | 'ground'; readonly metres: number };
/** Up to here somebody forecasts the wind over a whole map, m. */
const WIND_TOP = { sea: 5500, ground: 4000 };
/** The wind so many metres above the sea or the ground, or null where nobody forecasts it. */
export const windHeight = (kind: keyof typeof WIND_TOP, metres: number): WindHeight | null =>
  metres > 0 && metres <= WIND_TOP[kind] ? { kind, metres } : null;
export interface WindField {
  /** m/s to the east and to the north. */
  at(x: number, y: number): readonly [number, number] | null;
}

export interface Airspace extends AirZone {
  /** Tells zones with one name apart. */
  readonly id: string;
  /** ICAO class, or empty. */
  readonly cls: string;
  /** The borders to draw, where the rings also follow the cuts between map tiles. */
  readonly edges?: readonly (readonly Pos[])[];
  /** Hours it is active, once a server says so. */
  readonly hours: Reading<string>;
}

/** The borders of an airspace as lines. */
export const bordersOf = ({ edges, rings }: Airspace): readonly (readonly Pos[])[] =>
  edges ?? rings.map(ring => [...ring, ring[0]!]);

export interface Landing {
  readonly name: string;
  readonly at: Pos;
  readonly alt: number;
}
export interface Found {
  readonly kind: 'launch' | 'town' | 'summit' | 'spot';
  readonly name: string;
  readonly area: string;
  readonly place: LatLon;
}
export interface Seen {
  readonly station: Station;
  readonly now: Observation;
}
/** Isobars, or lines where winds meet. */
export type LineId = 'pressure' | 'meeting';
/** Polylines of positions with a value. */
export interface Lines {
  readonly lines: readonly { readonly value: number | null; readonly points: readonly Pos[] }[];
}

/** Forecast along a route. */
export interface Along {
  /** The air at a point of the route, or null without a forecast. `rough` where the weather of that very grid cell is not loaded. */
  at(place: Pos, ms: number): Hour | null;
}
/** Air along a straight line, cut open from the ground up. */
export interface AirColumn {
  /** Metres from the start of the line. */
  readonly metres: number;
  readonly ground: number | null;
  /** Rising heights above the sea, and what the air does there: up or down and along the line, m/s; relative humidity, 0 to 100. */
  readonly z: readonly number[];
  readonly rise: readonly (number | null)[];
  readonly along: readonly (number | null)[];
  readonly humidity: readonly (number | null)[];
}

/** A place whose height and kind may be known: a launch is judged at its own height. */
export type Standing = LatLon & Partial<Pick<Spot, 'alt' | 'flat'>>;

export interface Feed {
  /** The numbers are made up. Every screen and every picture that leaves the phone says so. */
  readonly invented?: true;
  /** Told after any answer changed. Returns the way to stop listening. */
  subscribe(listener: () => void): () => void;
  /** Drops what failed, so the next question asks again. */
  retry(): void;
  /** Whether the last question to a server got through. */
  readonly online: boolean;

  clock(place: LatLon): Clock;
  /** Runs over a place, finest grid first. */
  runs(place: LatLon): Reading<readonly Run[]>;
  /** `first` is the moment that loads before all others. */
  week(place: LatLon, choice: Choice, first?: number): Reading<Week>;
  /** `first` is the moment in view. */
  along(points: readonly Pos[], choice: Choice, first: number): Reading<Along>;
  /** One moment along a straight line. Only grids of 3.5 km or finer can hold a mountain wave. */
  cut(from: Pos, to: Pos, ms: number, choice: Choice): Reading<readonly AirColumn[]>;

  launches(view: Box): Reading<readonly Spot[]>;
  /** The air at the launches in view, by id, as far as the maps tell: what the marks on the map are made of. A launch that is missing is still on its way. */
  launchHours(view: Box, ms: number, choice: Choice): Reading<ReadonlyMap<string, Hour | null>>;
  /** The same for a list of places that need not lie together, in their order. */
  hoursAt(places: readonly Standing[], ms: number, choice: Choice): Reading<readonly (Hour | null | undefined)[]>;
  /** A place the pilot picked, with the ground it stands on. */
  spot(place: LatLon, name?: string): Reading<Spot>;
  landing(spot: Spot): Reading<Landing | null>;
  /** Every landing field over a box. */
  landings(view: Box): Reading<readonly Landing[]>;
  /** Metres to the nearest lift station, null where none is close. */
  lift(place: LatLon): Reading<number | null>;
  find(text: string, near: LatLon): Reading<readonly Found[]>;
  /** What the search knows. */
  readonly finds: readonly Found['kind'][];

  /** Heights over a box, about `cell` metres apart. */
  relief(view: Box, cell: number): Reading<Relief>;
  field(id: FieldId, ms: number, view: Box, choice: Choice): Reading<Field>;
  wind(height: WindHeight, ms: number, view: Box, choice: Choice): Reading<WindField>;
  lines(id: LineId, ms: number, view: Box, choice: Choice): Reading<Lines>;
  airspace(view: Box): Reading<readonly Airspace[]>;

  /** What is kept on the phone. */
  areas(): Reading<Areas>;

  stations(view: Box): Reading<readonly Seen[]>;
  /** Today's readings of one station, oldest first. */
  observed(station: Station): Reading<readonly Observation[]>;

  /** Every launch in view with all its hours: what the bar of the whole map and the mark of a day that turned are made of. */
  launchWeeks(view: Box, choice: Choice): Reading<readonly { readonly spot: Spot; readonly week: Week }[]>;
}
