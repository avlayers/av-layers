/**
 * The interface between the app and its data. Every method returns what is loaded, starts loading what is missing, and
 * notifies subscribers when an answer changes. `live/` implements it with the servers, @av/sample with a fixed week for tests.
 */
import type { AirZone, AreaWind, Box, LatLon, Observation, Pos, Relief, Spot, Station } from '@av/pilot';
import type { Hour } from '@av/sky';
import { DAY_MS } from '@av/sky/math';
import type { Areas } from './areas.ts';
import type { Clock } from './clock.ts';
import type { Reading } from './reading.ts';

export interface Run {
  readonly model: string;
  /** Display name, such as `ICON-EU`. */
  readonly name: string;
  /** Size of a grid cell as displayed. */
  readonly gridKm: number;
  /** Epoch ms: start of the run, and its last hour. */
  readonly cycle: number;
  readonly end: number;
  /** A newer run is overdue. */
  readonly late: boolean;
  /** From the storage of the phone, because the server did not answer. It can have a newer one. */
  readonly isStored?: boolean;
  /** The server has a newer run, but parts of it did not load. */
  readonly isBehind?: boolean;
}

/** The days that a run covers, at least one. */
export const daysOf = ({ cycle, end }: Pick<Run, 'cycle' | 'end'>): number =>
  Math.max(1, Math.round((end - cycle) / DAY_MS));

/** The forecast of a place for all days of its runs. All times in the feed are epoch ms. */
export interface Week {
  /** The air at a moment: null if no run has it, undefined while it is loading. */
  at(ms: number): Hour | null | undefined;
  /** The run of a moment: the finest one that has it. */
  run(ms: number): Run | null;
}

/**
 * The selected forecast: the best one for each place and hour, or one model. Only a model has earlier runs, because the best one can change
 * from one run to the next: `before` counts them back from the newest.
 */
export type Choice =
  { readonly model: string | null; readonly before?: undefined } | { readonly model: string; readonly before: number };

/** Fields for the colours of the map. */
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
/** Ridge lift: the wind this far above the ground, m, minus the sink rate of a glider in straight flight close to its least sink, m/s. */
export const RIDGE = { above: 50, sink: 1 } as const;
/** Values over a view, in SI units. */
export interface Field {
  /** Null where there is nothing, such as the top of the lift without lift. Undefined where the model has no value. */
  at(x: number, y: number): number | null | undefined;
  /** Name of the model, if it is not the finest one here, which does not have these values. */
  readonly model?: string | undefined;
  /** The strongest value that the grid of the model can show, if it depends on the grid: for `vertical`. */
  readonly strongest?: number | undefined;
}
/** Height of the wind on the map: at the top of the lift, or in metres above the sea or the ground. */
export type WindHeight = { readonly kind: 'top' } | { readonly kind: 'sea' | 'ground'; readonly metres: number };
/** The lowest wind on the map. */
export const LOWEST_WIND = { kind: 'ground', metres: 100 } as const satisfies WindHeight;
/** Greatest height with wind over the whole map, m. */
const WIND_TOP = { sea: 5500, ground: 4000 };
/** A height in metres above the sea or the ground; null out of range. */
export const windHeight = (kind: keyof typeof WIND_TOP, metres: number): WindHeight | null =>
  metres > 0 && metres <= WIND_TOP[kind] ? { kind, metres } : null;
