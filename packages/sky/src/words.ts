/**
 * Names and explanations for everything the pictures show. The guide, the readout of a touched picture and screen readers use them.
 * `see`: how it is drawn. `means`: its effect on a flight. `how`: how it is calculated.
 */
import type { Kind } from './day/index.ts';
import { RULES as R } from './rules.ts';

export type Topic = Kind | 'spread' | 'tower' | 'dry' | 'cold' | 'freeze' | 'limit' | 'valley' | 'missing' | 'outlook';
interface Explanation {
  readonly name: string;
  readonly see: string;
  readonly means: string;
  readonly how: string;
}

export const WORDS: Readonly<Record<Topic, Explanation>> = {
  lift: {
    name: 'Thermals',
    see: 'A coloured hill. Its height is the top of the lift, its colour the climb rate, with one arrow for each m/s.',
    means: 'Yellow is weak, orange is good, dark red is strong and turbulent.',
    how: 'From the heating of the ground and the depth of the mixed layer, minus 1.2 m/s sink rate. The top is where thermals no longer rise faster than the glider sinks.'
  },
  shear: {
    name: 'Sheared thermals',
    see: 'Broken arrows in the hill.',
    means: 'The wind changes so much with height that thermals are tilted and broken up. Cores are hard to find.',
    how: `The wind changes by more than ${R.shear} m/s over 1000 m within the lift.`
  },
  inversion: {
    name: 'Inversion',
    see: 'A brown line with a warm tint above it. A thicker line is a stronger inversion.',
    means: 'Warmer air above stops thermals, dust and smoke until the ground is warm enough to break it.',
    how: `A layer that is at least ${R.inversionGain} °C warmer at its top than at its base. The line has its full width from ${R.inversionStrong} °C.`
  },
  cold: {
    name: 'Cold air in the valley',
    see: 'A blue tint near the ground, and smoke that spreads out flat.',
    means: 'Calm and smooth, without thermals until the sun has warmed the air.',
    how: 'An inversion that starts at the ground. It forms on clear nights.'
  },
  deck: {
    name: 'Cloud layer',
    see: 'A grey band with the depth of the cloud. Gaps show partial cover.',
    means: 'A closed layer limits the height and blocks the sun. A broken one lets some thermals through.',
    how: 'Air close to saturation at that height, and the cover the model gives for low, medium and high cloud.'
  },
  cumulus: {
    name: 'Cumulus',
    see: 'White clouds with a flat base.',
    means: 'The base is the upper limit for flying. Large cumulus can pull a glider in, so leave well before the base.',
    how: 'The height at which rising air condenses. In a comparison of GFS with 220 airports in the United States the base was 240 m too high on average, and within 380 m in half of the cases.'
  },
  spread: {
    name: 'Spreading cumulus',
    see: 'Cumulus that merge into a grey layer.',
    means: 'The clouds reach an inversion, spread out and block the sun. The thermals weaken.',
    how: 'Thermals condense below an inversion, and the humid layer is deep enough to close.'
  },
  tower: {
    name: 'Storm cloud',
    see: 'A tall dark cloud with an anvil.',
    means: 'Land early. Its outflow arrives well before the rain.',
    how: 'Cumulus that can grow several kilometres high, with enough energy for lightning.'
  },
  storm: {
    name: 'Thunderstorm',
    see: 'A yellow bolt.',
    means: 'Do not fly. Gusts reach many kilometres ahead of the cloud.',
    how: 'Rain with at least 400 J/kg of storm energy (CAPE). About one forecast storm in five has lightning nearby, and two storms in three are not forecast. Watch the sky as well.'
  },
  dry: {
    name: 'Dry thunderstorm',
    see: 'A hollow bolt.',
    means: 'The rain evaporates before it reaches the ground. The cold air that falls with it causes strong gusts.',
    how: 'Only some models have it. No hollow bolt does not rule it out.'
  },
  rain: {
    name: 'Rain',
    see: 'Blue streaks below the cloud.',
    means: 'A wet wing can stall. There are no thermals.',
    how: `More than ${R.rainMin} mm/h. Heavy from ${R.rainHard} mm/h, with thicker and denser streaks.`
  },
  snow: {
    name: 'Snow',
    see: 'Flakes. They change to streaks where the snow melts.',
    means: 'Poor visibility, and the wing gets wet and heavy.',
    how: 'From the wet-bulb temperature, not only the air temperature.'
  },
  sleet: {
    name: 'Sleet',
    see: 'Flakes and streaks.',
    means: 'Between snow and rain. It snows a few hundred metres higher.',
    how: 'Wet-bulb temperature close to 0 °C at the ground.'
  },
  'freezing-rain': {
    name: 'Freezing rain',
    see: 'Red streaks.',
    means: 'Rain that freezes on contact with the wing, the lines and the road.',
    how: 'A warm layer above freezing ground.'
  },
  fog: {
    name: 'Fog',
    see: 'White from the ground up.',
    means: 'The launch can be in the sun while the landing is in fog.',
    how: 'Air that is saturated from the ground to at least 90 m, or visibility below 1 km.'
  },
  'high-cloud': {
    name: 'High cloud',
    see: 'Thin streaks at the top.',
    means: 'Weaker sun and weaker thermals. Often the first sign of a front.',
    how: 'The cover of high cloud in the model.'
  },
  haze: {
    name: 'Haze',
    see: 'A milky tint in the lower air.',
    means: 'Reduced visibility, often below an inversion.',
    how: 'Visibility below 10 km. Only the global and the American models have it.'
  },
  freeze: {
    name: 'Freezing level',
    see: 'A dotted blue line with a snowflake.',
    means: 'Above it the air is below 0 °C, and cloud can freeze on the wing.',
    how: 'The highest level where the temperature passes 0 °C.'
  },
  icing: {
    name: 'Icing',
    see: 'Small blue flakes in a cloud.',
    means: 'Supercooled drops that freeze on contact.',
    how: 'Liquid cloud between 0 and −20 °C.'
  },
  wave: {
    name: 'Mountain wave',
    see: 'Smooth purple lines, sometimes with a lens cloud.',
    means: 'Strong and smooth lift at height, with violent rotors below. For experienced wave pilots only.',
    how: `Air that rises by ${R.waveUp} m/s or more above the thermals in the model, in stable air and at least 12 kt of wind. Rotors are too small for the models.`
  },
  sink: {
    name: 'Subsidence',
    see: 'Arrows down.',
    means: 'Air sinks in high pressure: clear sky, low inversions, weak thermals.',
    how: `Air that sinks by ${R.sinkDown} m/s or more above the thermals in the model.`
  },
  front: {
    name: 'Front',
    see: 'A sloping blue line with teeth.',
    means: 'Colder air arrives. The wind changes direction and strength within minutes.',
    how: 'The wind turns by 50° or more and the air cools and stays cool.'
  },
  breeze: {
    name: 'Sea or valley breeze',
    see: 'A teal line that moves in from the side.',
    means: 'Cooler humid air flows in at the ground and ends the thermals.',
    how: 'The wind turns and the lowest air cools, without a change higher up.'
  },
  outflow: {
    name: 'Storm outflow',
    see: 'A dark line that moves in from the side.',
    means: 'The gust front of a storm. It can bring the strongest wind of the day, also under a clear sky.',
    how: 'Like a breeze, with a storm in the hours around it.'
  },
  limit: {
    name: 'Over your limit',
    see: 'Hatching with an amber edge, or a red one far over the limit.',
    means: 'The wind at that hour and height is over your limit.',
    how: 'Your limits compared with the wind at every height. Red where the same wind at launch would be a no.'
  },
  valley: {
    name: 'Valley wind',
    see: 'A hatched area at the ground, with a flag.',
    means: 'The wind at the landing is over your limit, even if launch is calm.',
    how: 'The wind at the landing. Valley winds are too weak in a 7 km grid, so a nearby station is more accurate.'
  },
  missing: {
    name: 'No data',
    see: 'Grey hatching.',
    means: 'The model does not have this value. It does not mean clear or calm.',
    how: 'Some models have no cloud heights, visibility or gusts.'
  },
  outlook: {
    name: 'Outlook',
    see: 'Paler from the fourth day on.',
    means: 'Good enough to choose a day, not an hour. Gusts are not checked.',
    how: 'Only the 25 km global model covers these days, in steps of 3 hours. It smooths out short showers. Thermals are slightly too weak and peak about 1.5 hours late.'
  }
};
/** The topic of a feature in a picture. */
export function topicOf(kind: Kind, facts: Readonly<Record<string, unknown>> = {}): Topic {
  if (kind === 'storm' && facts.dry) return 'dry';
  if (kind === 'cumulus' && (facts.kind === 'tower' || facts.kind === 'spread')) return facts.kind;
  return kind;
}
