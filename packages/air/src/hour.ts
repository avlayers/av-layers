/**
 * The input of all pictures: one `Hour` is the air over a place, in SI units.
 *
 * - `null` means that the source does not have the value. It is never replaced by 0 or by an estimate; the picture shows a gap.
 * - Heights are in m above the sea. Wind `u` is to the east and `v` to the north, m/s.
 * - An `Hour` does not depend on a model or an API. A new source needs only a new adapter.
 */
import type { Mixed } from './climb.ts';
import type { Slope } from './slope.ts';

/** Shown in place of a value that the source does not have, and in place of several. */
export const UNKNOWN = '?';
/** In place of the gusts beside a known wind. */
export const NO_GUSTS = '(?)';
export const NO_DATA = 'No data';

/** The air at one height. Levels are in ascending order. */
export interface Level {
  readonly z: number;
  readonly temp: number | null;
  readonly dew: number | null;
  readonly u: number | null;
  readonly v: number | null;
  /** Vertical wind of the model (wave, subsidence, storms), m/s, positive upwards. */
  readonly up: number | null;
}

/** What makes a forecast less certain: it is for several days ahead, or a part of it is that of a place nearby. */
export type Rough = 'outlook' | 'nearby';
/** 0 none, 1 dry lightning, 2 a storm, 3 a storm with lightning in the model. */
export type Storm = 0 | 1 | 2 | 3;
/** Warnings of the forecast that a single column of air does not show. */
export interface Risks {
  /** Storms nearby: 1 within `stormAround`, 2 within `stormNear` (rules.ts). Null if not all of that area was checked. */
  readonly storm: 0 | 1 | 2 | null;
  /** Cumulus have the energy and the space to grow into storms. */
  readonly grows: boolean;
  /** Rain nearby: 1 light, 2 heavier or from unstable air. */
  readonly showers: 0 | 1 | 2;
  /** Gusts in the grid cell of the place: 1 strong, 2 too strong for every pilot. */
  readonly gust: 0 | 1 | 2;
  /** Wind between launch and the top of the lift: 1 strong, 2 too strong for every pilot. Null if a part of it was not checked. */
  readonly wind: 0 | 1 | 2 | null;
  /** A closed layer of low cloud. */
  readonly lowCloud: boolean;
}

export interface Hour {
  /** Epoch ms, and the local hour of the day. */
  readonly at: number;
  readonly hour: number;
  /** Time of the values, epoch ms: the nearest one of the forecast, so several hours have the same one if it has only every third hour. */
  readonly validAt: number;
  readonly rough: Rough | null;
  /** Ground of the model. The real height of the place is in `Place`. */
  readonly ground: number;
  readonly pressure: number | null;
  /** Temperature and dew point 2 m above the ground. */
  readonly temp: number | null;
  readonly dew: number | null;
  /** Wind and gusts 10 m above the ground. */
  readonly u: number | null;
  readonly v: number | null;
  readonly gust: number | null;
  /** Rain or melted snow, mm/h. */
  readonly rain: number | null;
  readonly storm: Storm | null;
  readonly risks: Risks | null;
  /** Energy for storms, J/kg, on the scale of the most unstable air. */
  readonly cape: number | null;
  /** Star rating of the forecast, 0 to 5. */
  readonly stars: number | null;
  /** Visibility, m. Only some models have it. */
  readonly sight: number | null;
  /** Cloud cover, 0 to 1: total, and by height band. */
  readonly cover: {
    readonly all: number | null;
    readonly low: number | null;
    readonly mid: number | null;
    readonly high: number | null;
  };
  /** Tops of the low and middle bands, m above the sea. */
  readonly bands: { readonly low: number; readonly mid: number };
  /**
   * Thermals: usable top, climb rate, cloud base, cloud top, and the type of cloud. The top is at most the base of cumulus. On wide maps it can
   * be higher where only a flag tells that they spread.
   */
  readonly lift: {
    readonly top: number | null;
    readonly climb: number | null;
    readonly base: number | null;
    readonly cloudTop: number | null;
    readonly clouds: 'none' | 'cumulus' | 'spread' | null;
    /** The air that carries the thermals. Without it their profile follows from the top and the climb rate. */
    readonly mixed?: Mixed;
    /** Top of the thermals, also where they are too weak to climb. Without it, the top of the mixed air. */
    readonly thermals?: number;
    /** The wind tears the thermals. Without it the shear between the levels decides. */
    readonly torn?: boolean;
    /** The app shows this top and climb elsewhere too: drawn as they are, whatever the clouds, a storm or the strength of the climb. */
    readonly isGiven?: true;
  };
  readonly levels: readonly Level[];
}

/** Airspace over a place, m above the sea, in the five kinds of the OpenAIP data. */
export interface Zone {
  readonly name: string;
  /** Its class and lower limit, for the line of its floor. */
  readonly label?: string;
  /** −∞ for a zone that starts at the ground. */
  readonly from: number;
  readonly to: number;
  /** ctl: controlled. radio: radio or transponder required. nogo: closed. danger: can be active. notice: information only. */
  readonly kind: 'ctl' | 'radio' | 'nogo' | 'danger' | 'notice';
}

/** The terrain of a picture: a profile from the valley over the launch to the ridge behind it. */
export interface Place extends Slope {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  /** 'slope' has a launch above a valley, 'field' is flat ground. */
  readonly kind: 'slope' | 'field';
  readonly launch: number;
  /** The directions are estimated from the terrain. */
  readonly guessed?: boolean;
  /** [metres from the launch, height]: in front of it (negative, up to 0) and behind it (from 0). */
  readonly front: readonly (readonly [number, number])[];
  readonly back: readonly (readonly [number, number])[];
  readonly airspace?: readonly Zone[];
}
/** The top of usable lift: null without lift, undefined if it is not known. */
export const topOf = ({ top, climb }: Pick<Hour['lift'], 'top' | 'climb'>): number | null | undefined =>
  top ?? (climb === 0 ? null : undefined);
/** The lowest ground in front of the launch, m above the sea. */
export const valleyOf = ({ front }: Pick<Place, 'front'>): number => Math.min(...front.map(([, z]) => z));

// An arrival changes the clock, but not the measured column, clouds or hazards.
const originals = new WeakMap<Partial<Hour>, Hour>();
export const weatherOf = <T extends Partial<Hour>>(hour: T): T | Hour => originals.get(hour) ?? hour;
export function atTime(base: Hour, at: number, hour: number): Hour {
  if (base.at === at && base.hour === hour) return base;
  const sample = { ...base, at, hour };
  originals.set(sample, weatherOf(base));
  return sample;
}
