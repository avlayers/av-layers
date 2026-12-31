/**
 * Thresholds that decide what counts as lift, an inversion, cloud, fog, wave or a storm. Thresholds of a single reader are in its file.
 * `av`: the same as in v1 (packages/windgram, packages/soaring). `new`: chosen here, not yet checked against flights.
 */
import {
  LAUNCH_FILE_WIND_AGL_M,
  PRECIP_DRY_LIGHTNING,
  PRECIP_LIGHTNING,
  PRECIP_STORM,
  WEATHER_DISPLAY
} from '@av/contracts/weather';
import {
  PARAMETERISED_CAPE_JKG,
  RAIN_HAZARD_MM_H,
  RESOLVING_CAPE_JKG,
  SHEARED_LIFT,
  STORM_DILATION_RADIUS_M,
  STORM_RING_RADIUS_M
} from '@av/soaring/parameters';
import { KPH_PER_MPS, SINK_RATE_MPS } from '@av/soaring/velocity';
import { MARGINAL_CLIMB_MPS } from '@av/contracts/units';

export const RULES = {
  /** Least net climb rate in which a glider climbs, m/s. The first colour of lift in @av/tokens is the same. (av: without the sink rate) */
  climbMin: MARGINAL_CLIMB_MPS,
  /** Sink rate of a glider, which the climb rate of the forecast already leaves out, m/s. (av) */
  sink: SINK_RATE_MPS,
  /** Least increase in temperature of an inversion, and the increase that is drawn with the greatest strength, °C. (av: any increase; values are new) */
  inversionGain: 0.5,
  inversionStrong: 4,
  /** A layer starts at the Windgram cloud threshold. Sky draws full saturation at 95%. */
  cloudRh: WEATHER_DISPLAY.scatteredRhPercent / 100,
  cloudFull: 0.95,
  /** Humidity of saturated air at the ground. (new) */
  groundFull: 0.95,
  /** Least cover of a cloud layer. (av) */
  coverMin: 0.05,
  /** Within this distance below its base a pilot is in the cloud, m. (new) */
  baseMargin: 25,
  /** Cover of more than a few clouds, two eighths. */
  coverFew: 0.25,
  /** Thermals that end this close below the condensation level still have cumulus, m. (av) */
  cumulusReach: 25,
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
  stormCape: PARAMETERISED_CAPE_JKG,
  stormCapeFine: RESOLVING_CAPE_JKG,
  /** Vertical wind of the model above the thermals, m/s, with less rain than this, mm/h. (av; rain is new) */
  waveUp: WEATHER_DISPLAY.waveAscentMps,
  sinkDown: WEATHER_DISPLAY.subsidenceMps,
  waveRain: 0.5,
  /** Least wind for a wave, m/s, and greatest lapse rate, °C per km. (av) */
  waveWind: 6.2,
  waveLapse: -8,
  /** Change of wind with height that tears thermals, m/s per km, and the ratio of buoyancy to shear from the forecast that does. (av) */
  shear: WEATHER_DISPLAY.shearMpsPerKm,
  shearRatio: SHEARED_LIFT.maximumBuoyancyShearRatio,
  /** Heights of a tow above the ground, m, and the change of wind between them that is a warning, m/s. (new) */
  towLow: 50,
  towHigh: 300,
  towJump: 4,
  /** Icing: liquid humidity and temperature range. (av) */
  iceRh: WEATHER_DISPLAY.saturatedRhPercent / 100,
  iceCold: WEATHER_DISPLAY.icingMinC,
  /** Cloud tops colder than this consist of ice and spread. (av) */
  glaciated: WEATHER_DISPLAY.glaciatedTopC,
  /** Cloud suck: depth of the cloud, m, and climb rate below it, m/s. (av) */
  suckDepth: WEATHER_DISPLAY.towerDepthM,
  suckClimb: WEATHER_DISPLAY.towerClimbMps,
  /** Rain counts and is drawn above the first rate, and is heavy from the second, mm/h. (av) */
  rainMin: WEATHER_DISPLAY.rainMinMmH,
  rainHard: WEATHER_DISPLAY.heavyMmH,
  /** Wet-bulb temperature below which it snows, and up to which it is sleet, °C. (av) */
  snow: WEATHER_DISPLAY.snowWetBulbC,
  sleet: WEATHER_DISPLAY.sleetWetBulbC,
  /** Rate of the star rating's rain hazard, mm/h. The pilot call compares after display rounding. */
  rainHazard: RAIN_HAZARD_MM_H,
  /** Storm levels: dry lightning, storm with rain, and severe, which has no usable lift. (av) */
  stormDry: PRECIP_DRY_LIGHTNING,
  storm: PRECIP_STORM,
  stormOver: PRECIP_LIGHTNING,
  /** Distances of the warnings `Risks.storm` 2 and 1, m. (av) */
  stormNear: STORM_DILATION_RADIUS_M,
  stormAround: STORM_RING_RADIUS_M,
  /** Heights above launch of the wind at launch and of the wind over the ridge, and height above the ground of the wind at the end of a flight, m. (new) */
  overLaunch: 30,
  aloft: LAUNCH_FILE_WIND_AGL_M,
  overGround: 40,
  /** New air: change of direction, degrees, with at least this wind, m/s, or this change of the wind, m/s. (new) */
  turn: 50,
  turnWind: 2.5,
  turnJump: 5.5,
  /** Visibility that counts as haze, and as fog, m. (av) */
  haze: 10000,
  fogSight: 1000,
  /** Relative humidity from which clear air is drawn as humid. (new) */
  humid: 0.8,
  /** Least density of haze that is drawn, 0 to 1. (new) */
  hazeMin: 0.25
} as const;

/** Weaker wind has no direction, m/s (2 km/h), and at launch below 5 km/h: it changes there, and the verdict ignores it. */
const CALM = 0.55;
export const LIGHT = 5 / KPH_PER_MPS;
export const isCalm = (speed: number): boolean => speed < CALM;
export const isLight = (speed: number): boolean => speed < LIGHT;
/** Whether cloud with this cover closes the sky: more than half of it. */
export const isCeiling = (cover: number): boolean => cover > RULES.coverBroken;
/** Whether lift is strong enough to climb. */
export const rises = (climb: number | null | undefined): climb is number => (climb ?? 0) >= RULES.climbMin;
export const isWet = (rain: number | null | undefined): rain is number => (rain ?? 0) > RULES.rainMin;
export const isStormy = (storm: number | null | undefined): boolean => (storm ?? 0) >= RULES.storm;
