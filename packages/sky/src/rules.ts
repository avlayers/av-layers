/**
 * Thresholds that decide what counts as lift, an inversion, cloud, fog, wave or a storm. Thresholds of a single reader are in its file.
 * `av`: the same as in v1 (packages/windgram, packages/soaring). `new`: chosen here, not yet checked against flights.
 */
import type { Storm } from './hour.ts';

export const RULES = {
  /** Net climb below this is not worth drawing, m/s. (av: sink rate already taken off) */
  climbMin: 0.35,
  /** The same for the thermals under a cumulus. (new) */
  climbCloud: 0.2,
  /** Temperature rise through a layer that makes it an inversion, and the rise of the strongest one drawn, °C. (av: any rise; values are new) */
  lidGain: 0.5,
  lidStrong: 4,
  /** Cloud humidity where a layer starts to count as cloud, and where it is saturated. (av) */
  cloudRh: 0.83,
  cloudFull: 0.95,
  /** Edge of a saturated layer, and where air on the ground is saturated. (new) */
  cloudEdge: 0.92,
  groundFull: 0.95,
  /** Below this share of sky a layer is only damp air. (av) */
  coverMin: 0.05,
  /** Two eighths: more than a few clouds. */
  coverFew: 0.25,
  coverBroken: 0.5,
  coverFull: 0.85,
  /** Cloud with its base below this height above the ground is fog, m. (new) */
  fogBase: 60,
  /** Air saturated from the ground to above this height is a rain cloud, not fog, m. Its base is then `lowBase` above the ground. (new) */
  fogDeep: 1200,
  lowBase: 150,
  /** Cloud this deep is a tower, and with energy under it, J/kg, a storm cloud, m. (new) */
  towerDepth: 3000,
  stormDepth: 4500,
  stormCape: 400,
  /** Vertical wind the model resolves above the thermals, m/s, while it rains less than this, mm/h. (av; rain is new) */
  waveUp: 0.6,
  sinkDown: 0.35,
  waveRain: 0.5,
  /** Wave needs wind, m/s (12 kt), and air that is not already mixing, °C per km. (av) */
  waveWind: 6.2,
  waveLapse: -8,
  /** Change of wind with height that tears thermals, m/s per km. (av) */
  shear: 6,
  /** Wind that changes by this much, m/s, between 50 and 300 m over a tow field is a warning. (new) */
  towJump: 4,
  /** Icing: liquid humidity and temperature range. (av) */
  iceRh: 0.94,
  iceCold: -20,
  /** Cloud tops colder than this turn to ice and spread. (av) */
  glaciated: -20,
  /** Cloud suck: cloud deeper than this over climbs stronger than this. (av) */
  suckDepth: 1000,
  suckClimb: 1.8,
  /** Rain counts and is drawn above the first rate, and is heavy from the second, mm/h. (av) */
  rainMin: 0.1,
  rainHard: 2.5,
  /** Wet-bulb temperature below which it snows, and up to which it is sleet, °C. (av) */
  snow: 0.75,
  sleet: 1.65,
  /** Storm level that is a no for every pilot, and the one without usable lift. (av) */
  storm: 2,
  stormOver: 3,
  /** Heights above launch of the wind at launch and of the wind over the ridge, m. (new) */
  overLaunch: 30,
  aloft: 750,
  /** New air arriving: turn of the wind, degrees, and the wind it needs, m/s, or a change of the wind as large as this, m/s. (new) */
  turn: 50,
  turnWind: 2.5,
  turnJump: 5.5,
  /** Visibility that counts as haze, and as fog, m. (av) */
  haze: 10000,
  fogSight: 1000
} as const;

/** Lift strong enough to climb in. */
export const rises = (climb: number | null | undefined): climb is number => (climb ?? 0) >= RULES.climbMin;
export const isWet = (rain: number | null | undefined): rain is number => (rain ?? 0) > RULES.rainMin;
export const isStormy = (storm: Storm | null | undefined): boolean => (storm ?? 0) >= RULES.storm;