export interface WindField {
  /** m/s to the east and to the north. Null below the ground or without lift, undefined where the model has no value. */
  at(x: number, y: number): readonly [number, number] | null | undefined;
}
export interface Airspace extends AirZone {
  /** Unique, also for zones with the same name. */
  readonly id: string;
  /** ICAO class, or empty. */
  readonly cls: string;
  /** The borders to draw. The rings also follow the edges of map tiles. */
  readonly edges?: readonly (readonly Pos[])[];
  /** Active hours, if a server supplies them. */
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
/** Isobars, or convergence lines. */
export type LineId = 'pressure' | 'meeting';
/** Polylines of positions, each with a value. */
export interface Lines {
  readonly lines: readonly { readonly value: number | null; readonly points: readonly Pos[] }[];
}

/** Forecast along a route. */
export interface Along {
  /**
   * The air at a point of the route; null without a forecast, undefined while it is loading. `rough` while the surface weather of its grid
   * cell is not loaded.
   */
  at(place: Pos, ms: number): Hour | null | undefined;
}
/** Vertical section of the air along a straight line. */
export interface AirColumn {
  /** Distance from the start of the line, m. */
  readonly metres: number;
  readonly ground: number | null;
  /** Ascending heights above the sea, and at each height the vertical wind and the wind along the line, m/s, and the relative humidity, 0 to 100. */
  readonly z: readonly number[];
  readonly rise: readonly (number | null)[];
  readonly along: readonly (number | null)[];
  readonly humidity: readonly (number | null)[];
}

/** The forecast of a launch, and the one of its landing if that is known. */
export interface LaunchWeek {
  readonly spot: Spot;
  readonly week: Week;
  readonly landing?: { readonly alt: number; readonly week: Week };
}

/** A place with its height, if known. A launch is assessed at its own height. */
export type Standing = LatLon & Partial<Pick<Spot, 'alt'>>;

export interface Feed {
  /** Whether the data are invented. Views and exported pictures are then marked as a sample. */
  readonly invented?: true;
  /** Calls back after every change of an answer. Returns a function that stops it. */
  subscribe(listener: () => void): () => void;
  /** Call it before every draw of the whole page. What was not read since shortly before the last draw is no longer needed. */
  beginDraw(): void;
  /** Forgets failed requests, so they are sent again. */
  retry(): void;
  /** Whether the last request got an answer. */
  readonly online: boolean;

  clock(place: LatLon): Clock;
  /** Runs for a place, finest grid first. */
  runs(place: LatLon): Reading<readonly Run[]>;
  /** `first` is the moment that is loaded first. */
  week(place: LatLon, choice: Choice, first?: number): Reading<Week>;
  /** `first` is the current moment. The answer is ready with its day; the others follow. */
  along(points: readonly Pos[], choice: Choice, first: number): Reading<Along>;
  /** One moment along a straight line. Only grids of 3.5 km or finer resolve a mountain wave. */
  cut(from: Pos, to: Pos, ms: number, choice: Choice): Reading<readonly AirColumn[]>;

  launches(view: Box): Reading<readonly Spot[]>;
  /** The air at the launches in view from map data, by id. A launch that is not in the map is still loading. */
  launchHours(view: Box, ms: number, choice: Choice): Reading<ReadonlyMap<string, Hour | null>>;
  /** The same for a list of places anywhere, in their order. */
  hoursAt(places: readonly Standing[], ms: number, choice: Choice): Reading<readonly (Hour | null | undefined)[]>;
  /** Any place on the map, with its terrain. */
  spot(place: LatLon, name?: string): Reading<Spot>;
  landing(spot: Spot): Reading<Landing | null>;
  /** Landing fields in a box. */
  landings(view: Box): Reading<readonly Landing[]>;
  /** Distance to the nearest lift station, m; null if there is none near. */
  lift(place: LatLon): Reading<number | null>;
  find(text: string, near: LatLon): Reading<readonly Found[]>;
  /** Search by name. */
  readonly finds: readonly Found['kind'][];

  /** Heights in a box, about `cell` metres apart. */
  relief(view: Box, cell: number): Reading<Relief>;
  /** For a map that reads it at places `step` world units apart, 0 for any place. A value stands for the cells around such a place. */
  field(id: FieldId, ms: number, view: Box, choice: Choice, step: number): Reading<Field>;
  wind(height: WindHeight, ms: number, view: Box, choice: Choice): Reading<WindField>;
  winds(ms: number, view: Box, choice: Choice): Reading<AreaWind>;
  lines(id: LineId, ms: number, view: Box, choice: Choice): Reading<Lines>;
  airspace(view: Box): Reading<readonly Airspace[]>;

  /** Areas saved for offline use. */
  areas(): Reading<Areas>;

  stations(view: Box): Reading<readonly Seen[]>;
  /** Readings of one station today, oldest first. */
  observed(station: Station): Reading<readonly Observation[]>;

  /** All launches in view with all their hours, for the time bar of the map. */
  launchWeeks(view: Box, choice: Choice): Reading<readonly LaunchWeek[]>;
}
