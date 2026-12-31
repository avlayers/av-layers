/**
 * Names and explanations for everything the pictures show. The guide, the readout of a touched picture and screen readers use them.
 * `see`: how it is drawn. `means`: its effect on a flight. `how`: how it is calculated, with quantities in SI units, such as `{height 300}`,
 * for `fillQuantities` in @av/pilot.
 */
import { NO_DATA, RULES as R, type Found, type Kind } from '@av/air';

export type Topic = Kind | 'spread' | 'tower' | 'dry' | 'cold' | 'freeze' | 'limit' | 'missing' | 'outlook';
interface Explanation {
  readonly see: string;
  readonly means: string;
  readonly how: string;
}

/** The cumulus base of GFS against reports of US airports, m (docs/science.md#cloud-base), and its storms against lightning (docs/science.md#storm-bolts). */
export const CHECKED = {
  airports: 220,
  base: { tooHigh: 240, half: 380, far: 500 },
  storms: 'Lightning near 1 in 5 forecast thunderstorms. 2 in 3 thunderstorms not forecast'
} as const;

/** The error of the forecast cloud base. */
export const BASE_ERROR = `Typical error {height ${CHECKED.base.half}}, on average {height ${CHECKED.base.tooHigh}} too high`;

export const NAMES: Readonly<Record<Topic, string>> = {
  lift: 'Thermals',
  shear: 'Sheared thermals',
  inversion: 'Inversion',
  cold: 'Cold-air pool',
  deck: 'Cloud layer',
  cumulus: 'Cumulus',
  spread: 'Spreading cumulus',
  tower: 'Cumulonimbus',
  storm: 'Thunderstorm',
  dry: 'Dry thunderstorm',
  rain: 'Rain',
  snow: 'Snow',
  sleet: 'Sleet',
  'freezing-rain': 'Freezing rain',
  fog: 'Fog',
  'high-cloud': 'High cloud',
  haze: 'Haze',
  freeze: 'Freezing level',
  icing: 'Icing',
  wave: 'Mountain wave',
  sink: 'Subsidence',
  front: 'Front',
  breeze: 'Sea or valley breeze',
  outflow: 'Gust front',
  limit: 'Strong wind',
  missing: NO_DATA,
  outlook: 'Day 4 and later'
};
/** What sheared thermals mean, also in the key of the charts. */
export const SHEARED = 'Tilted, broken thermals. Cores difficult to centre';
/** The explanations are apart from the names, so that a chart loads the names alone. */
export const WORDS: Readonly<Record<Topic, Explanation>> = {
  lift: {
    see: 'Colour: climb rate at each height. Line: top of lift',
    means: 'Blue: weak. Green: light. Yellow: moderate. Orange: good. Red: strong. Purple: very strong, turbulent',
    how: `Surface heating and boundary layer depth, {climb ${R.sink}} sink rate subtracted`
  },
  shear: {
    see: 'Broken chevrons',
    means: SHEARED,
    how: `Buoyancy/shear ratio up to ${R.shearRatio}, without rain`
  },
  inversion: {
    see: 'Brown line, warm tint above. Thickness: strength',
    means: 'Caps thermals, haze and smoke until the trigger temperature',
    how: `Temperature increase from {warmth ${R.inversionGain}}, maximum thickness from {warmth ${R.inversionStrong}}`
  },
  cold: {
    see: 'Blue above the valley floor',
    means: 'Calm, stable air. No thermals until it mixes out',
    how: 'Surface inversion after radiative cooling'
  },
  deck: {
    see: 'Grey band at true depth, with gaps where broken',
    means: 'Overcast: ceiling, no insolation. Broken: some thermals',
    how: 'Relative humidity near saturation, and low, medium and high cloud cover'
  },
  cumulus: {
    see: 'White, flat base',
    means: 'Ceiling at the base. Cloud suck below deep cumulus',
    how: `GFS at ${CHECKED.airports} US airports: ${BASE_ERROR.toLowerCase()}`
  },
  spread: {
    see: 'Grey cumulus merging into a layer',
    means: 'Shaded ground, thermals weakening',
    how: 'Deep moist layer below an inversion'
  },
  tower: {
    see: 'Tall and dark, anvil on top',
    means: 'Landing before it develops. Gust front far ahead of the rain',
    how: 'Convection over several kilometres of depth, with lightning'
  },
  storm: {
    see: 'Yellow bolt',
    means: 'No-go. Gust front many kilometres ahead',
    how: `Precipitation with CAPE from ${R.stormCape} J/kg, ${R.stormCapeFine} on fine grids. ${CHECKED.storms}`
  },
  dry: {
    see: 'Hollow bolt',
    means: 'Evaporating rain, severe downbursts',
    how: 'RRFS only (USA). Without the symbol: not excluded'
  },
  rain: {
    see: 'Blue streaks below cloud',
    means: 'No thermals. Wet canopy: deep stall risk',
    how: `From ${R.rainMin} mm/h, heavy above ${R.rainHard} mm/h`
  },
  snow: {
    see: 'Flakes, streaks below the melting level',
    means: 'Low visibility, wet canopy',
    how: 'Wet-bulb temperature along the fall'
  },
  sleet: {
    see: 'Flakes and streaks mixed',
    means: 'Rain and snow mixed, snow slightly higher',
    how: `Wet-bulb temperature near {temperature ${Math.round((R.snow + R.sleet) / 2)}} at the surface`
  },
  'freezing-rain': {
    see: 'Red streaks',
    means: 'Ice on contact: canopy, lines, roads',
    how: 'Warm layer above a surface below {temperature 0}'
  },
  fog: {
    see: 'White from the surface',
    means: 'Landing obscured, launch possibly clear',
    how: `Saturated layer from {height ${R.fogMin}} depth under low cloud over ${R.coverBroken * 100}%, up to {height ${R.fogDeep}}, or visibility below {distance ${R.fogSight}}. Shallow valley fog is often missed`
  },
  'high-cloud': {
    see: 'Thin streaks at the upper edge',
    means: 'Reduced insolation, weaker thermals. Often ahead of a front',
    how: 'High cloud cover of the model'
  },
  haze: {
    see: 'Milky tint at low level',
    means: 'Reduced visibility, often below an inversion',
    how: `Visibility below {distance ${R.haze * (1 - R.hazeMin)}}. GFS and RRFS only`
  },
  freeze: {
    see: 'Dotted blue line with snowflake',
    means: 'Icing in cloud above it',
    how: 'Highest {temperature 0} crossing'
  },
  icing: {
    see: 'Small blue flakes in cloud',
    means: 'Supercooled droplets, ice on contact',
    how: `Liquid cloud from {temperature 0} to {temperature ${R.iceCold}}`
  },
  wave: {
    see: 'Purple lines, possibly lenticular cloud',
    means: 'Laminar lift aloft, severe rotor below. Wave experience required',
    how: `Stable air above the boundary layer rising from {climb ${R.waveUp}}, wind from {wind ${R.waveWind}}. Rotors not resolved`
  },
  sink: {
    see: 'Downward arrows',
    means: 'High pressure: clear sky, low inversion, weak thermals',
    how: `Air above the boundary layer sinking from {climb ${R.sinkDown}}`
  },
  front: {
    see: 'Sloping blue line with triangles',
    means: 'Colder air mass. Wind shift and gusts within minutes',
    how: `Wind shift from ${R.turn}° or {wind ${R.turnJump}}, with lasting cooling`
  },
  breeze: {
    see: 'Teal line from the side',
    means: 'Cool, moist air at low level. Thermals suppressed',
    how: 'Low-level wind shift and cooling, no change aloft'
  },
  outflow: {
    see: 'Dark line from the side',
    means: 'Thunderstorm outflow. Often the strongest wind of the day, also under clear sky',
    how: 'Breeze criteria with a thunderstorm within hours'
  },
  limit: {
    see: 'Amber or red barbs',
    means: 'Strong for a paraglider',
    how: 'The same thresholds at every height'
  },
  missing: {
    see: 'Grey hatching',
    means: 'Parameter not available. Cloud or wind not excluded',
    how: 'Cloud heights, visibility or gusts missing in some models'
  },
  outlook: {
    see: 'Pale from day 4',
    means: 'For selecting a day. Timing uncertain',
    how: 'Global model, 3-hour steps. Short showers smoothed, thermals slightly weak and 1.5 h late'
  }
};
/** The topic of a feature in a picture. */
export function topicOf({ kind, layer }: Found): Topic {
  switch (kind) {
    case 'cumulus':
      return layer.kind;
    case 'inversion':
      return layer.onGround ? 'cold' : kind;
    case 'lift':
      return layer.torn ? 'shear' : kind;
    case 'storm':
      return layer.value === R.stormDry ? 'dry' : kind;
    default:
      return kind;
  }
}
