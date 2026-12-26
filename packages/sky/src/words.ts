/**
 * Names and explanations for everything the pictures show. The guide, the readout of a touched picture and screen readers use them.
 * `see`: how it is drawn. `means`: its effect on a flight. `how`: how it is calculated, with quantities in SI units, such as `{height 300}`,
 * for `fillQuantities` in @av/pilot.
 */
import type { Kind } from './day/index.ts';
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
  storms: 'Lightning near 1 in 5 forecast storms. 2 in 3 real storms not forecast'
} as const;

export const WORDS: Readonly<Record<Topic, Explanation>> = {
  lift: {
    name: 'Thermals',
    see: 'Coloured hill: height of the lift, hour by hour. One arrow per m/s of climb',
    means: 'Yellow weak, orange good, dark red strong and rough',
    how: `From sun on the ground and depth of the mixed layer, minus {climb ${R.sink}} sink`
  },
  shear: {
    name: 'Sheared thermals',
    see: 'Broken arrows',
    means: 'Thermals lean over and break up. Cores hard to hold',
    how: `Wind change per {height 1000}: {wind ${R.shear * TORN.times}}, or {wind ${R.shear}} through half of the lift`
  },
  inversion: {
    name: 'Inversion',
    see: 'Brown line, warm tint above. Thicker line, stronger inversion',
    means: 'Lid of warm air. Stops thermals, smoke and haze until the ground is hot enough',
    how: `From {warmth ${R.inversionGain}} warmer at the top. Thickest line from {warmth ${R.inversionStrong}}`
  },
  cold: {
    name: 'Cold valley air',
    see: 'Blue near the ground',
    means: 'Calm and smooth. No lift until the sun warms the valley',
    how: 'Inversion from the ground up, after a clear night'
  },
  deck: {
    name: 'Cloud layer',
    see: 'Grey band as deep as the cloud, with gaps when broken',
    means: 'Solid: height capped, no sun. Broken: some thermals',
    how: 'Nearly saturated air, plus low, medium and high cloud of the model'
  },
  cumulus: {
    name: 'Cumulus',
    see: 'White clouds with flat bottoms',
    means: 'Climb ends at the base. Cloud suck under big ones, leave early',
    how: `GFS against ${CHECKED.airports} US airports: {height ${CHECKED.base.tooHigh}} too high on average, within {height ${CHECKED.base.half}} half the time`
  },
  spread: {
    name: 'Spreading cumulus',
    see: 'Cumulus merging into a grey layer',
    means: 'Shade on the ground, thermals dying',
    how: 'Cloud just under an inversion, damp layer deep enough to fill in'
  },
  tower: {
    name: 'Storm cloud',
    see: 'Tall and dark, anvil on top',
    means: 'Land before it arrives. Gusts come well ahead of the rain',
    how: 'Cumulus with energy for several kilometres of height and lightning'
  },
  storm: {
    name: 'Thunderstorm',
    see: 'Yellow bolt',
    means: "Don't fly. Gusts many kilometres ahead of the storm",
    how: `Rain with ${R.stormCape} J/kg of storm energy (CAPE) or more, ${R.stormCapeFine} in models with fine grids. ${CHECKED.storms}`
  },
  dry: {
    name: 'Dry thunderstorm',
    see: 'Hollow bolt',
    means: 'Rain evaporates, cold air hits the ground as hard gusts',
    how: 'Only in RRFS (USA). No bolt: still possible'
  },
  rain: {
    name: 'Rain',
    see: 'Blue streaks under the cloud',
    means: 'No thermals. Wet wing: stall risk',
    how: `From ${R.rainMin} mm/h. Thicker streaks above ${R.rainHard} mm/h`
  },
  snow: {
    name: 'Snow',
    see: 'Flakes, turning into streaks where they melt',
    means: 'Poor visibility, wet and heavy wing',
    how: 'By wet-bulb temperature on the way down'
  },
  sleet: {
    name: 'Sleet',
    see: 'Flakes and streaks together',
    means: 'Half snow, half rain. Only snow a little higher',
    how: `Wet-bulb temperature around {temperature ${Math.round((R.snow + R.sleet) / 2)}} at the ground`
  },
  'freezing-rain': {
    name: 'Freezing rain',
    see: 'Red streaks',
    means: 'Freezes on contact: wing, lines, roads',
    how: 'Warm layer over ground below {temperature 0}'
  },
  fog: {
    name: 'Fog',
    see: 'White from the ground up',
    means: 'Can cover the landing under a sunny launch',
    how: `Saturated air {height ${R.fogMin}} deep or more, or visibility under {distance ${R.fogSight}}`
  },
  'high-cloud': {
    name: 'High cloud',
    see: 'Thin streaks along the top',
    means: 'Weaker sun, weaker thermals. Often ahead of a front',
    how: 'High cloud cover of the model'
  },
  haze: {
    name: 'Haze',
    see: 'Milky tint low down',
    means: 'Poor visibility, often under an inversion',
    how: `Visibility under {distance ${R.haze * (1 - R.hazeMin)}}. Only in GFS and RRFS`
  },
  freeze: {
    name: 'Freezing level',
    see: 'Dotted blue line with a snowflake',
    means: 'Below zero above it. Ice on the wing in cloud',
    how: 'Highest crossing of {temperature 0}'
  },
  icing: {
    name: 'Icing',
    see: 'Small blue flakes inside a cloud',
    means: 'Supercooled droplets, ice on contact',
    how: `Liquid cloud from {temperature 0} to {temperature ${R.iceCold}}`
  },
  wave: {
    name: 'Mountain wave',
    see: 'Smooth purple lines, sometimes a lens cloud',
    means: 'Strong smooth lift up high, violent rotor below. Wave pilots only',
    how: `Stable air above the thermals rising {climb ${R.waveUp}} or more, wind {wind ${R.waveWind}} or more. Rotors too small for the model`
  },
  sink: {
    name: 'Sinking air',
    see: 'Arrows pointing down',
    means: 'High pressure. Blue sky, low inversions, weak thermals',
    how: `Air above the thermals sinking {climb ${R.sinkDown}} or more`
  },
  front: {
    name: 'Front',
    see: 'Sloping blue line with teeth',
    means: 'Colder air coming. Wind can turn and pick up within minutes',
    how: `Wind turning ${R.turn}° or changing by {wind ${R.turnJump}}, air cooling and staying cool`
  },
  breeze: {
    name: 'Sea or valley breeze',
    see: 'Teal line from the side',
    means: 'Cool, damp air along the ground. Thermals shut down',
    how: 'Wind turning and lowest air cooling, no change higher up'
  },
  outflow: {
    name: 'Gust front',
    see: 'Dark line from the side',
    means: 'Cold air out of a storm. Can be the strongest wind of the day, under blue sky',
    how: 'Like a breeze, with a storm in the hours around it'
  },
  limit: {
    name: 'Over your limit',
    see: 'Hatching with an amber edge, red when far over',
    means: 'Wind over your limit at that hour and height',
    how: 'Red: would be a no at launch'
  },
  valley: {
    name: 'Valley wind',
    see: 'Hatching at the bottom, with a flag',
    means: 'Too much wind at the landing, even with a calm launch',
    how: 'Too weak in a 7 km grid. Station nearby: trust the station'
  },
  missing: {
    name: 'No data',
    see: 'Grey hatching',
    means: 'No value from the model. Cloud or wind still possible',
    how: 'Some models lack cloud heights, visibility or gusts'
  },
  outlook: {
    name: 'Outlook',
    see: 'Paler from the fourth day on',
    means: 'For picking a day. Hours uncertain',
    how: 'Global model only, in 3-hour steps. Short showers smeared out, thermals slightly weak and 1.5 hours late'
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
