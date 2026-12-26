/**
 * Names and explanations for everything the pictures show. The guide, the readout of a touched picture and screen readers use them.
 * `see`: how it is drawn. `means`: its effect on a flight. `how`: how it is calculated, with quantities in SI units, such as `{height 300}`,
 * for `fillQuantities` in @av/pilot.
 */
import type { Kind } from './day/index.ts';
import { NO_DATA } from './hour.ts';
import type { Found } from './probe.ts';
import { TORN } from './read/index.ts';
import { RULES as R } from './rules.ts';

export type Topic = Kind | 'spread' | 'tower' | 'dry' | 'cold' | 'freeze' | 'limit' | 'valley' | 'missing' | 'outlook';
interface Explanation {
  readonly name: string;
  readonly see: string;
  readonly means: string;
  readonly how: string;
}

/** The cumulus base of GFS against reports of US airports, m (docs/data.md), and its storms against lightning (docs/science.md). */
export const CHECKED = {
  airports: 220,
  base: { tooHigh: 240, half: 380, far: 500 },
  storms: 'Lightning near 1 in 5 forecast thunderstorms. 2 in 3 thunderstorms not forecast'
} as const;

export const WORDS: Readonly<Record<Topic, Explanation>> = {
  lift: {
    name: 'Thermals',
    see: 'Height: top of lift. Colour and chevrons: climb rate',
    means: 'Yellow: weak. Orange: good. Dark red: strong, turbulent',
    how: `Surface heating and boundary layer depth, {climb ${R.sink}} sink rate subtracted`
  },
  shear: {
    name: 'Sheared thermals',
    see: 'Broken chevrons',
    means: 'Tilted, broken thermals. Cores difficult to centre',
    how: `Shear per {height 1000}: {wind ${R.shear * TORN.times}}, or {wind ${R.shear}} through half of the lift`
  },
  inversion: {
    name: 'Inversion',
    see: 'Brown line, warm tint above. Thickness: strength',
    means: 'Caps thermals, haze and smoke until the trigger temperature',
    how: `Temperature increase from {warmth ${R.inversionGain}}, maximum thickness from {warmth ${R.inversionStrong}}`
  },
  cold: {
    name: 'Cold-air pool',
    see: 'Blue above the valley floor',
    means: 'Calm, stable air. No thermals until it mixes out',
    how: 'Surface inversion after radiative cooling'
  },
  deck: {
    name: 'Cloud layer',
    see: 'Grey band at true depth, with gaps where broken',
    means: 'Overcast: ceiling, no insolation. Broken: some thermals',
    how: 'Relative humidity near saturation, and low, medium and high cloud cover'
  },
  cumulus: {
    name: 'Cumulus',
    see: 'White, flat base',
    means: 'Ceiling at the base. Cloud suck below deep cumulus',
    how: `GFS at ${CHECKED.airports} US airports: mean error +{height ${CHECKED.base.tooHigh}}, 50% within {height ${CHECKED.base.half}}`
  },
  spread: {
    name: 'Spreading cumulus',
    see: 'Cumulus merging into stratocumulus',
    means: 'Shaded ground, thermals weakening',
    how: 'Deep moist layer below an inversion'
  },
  tower: {
    name: 'Cumulonimbus',
    see: 'Tall and dark, anvil on top',
    means: 'Landing before it develops. Gust front far ahead of the rain',
    how: 'Convection over several kilometres of depth, with lightning'
  },
  storm: {
    name: 'Thunderstorm',
    see: 'Yellow bolt',
    means: 'No-go. Gust front many kilometres ahead',
    how: `Precipitation with CAPE from ${R.stormCape} J/kg, ${R.stormCapeFine} on fine grids. ${CHECKED.storms}`
  },
  dry: {
    name: 'Dry thunderstorm',
    see: 'Hollow bolt',
    means: 'Evaporating rain, severe downbursts',
    how: 'RRFS only (USA). Without the symbol: not excluded'
  },
  rain: {
    name: 'Rain',
    see: 'Blue streaks below cloud',
    means: 'No thermals. Wet canopy: deep stall risk',
    how: `From ${R.rainMin} mm/h, heavy above ${R.rainHard} mm/h`
  },
  snow: {
    name: 'Snow',
    see: 'Flakes, streaks below the melting level',
    means: 'Low visibility, wet canopy',
    how: 'Wet-bulb temperature along the fall'
  },
  sleet: {
    name: 'Sleet',
    see: 'Flakes and streaks mixed',
    means: 'Rain and snow mixed, snow slightly higher',
    how: `Wet-bulb temperature near {temperature ${Math.round((R.snow + R.sleet) / 2)}} at the surface`
  },
  'freezing-rain': {
    name: 'Freezing rain',
    see: 'Red streaks',
    means: 'Ice on contact: canopy, lines, roads',
    how: 'Warm layer above a surface below {temperature 0}'
  },
  fog: {
    name: 'Fog',
    see: 'White from the surface',
    means: 'Landing obscured, launch possibly clear',
    how: `Saturated layer from {height ${R.fogMin}} depth, or visibility below {distance ${R.fogSight}}`
  },
  'high-cloud': {
    name: 'High cloud',
    see: 'Thin streaks at the upper edge',
    means: 'Reduced insolation, weaker thermals. Often ahead of a front',
    how: 'High cloud cover of the model'
  },
  haze: {
    name: 'Haze',
    see: 'Milky tint at low level',
    means: 'Reduced visibility, often below an inversion',
    how: `Visibility below {distance ${R.haze * (1 - R.hazeMin)}}. GFS and RRFS only`
  },
  freeze: {
    name: 'Freezing level',
    see: 'Dotted blue line with snowflake',
    means: 'Icing in cloud above it',
    how: 'Highest {temperature 0} crossing'
  },
  icing: {
    name: 'Icing',
    see: 'Small blue flakes in cloud',
    means: 'Supercooled droplets, ice on contact',
    how: `Liquid cloud from {temperature 0} to {temperature ${R.iceCold}}`
  },
  wave: {
    name: 'Mountain wave',
    see: 'Purple lines, possibly lenticular cloud',
    means: 'Laminar lift aloft, severe rotor below. Wave experience required',
    how: `Stable air above the boundary layer rising from {climb ${R.waveUp}}, wind from {wind ${R.waveWind}}. Rotors not resolved`
  },
  sink: {
    name: 'Subsidence',
    see: 'Downward arrows',
    means: 'High pressure: clear sky, low inversion, weak thermals',
    how: `Air above the boundary layer sinking from {climb ${R.sinkDown}}`
  },
  front: {
    name: 'Front',
    see: 'Sloping blue line with triangles',
    means: 'Colder air mass. Wind shift and gusts within minutes',
    how: `Wind shift from ${R.turn}° or {wind ${R.turnJump}}, with lasting cooling`
  },
  breeze: {
    name: 'Sea or valley breeze',
    see: 'Teal line from the side',
    means: 'Cool, moist air at low level. Thermals suppressed',
    how: 'Low-level wind shift and cooling, no change aloft'
  },
  outflow: {
    name: 'Gust front',
    see: 'Dark line from the side',
    means: 'Thunderstorm outflow. Often the strongest wind of the day, also under clear sky',
    how: 'Breeze criteria with a thunderstorm within hours'
  },
  limit: {
    name: 'Wind over limit',
    see: 'Hatching. Amber edge: marginal. Red edge: no-go',
    means: 'Wind over your limit at that hour and height',
    how: 'Launch limit at every height'
  },
  valley: {
    name: 'Valley wind',
    see: 'Hatching at the valley floor, with flag',
    means: 'Over the landing limit, also with a calm launch',
    how: 'Underestimated by 7 km grids'
  },
  missing: {
    name: NO_DATA,
    see: 'Grey hatching',
    means: 'Parameter not available. Cloud or wind not excluded',
    how: 'Cloud heights, visibility or gusts missing in some models'
  },
  outlook: {
    name: 'Outlook',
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
