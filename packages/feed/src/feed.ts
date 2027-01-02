/**
 * The interface between the app and its data. Every method returns what is loaded, starts loading what is missing, and
 * notifies subscribers when an answer changes. `live/` implements it with the servers, @av/sample with a fixed week for tests.
 */
import {
  XC_POLARS,
  XC_ROUTE_MODES,
  type XcPolarId,
  type XcRouteMode,
  type XcShapeMode,
  type XcWindowMode
} from '@av/contracts/xc-polars';
import type { XcDay } from '@av/contracts/xc-day';
import type { UnflyableCause, UnflyableReason } from '@av/contracts/xc-route';
import type { AirZone, AreaWind, Box, LatLon, Pos, Relief, Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { DAY_MS } from '@av/air/math';
import { RIDGE_WIND_AGL_M, SINK_MPS, TOO_STRONG_GUST_MPS, TOO_STRONG_MPS } from '@av/soaring/ridge';
import type { Areas } from './areas.ts';
import type { Clock } from './clock.ts';
import type { Reading } from './reading.ts';

export interface Run {
  /** Stable publication identity for matching an XC schedule after a reload. */
  readonly buildId?: string;
  readonly model: string;
  /** Display name, such as `ICON-EU`. */
  readonly name: string;
  /** Size of a grid cell as displayed. */
  readonly gridKm: number;
  /** Epoch ms: start of the run, its forcing run (or start when unforced), and its first and last hour. */
  readonly cycle: number;
  readonly forced: number;
  readonly start: number;
  readonly end: number;
  /** Epoch ms: the last hour with map data. Places have data to the end. */
  readonly mapUntil: number;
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

/** The days of a forecast: today and the next ones. */
export const DAYS = 7;
/** The forecast of a place. All times in the feed are epoch ms. */
export interface Week {
  /** First forecast hour among the runs chosen for this place, when known. */
  readonly start?: number;
  /** The air at a moment: null if no run has it, undefined while it is loading. */
  at(ms: number): Hour | null | undefined;
  /** The run of a moment: the finest one that has it. */
  run(ms: number): Run | null;
}

/**
 * The selected forecast: the best one for each place and hour, or one model, with the best ones after its last hour. With `before` it is a
 * single run of a model and nothing else: 0 is the newest one, 1 the one before it.
 */
export type Choice =
  { readonly model: string | null; readonly before?: undefined } | { readonly model: string; readonly before: number };
/** For keys of cached answers. */
export const choiceKey = ({ model, before }: Choice): string => `${model ?? 'best'}/${before ?? 'all'}`;

/** Fields for the colours of the map. */
export type FieldId =
  | 'climb'
  | 'top'
  | 'rise'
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
/** Ridge wind height above ground (m), straight-flight sink and inclusive cutoffs for wind and gusts (m/s). */
export const RIDGE = {
  above: RIDGE_WIND_AGL_M,
  sink: SINK_MPS,
  windLimitMps: TOO_STRONG_MPS,
  gustLimitMps: TOO_STRONG_GUST_MPS
} as const;
/** The run that an answer over a view is from: that of the finest model here that has these values. */
interface FromRun {
  readonly from: Pick<Run, 'model' | 'name' | 'cycle' | 'forced' | 'buildId' | 'isStored'>;
}
/** Values over a view, in SI units. */
export interface Field extends FromRun {
  /** Null where there is nothing, such as the top of the lift without lift. Undefined where the model has no value. */
  at(x: number, y: number): number | null | undefined;
  /** The strongest value that the grid of the model can show, if it depends on the grid: for `vertical`. */
  readonly strongest?: number | undefined;
  /** True where XC reach is blocked by a forecast hazard (strong wind, gusts, rain or storm). */
  readonly hazardAt?: (x: number, y: number) => boolean;
  /** Optimal open-distance heading, degrees clockwise from north (0..360); null without one. */
  readonly bearingAt?: (x: number, y: number) => number | null;
  /** Epoch ms of the day-peak launch hour at `(x, y)`; null outside day-peak mode. */
  readonly peakAt?: (x: number, y: number) => number | null;
  /** True while showing the coarse XC overview over a zoomed-in area whose detail tiles are missing or loading. */
  readonly approximate?: boolean;
  /** Per-point check for whether `(x, y)` is currently falling back to the coarse XC overview instead of a detail tile. */
  readonly approximateAt?: (x: number, y: number) => boolean;
}

/** XC reach options shared between the XC map layer and the Route XC finder. */
export type XcShape = XcShapeMode;
export type XcWindow = XcWindowMode;
export type XcPolar = XcPolarId;
export type XcMode = XcRouteMode;
export const XC_POLARS_LIST = XC_POLARS;
export const XC_MODES_LIST = XC_ROUTE_MODES;
export { XC_MAX_KM } from '@av/contracts/xc-polars';
export interface XcOptions {
  readonly shape: XcShape;
  readonly window: XcWindow;
  readonly polar: XcPolar;
}
interface XcTurnpoint {
  readonly at: Pos;
  readonly name?: string | undefined;
  readonly groundM?: number | null | undefined;
}
export interface XcTask {
  readonly mode: XcMode;
  readonly closed: boolean;
  /** Task distance, m. */
  readonly metres: number;
  readonly xcMultiplier: number;
  readonly xcPoints: number;
  readonly legShares: readonly number[];
  /** Per-leg achieved ground speeds, m/s (length = turnpoints.length - 1). */
  readonly legSpeeds?: readonly number[] | undefined;
  /** Stationary thermal climb-out dwell at launch before Leg 1 cruise begins, s. */
  readonly launchDwellS?: number | undefined;
  /** Epoch ms of task start and arrival. */
  readonly startMs: number;
  readonly arrivalMs: number;
  /** Overall average speed including climb-out dwell, m/s. */
  readonly averageSpeedMps: number;
  readonly cruxClearanceM: number;
  readonly meanClimbMps: number;
  readonly robustLate30m: boolean;
  readonly domainClipped: boolean;
  readonly dangerAirspace?: boolean | undefined;
  readonly windAdvisory?: boolean | undefined;
  readonly turnpoints: readonly XcTurnpoint[];
}
export type XcUnflyableCause = UnflyableCause;
export interface XcUnflyableDetail {
  readonly cause: XcUnflyableCause;
  readonly scope?: 'start' | 'corridor' | undefined;
  readonly ceilingM?: number | undefined;
  readonly ceilingDatum?: 'MSL' | 'AGL' | undefined;
  readonly flightLevel?: number | undefined;
  readonly windMps?: number | undefined;
  readonly validTime?: string | undefined;
}
export interface XcEstimate extends FromRun {
  readonly controlled?: 'include' | undefined;
  readonly polar: XcPolar;
  readonly trimSpeedMps: number;
  readonly localSolarDate: string;
  readonly recommendedMode: XcMode | null;
  readonly unflyableReason: UnflyableReason | null;
  readonly unflyableDetail?: XcUnflyableDetail | undefined;
  /** Where the run's forecast ends in daylight at the launch on this date. */
  readonly forecastEndsMs?: number | undefined;
  /** The best route of each type, best first. */
  readonly routes: readonly XcTask[];
  /** Routes that go elsewhere and rank close behind the best of their type, best first. */
  readonly alternatives?: readonly XcTask[] | undefined;
}
/** Height of the wind on the map: at the surface, at the top of the lift, or in metres above the sea or the ground. */
export type WindHeight =
  | { readonly kind: 'surface' }
  | { readonly kind: 'top' }
  | { readonly kind: 'sea' | 'ground'; readonly metres: number };
/** Height of the wind at the surface above the ground, m. @internal `@av/sample` reads it. */
export const SURFACE_M = 10;
/** Greatest height with wind over the whole map, m. */
export const WIND_TOP = { sea: 5500, ground: 4000 } as const;
/** A height in metres above the sea or the ground; null out of range. */
export const windHeight = (kind: keyof typeof WIND_TOP, metres: number): WindHeight | null =>
  metres > 0 && metres <= WIND_TOP[kind] ? { kind, metres } : null;
export interface WindField extends FromRun {
  /** The server supplied just the native wind records used by this map. */
  readonly compact?: boolean;
  /** Epoch ms at which the live sampler and any cached vectors stop being usable. */
  readonly expiresAtMs?: number;
  /** m/s to the east and to the north. Null below the ground, undefined where the model has no value. */
  at(x: number, y: number): readonly [number, number] | null | undefined;
  /** At heights above the sea: the wind at a place has a value above this height, m; null where the ground is not known or too high. */
  readonly floor?: (x: number, y: number) => number | null;
  /** At the top of the lift: true where there is no lift, so the wind is the one at the surface. */
  readonly isAtSurface?: (x: number, y: number) => boolean;
}
export interface Airspace extends AirZone {
  /** Unique, also for zones with the same name. */
  readonly id: string;
  /** ICAO class, or the code of another area: `P`, `R`, `Q` for danger, `TMZ`. Empty if there is none. */
  readonly cls: string;
  /** The borders to draw. The rings also follow the edges of map tiles. */
  readonly edges?: readonly (readonly Pos[])[];
  /** Active hours, if a server supplies them. */
  readonly hours: Reading<string>;
}

/** The borders of an airspace as lines. */
export const bordersOf = ({ edges, rings }: Airspace): readonly (readonly Pos[])[] =>
  edges ?? rings.map(ring => [...ring, ring[0]!]);

export interface Found {
  readonly kind: 'launch' | 'town' | 'summit' | 'spot';
  readonly name: string;
  readonly area: string;
  readonly place: LatLon;
}
/** Isobars, or convergence lines. */
export type LineId = 'pressure' | 'meeting';
/** Map data whose availability can be checked without initiating a network fetch. */
export type MapItem = FieldId | LineId | 'wind' | 'xc' | 'airspace';
/** Polylines of positions, each with a value: hPa for an isobar, for a convergence line 1 if it is strong, else 0. */
export interface Lines {
  readonly lines: readonly { readonly value: number | null; readonly points: readonly Pos[] }[];
}

/** Forecast along a route. */
export interface Along {
  /**
   * The air at a point of the route; null without a forecast, undefined while it is loading. `rough` while the surface weather of its grid
   * cell is not loaded, or if a saved cell has only surface data. Supply relief for those cells to provide the missing ground height.
   */
  at(place: Pos, ms: number, relief?: Relief): Hour | null | undefined;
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

/** The columns along a line, and the run they are from: not always that of the hours there. */
export interface AirCut {
  readonly run: Pick<Run, 'model' | 'name'>;
  readonly columns: readonly AirColumn[];
}

/** A place with its height, if known. A launch is assessed at its own height. */
export type Standing = LatLon & Partial<Pick<Spot, 'alt'>>;

export interface Feed {
  /** Whether the data are invented. Views and exported pictures are then marked as a sample. */
  readonly invented?: true;
  /**
   * Calls back after every change of an answer. Until then the same question has the same object as its answer, so what is made from it can stay.
   * Returns a function that stops it.
   */
  subscribe(listener: () => void): () => void;
  /** Call before and after each full draw. During a manual drag pass the selected hour so cold map reads can wait. */
  beginDraw(scrubHour?: number): void;
  endDraw(): void;
  /**
   * Reads answers ahead of the screen, for `pass` of loading ahead: after what the screen needs, in the memory that is left, and without
   * waiting after a failure. They are kept during the pass and for 30 s after it. Pass 'keep' to finish only existing reads.
   */
  ahead<T>(read: () => T, pass: number, batchHours?: boolean | 'keep'): T;
  /** Whether another wide map fits the mobile opening allowance. */
  readonly canCompare: boolean;
  /** A pair of compact maps fits the remaining background memory. */
  readonly canPrime: boolean;
  /** Complete answers read ahead that were removed since: all of them, and those removed to make room for the screen. */
  readonly aheadLost: { readonly any: number; readonly room: number };
  /** Forgets failed requests, so they are sent again. */
  retry(): void;
  /** Whether the last request got an answer. */
  readonly online: boolean;

  clock(place: LatLon): Clock;
  /** Runs for a place, finest grid first. */
  runs(place: LatLon): Reading<readonly Run[]>;
  /** All days, or from an earlier day on if `first` is before today. The day of `first` loads first. */
  week(place: LatLon, choice: Choice, first?: number): Reading<Week>;
  /** Only the day of a moment. */
  day(place: LatLon, choice: Choice, ms: number): Reading<Week>;
  /** `first` is the current moment. The answer is ready with its day; the others follow, unless only this day is asked for. */
  along(points: readonly Pos[], choice: Choice, first: number, onlyDay?: boolean): Reading<Along>;
  /** One moment along a straight line. Only grids of 3.5 km or finer resolve a mountain wave, and HRDPS has no vertical wind. */
  cut(from: Pos, to: Pos, ms: number, choice: Choice): Reading<AirCut>;

  launches(view: Box): Reading<readonly Spot[]>;
  /**
   * The air at the launches in view, by id. Those without an entry are still loading. Many launches have the values of their files, or those of
   * the map, which is read at places `step` world units apart. During a scrub `heldOnly` reads cached answers.
   */
  launchHours(
    view: Box,
    ms: number,
    choice: Choice,
    step: number,
    heldOnly?: boolean
  ): Reading<ReadonlyMap<string, Hour | null>>;
  /**
   * The week of a launch in a list `among` others. Launches that are close together have it from one file, with the wind above them at one height
   * only. `first` is the moment whose day loads first.
   */
  launchWeek(launch: LatLon, among: readonly LatLon[], choice: Choice, first?: number): Reading<Week>;
  /** The air at places anywhere, in their order, as in the week of each. */
  hoursAt(places: readonly Standing[], ms: number, choice: Choice): Reading<readonly (Hour | null | undefined)[]>;
  /** Any place on the map, with its terrain. */
  spot(place: LatLon, name?: string): Reading<Spot>;
  find(text: string, near: LatLon): Reading<readonly Found[]>;
  /** Search by name. */
  readonly finds: readonly Found['kind'][];

  /** Heights in a box, about `cell` metres apart. */
  relief(view: Box, cell: number): Reading<Relief>;
  /** For a map that reads it at places `step` world units apart, 0 for any place. A value stands for the cells around such a place. */
  field(id: FieldId, ms: number, view: Box, choice: Choice, step: number, immediate?: boolean): Reading<Field>;
  /** Precomputed 4-polar XC reach over a view, in m (with optional hazard/bearing/peak metadata). `day` is the date of `ms` on the clock that is shown. */
  xc(options: XcOptions, ms: number, view: Box, choice: Choice, day: XcDay): Reading<Field>;
  /** Suggested XC tasks (`fai`, `flat`, `oar`, `open`) from `origin` starting at or after `ms` (or across its solar day when `startMode` is `'day'`). */
  xcRoutes(
    origin: Standing,
    ms: number,
    polar: XcPolar,
    choice: Choice,
    startMode?: XcWindow,
    controlled?: XcEstimate['controlled']
  ): Reading<XcEstimate>;
  /** The same. For places farther apart than the cells of the model it can be the mean of some cells. */
  wind(
    height: WindHeight,
    ms: number,
    view: Box,
    choice: Choice,
    step: number,
    immediate?: boolean
  ): Reading<WindField> & {
    /** A native compact projection is eligible while loading. The completed field says whether it was used. */
    readonly compact?: boolean;
  };
  winds(ms: number, view: Box, choice: Choice): Reading<AreaWind>;
  lines(id: LineId, ms: number, view: Box, choice: Choice): Reading<Lines>;
  airspace(view: Box): Reading<readonly Airspace[]>;
  /** Synchronous, non-fetching availability check for a map layer or overlay. Null if available or not known to be missing. `day` is for XC in Day mode. */
  layerLack(
    what: MapItem,
    ms: number,
    view: Box,
    choice: Choice,
    step?: number,
    height?: WindHeight,
    day?: XcDay
  ): Reading<never> | null;

  /** Whether this feed saves areas for offline use. Read without loading anything, unlike `areas()`. If true, `areas()` is not missing with gap `'areas'`. */
  readonly savesAreas: boolean;
  /** Areas saved for offline use. */
  areas(): Reading<Areas>;
}
