/**
 * Thresholds that decide what counts as lift, an inversion, cloud, fog, wave or a storm. Thresholds of a single reader are in its file.
 * `av`: the same as in v1 (packages/windgram, packages/soaring). `new`: chosen here, not yet checked against flights.
 */
import { SINK_RATE_MPS } from '@av/soaring/velocity';
import { scales } from '@av/tokens';
import { smoothstep } from './math.ts';

export const RULES = {
  /** Least net climb rate in which a glider climbs, m/s: the first colour. (av: without the sink rate) */
  climbMin: scales.climb.steps[0]!,
  /** The same for thermals below a cumulus. (new) */
  climbCloud: 0.2,
  /** Sink rate of a glider, which the climb rate of the forecast already leaves out, m/s. (av) */
  sink: SINK_RATE_MPS,
  /** Least increase in temperature of an inversion, and the increase that is drawn with the greatest strength, °C. (av: any increase; values are new) */
  inversionGain: 0.5,
  inversionStrong: 4,
  /** Humidity from which a layer counts as cloud, and as saturated. (av) */
  cloudRh: 0.83,
  cloudFull: 0.95,
  /** Humidity at the edge of a saturated layer, and of saturated air at the ground. (new) */
  cloudEdge: 0.92,
  groundFull: 0.95,
  /** Least cover of a cloud layer. (av) */
  coverMin: 0.05,
  /** Within this distance below its base a pilot is in the cloud, m. (new) */
  baseMargin: 25,
  /** Cover of more than a few clouds, two eighths. */
  coverFew: 0.25,
  coverBroken: 0.5,
  coverFull: 0.85,
  /** Cover from which the cloud of a layer is grey. (new) */
  coverGrey: 0.8,
  /** Least depth of fog, m. Cloud with a base below `fogBase` above the ground is fog. (new) */
  fogMin: 90,
  fogBase: 60,
  /** Air that is saturated from the ground to above this height is a rain cloud, m. Its base is then at `lowBase` above the ground. (new) */
  fogDeep: 1200,
  lowBase: 150,
  /** Depth of a towering cloud, and of a storm cloud, m. (new) */
  towerDepth: 3000,
  stormDepth: 4500,
  /** Energy with which rain is a storm, J/kg: with most models, and with grids of 4.5 km or finer. (av) */
  stormCape: 400,
  stormCapeFine: 600,
  /** Vertical wind of the model above the thermals, m/s, with less rain than this, mm/h. (av; rain is new) */
  waveUp: 0.6,
  sinkDown: 0.35,
  waveRain: 0.5,
  /** Least wind for a wave, m/s (12 kt), and greatest lapse rate, °C per km. (av) */
  waveWind: 6.2,
  waveLapse: -8,
  /** Change of wind with height that tears thermals, m/s per km, and the ratio of buoyancy to shear from the forecast that does. (av) */
  shear: 6,
  shearRatio: 0.35,
  /** Heights of a tow above the ground, m, and the change of wind between them that is a warning, m/s. (new) */
  towLow: 50,
  towHigh: 300,
  towJump: 4,
  /** Icing: liquid humidity and temperature range. (av) */
  iceRh: 0.94,
  iceCold: -20,
  /** Cloud tops colder than this consist of ice and spread. (av) */
  glaciated: -20,
  /** Cloud suck: depth of the cloud, m, and climb rate below it, m/s. (av) */
  suckDepth: 1000,
  suckClimb: 1.8,
  /** Rain counts and is drawn above the first rate, and is heavy from the second, mm/h. (av) */
  rainMin: 0.1,
  rainHard: 2.5,
  /** Wet-bulb temperature below which it snows, and up to which it is sleet, °C. (av) */
  snow: 0.75,
  sleet: 1.65,
  /** Storm levels: dry lightning, storm with rain, and severe, which has no usable lift. (av) */
  stormDry: 1,
  storm: 2,
  stormOver: 3,
  /** Distances of the warnings `Risks.storm` 2 and 1, m. (av) */
  stormNear: 15_000,
  stormAround: 30_000,
  /** Heights above launch of the wind at launch and of the wind over the ridge, and height above the ground of the wind at the end of a flight, m. (new) */
  overLaunch: 30,
  aloft: 750,
  overGround: 40,
  /** New air: change of direction, degrees, with at least this wind, m/s, or this change of the wind, m/s. (new) */
  turn: 50,
  turnWind: 2.5,
  turnJump: 5.5,
  /** Visibility that counts as haze, and as fog, m. (av) */
  haze: 10000,
  fogSight: 1000,
  /** Least density of haze that is drawn, 0 to 1. (new) */
  hazeMin: 0.25
} as const;

/** Weaker wind has no direction, m/s (2 km/h). */
const CALM = 0.55;
export const isCalm = (speed: number): boolean => speed < CALM;
/** Whether cloud with this cover closes the sky: more than half of it. */
export const isCeiling = (cover: number): boolean => cover > RULES.coverBroken;
/** Whether lift is strong enough to climb. */
export const rises = (climb: number | null | undefined): climb is number => (climb ?? 0) >= RULES.climbMin;
/** The share of its height at which the top of the lift is drawn. It is lower only where nothing rises, so its line has no steps. */
export const drawnShare = (climb: number): number => smoothstep(0.1, RULES.climbMin, climb);
export const isWet = (rain: number | null | undefined): rain is number => (rain ?? 0) > RULES.rainMin;
export const isStormy = (storm: number | null | undefined): boolean => (storm ?? 0) >= RULES.storm;
