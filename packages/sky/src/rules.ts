/**
 * From where on the air counts as lift, a lid, cloud, fog, wave or a storm. How near two bands must be to count as one, and the like,
 * stands beside the reader that needs it.
 * `av` = same threshold as the current site (packages/windgram, packages/soaring); `new` = chosen here and needs a check against flights.
 */
import type { Storm } from './hour.ts';

export const RULES = {
  /** Net climb below this is not worth drawing, m/s. (av: sink rate already taken off) */
  climbMin: 0.35,
  /** The same for the thermals under a cumulus. (new) */
  climbCloud: 0.2,
  /** Temperature gain through a layer that makes it a lid, °C, and the gain of one as strong as it is drawn. (av: any rise; gain is new) */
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
  coverBroken: 0.5,
  coverFull: 0.85,
  /** Cloud touching the ground within this height is fog, m. (new) */
  fogBase: 60,
  /** Air saturated from the ground up to more than this is cloud with rain in it, not fog, m. Its base is then taken this far up. (new) */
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
  /** Rain that counts, and light and heavy rain, mm/h. (av) */
  rainMin: 0.1,
  rainHard: 2.5,
  /** Wet-bulb temperature below which it snows, and up to which it is sleet, °C. (av) */
  snow: 0.75,
  sleet: 1.65,
  /** The storm level that ends a day for everybody, and the one that leaves no lift. (av) */
  storm: 2,
  stormOver: 3,
  /** The wind on launch and the wind over the ridge are read this far above launch, m. (new) */
  overLaunch: 30,
  aloft: 750,
  /** Wind over the pilot's limit: from when it is amber, and from when it is red, times the limit. (av) */
  over: 1.02,
  farOver: 1.35,
  /** New air arriving: turn of the wind, degrees, and the wind it needs, m/s, or a change of the wind as large as this, m/s. (new) */
  turn: 50,
  turnWind: 2.5,
  turnJump: 5.5,
  /** Sight that counts as haze, and as fog, m. (av: 10 km; fog 1 km) */
  haze: 10000,
  fogSight: 1000
} as const;

/** Lift strong enough to climb in. */
export const rises = (climb: number | null | undefined): climb is number => (climb ?? 0) >= RULES.climbMin;
/** A storm nobody flies near. */
export const isStormy = (storm: Storm | null | undefined): boolean => (storm ?? 0) >= RULES.storm;
