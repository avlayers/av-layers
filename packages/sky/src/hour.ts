/**
 * The data contract. One `Hour` is all the air a picture may use, in SI units.
 *
 * Rules that keep pictures honest:
 *  - `null` means "not supplied". It is never turned into 0 and never guessed; the picture shows a gap instead.
 *  - Heights are metres above sea level. Wind `u` blows towards the east, `v` towards the north, in m/s.
 *  - Nothing in here knows about a model, an API or a screen. A new source only needs a new adapter.
 */

/** Air at one height. Levels are ordered from low to high. */
export interface Level {
  readonly z: number;
  readonly temp: number | null;
  readonly dew: number | null;
  readonly u: number | null;
  readonly v: number | null;
  /** Vertical wind the model resolves itself (wave, sinking air, storms), m/s, up is positive. */
  readonly up: number | null;
}

/** 0 none, 1 dry lightning, 2 a storm, 3 a storm with lightning in the model. */
export type Storm = 0 | 1 | 2 | 3;
/** What the forecast's own checks see that the column of air over one place does not show. */
export interface Risks {
  /** Storms around: 1 within 30 km, 2 within 15 km. */
  readonly storm: 0 | 1 | 2;
  /** Cumulus have the energy and the room to grow into storms. */
  readonly grows: boolean;
  /** Showers out of unstable air. */
  readonly showers: boolean;
  /** Wind between launch and the top of the climbs: 1 strong, 2 too strong for anybody. */
  readonly wind: 0 | 1 | 2;
  /** A closed layer of low cloud. */
  readonly lowCloud: boolean;
}

export interface Hour {
  /** Valid time, epoch milliseconds, and the same moment as a local hour of the day. */
  readonly at: number;
  readonly hour: number;
  /** Good for a rough idea only: days ahead, or pieced together where the forecast does not say it. */
  readonly rough: boolean;
  /** The model's own ground here. Real ground is a property of the place, not of the air. */
  readonly ground: number;
  readonly pressure: number | null;
  /** 2 m temperature and dew point. */
  readonly temp: number | null;
  readonly dew: number | null;
  /** 10 m wind and gust. */
  readonly u: number | null;
  readonly v: number | null;
  readonly gust: number | null;
  /** Rain or melted snow, mm/h. */
  readonly rain: number | null;
  readonly storm: Storm | null;
  readonly risks: Risks | null;
  readonly cape: number | null;
  /** Soaring rating of the forecast, 0 to 4 stars. */
  readonly stars: number | null;
  /** How far you can see, m. Only some models have it. */
  readonly sight: number | null;
  /** Sky covered, 0–1: all of it, and by height band. */
  readonly cover: {
    readonly all: number | null;
    readonly low: number | null;
    readonly mid: number | null;
    readonly high: number | null;
  };
  /** Tops of the low and middle bands, m above sea level. */
  readonly bands: { readonly low: number; readonly mid: number };
  /** Thermals: top a glider can use (with cumulus their base at most), strength (net climb), cloud base, cloud top, and what the clouds do. */
  readonly lift: {
    readonly top: number | null;
    readonly climb: number | null;
    readonly base: number | null;
    readonly cloudTop: number | null;
    readonly clouds: 'none' | 'cumulus' | 'spread' | null;
  };
  readonly levels: readonly Level[];
}

/** Airspace over a place, m above sea level. The five kinds are the ones the site already sorts OpenAIP's records into. */
export interface Zone {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  /** ctl: controlled. radio: radio or transponder needed. nogo: closed. danger: may be active. notice: worth knowing, no limit. */
  readonly kind: 'ctl' | 'radio' | 'nogo' | 'danger' | 'notice';
}

/** The ground a picture stands on. A cut from the landing, over launch, to the ridge behind. */
export interface Place {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  /** 'slope' has a launch above a landing. 'field' is flat ground, for tow pilots and landings. */
  readonly kind: 'slope' | 'field';
  readonly launch: number;
  readonly landing: number | null;
  /** Direction the slope faces, degrees true, or null on flat ground. */
  readonly faces: number | null;
  /** [metres from launch, height]: in front (negative, up to 0) and behind (0 and up). */
  readonly front: readonly (readonly [number, number])[];
  readonly back: readonly (readonly [number, number])[];
  readonly airspace?: readonly Zone[];
}
