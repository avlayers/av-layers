/**
 * One entry for everything the pictures can show. The guide, the reading under a finger and screen readers all use these words,
 * so a thing has one name everywhere. `see`: what is drawn. `means`: what it does to a flight. `how`: how it is worked out.
 */
import type { Kind } from './day.ts';
import { RULES as R } from './rules.ts';

export type Topic =
  | Exclude<Kind, 'breeze' | 'outflow' | 'glaze'>
  | 'breeze'
  | 'outflow'
  | 'glaze'
  | 'spread'
  | 'tower'
  | 'dry'
  | 'cold'
  | 'freeze'
  | 'limit'
  | 'valley'
  | 'missing'
  | 'outlook';
interface Word {
  readonly name: string;
  readonly see: string;
  readonly means: string;
  readonly how: string;
}

export const WORDS: Readonly<Record<Topic, Word>> = {
  lift: {
    name: 'Lift',
    see: 'A warm hill. Its height is how high you can climb, its colour is how strong. One arrow for each metre per second.',
    means: 'Pale is a scratch, orange is a good day, dark red is strong and rough.',
    how: 'Thermal strength from ground heating and mixing depth, with 1.2 m/s taken off for your own sink. The top is where the air rises no faster than you sink.'
  },
  shear: {
    name: 'Torn lift',
    see: 'The arrows in the hill are broken.',
    means: 'Wind changes so much with height that thermals lean and fall apart. Hard to core, rough at the edges.',
    how: `The wind changes by more than ${R.shear} m/s over 1000 m of height inside the lift.`
  },
  lid: {
    name: 'Inversion',
    see: 'A brown line with a warm glow above it. The thicker the line, the stronger the lid.',
    means:
      'Warmer air on top stops climbs, dust and smoke. Lift ends here until the ground is warm enough to break it.',
    how: `A layer at least ${R.lidGain} °C warmer at its top than at its bottom. From ${R.lidStrong} °C on it counts as strong.`
  },
  cold: {
    name: 'Cold air in the valley',
    see: 'Blue haze on the ground, and smoke that rises and goes flat.',
    means: 'Calm, smooth and no lift until the sun has worked through it. Good for a first flight of the day.',
    how: 'The same as an inversion, but it starts at the ground. It forms on clear nights.'
  },
  deck: {
    name: 'Cloud layer',
    see: 'A grey band as thick as the cloud. Gaps in it are gaps in the sky.',
    means: 'A closed layer is the ceiling and shuts off the sun. Broken, it lets some lift through.',
    how: `Air near saturation at that height, and the cover the model gives for low, middle or high cloud.`
  },
  heap: {
    name: 'Cumulus',
    see: 'White heaps with a flat base.',
    means: 'The base is your ceiling. Tall ones pull you in: leave early, to the sunny side.',
    how: 'Where a rising bubble starts to condense. Against 220 airports the base came out 240 m too high on average, and half were within 380 m.'
  },
  spread: {
    name: 'Cloud that spreads out',
    see: 'Cumulus that touch and turn grey.',
    means: 'The heaps hit a lid, flatten and cover the sky. The sun goes, and the lift goes with it.',
    how: 'Lift condenses under an inversion and the damp layer is deep enough to close.'
  },
  tower: {
    name: 'Storm cloud',
    see: 'A tall dark tower with an anvil.',
    means: 'Be on the ground, and early. The wind it throws out arrives long before the rain.',
    how: 'Cumulus that can grow several kilometres, with enough energy to make lightning.'
  },
  storm: {
    name: 'Thunderstorm',
    see: 'A yellow bolt.',
    means: 'Do not fly. Gusts reach many kilometres ahead of the cloud.',
    how: 'Rain with at least 400 J/kg of storm energy. A bolt has real lightning close by about one time in five, and one storm area in three gets no bolt. Look at the sky too.'
  },
  dry: {
    name: 'Lightning without rain',
    see: 'A hollow bolt.',
    means: 'Rain dries up on the way down. The falling cold air can hit the ground hard.',
    how: 'Only some models give this, so no hollow bolt does not mean no risk.'
  },
  rain: {
    name: 'Rain',
    see: 'Blue streaks from the cloud down.',
    means: 'A wet wing flies badly and can stall. Lift is over.',
    how: `From ${R.rainMin} mm an hour. Heavy from ${R.rainHard} mm: thicker and denser streaks.`
  },
  snow: {
    name: 'Snow',
    see: 'Flakes. Where they turn into streaks, snow melts to rain.',
    means: 'You see little and the wing gets wet and heavy.',
    how: 'From the temperature a wet thermometer would show, not from the air temperature alone.'
  },
  sleet: {
    name: 'Sleet',
    see: 'Flakes and streaks mixed.',
    means: 'Between snow and rain. A few hundred metres higher it snows.',
    how: 'Wet-bulb temperature close to zero at the ground.'
  },
  glaze: {
    name: 'Freezing rain',
    see: 'Red streaks.',
    means: 'Rain that turns to ice on everything it touches: wing, lines, road.',
    how: 'A warm layer above freezing ground.'
  },
  fog: {
    name: 'Fog',
    see: 'White from the ground up.',
    means: 'Launch may be above it in the sun, the landing is not. Check both.',
    how: 'Saturated from the ground up for at least 90 m, or sight under 1 km.'
  },
  veil: {
    name: 'High cloud',
    see: 'Thin combed streaks at the top.',
    means: 'Weak sun and weaker lift. Often the first sign of a front.',
    how: 'The model’s own cover for high cloud.'
  },
  haze: {
    name: 'Haze',
    see: 'The lower air turns milky.',
    means: 'You see less far, and it is a sign of air trapped under a lid.',
    how: 'Sight under 10 km. Only the global and the American models give it.'
  },
  freeze: {
    name: 'Freezing height',
    see: 'A dotted blue line with a snowflake.',
    means: 'Above it you need gloves, and wet cloud can freeze onto you and the wing.',
    how: 'The highest point where the air passes 0 °C.'
  },
  icing: {
    name: 'Ice in cloud',
    see: 'Small blue flakes inside a cloud.',
    means: 'Drops that are colder than ice and freeze on contact.',
    how: 'Cloud between 0 and −20 °C that is still made of water.'
  },
  wave: {
    name: 'Wave',
    see: 'Smooth purple lines, sometimes with a lens cloud.',
    means: 'Strong, smooth lift high up, with violent rotor below. For experts who came for it.',
    how: `The model’s own rising air above the thermals, ${R.waveUp} m/s and more, in stable air and at least 12 kt of wind. Rotor itself is too small for any model here.`
  },
  sink: {
    name: 'Sinking air',
    see: 'Calm arrows down.',
    means: 'High pressure pushes down: blue sky, low lids, weak lift.',
    how: `The model’s own falling air above the thermals, ${R.sinkDown} m/s and more.`
  },
  front: {
    name: 'Front',
    see: 'A sloping blue line with teeth.',
    means: 'New, colder air. The wind turns and jumps within minutes.',
    how: 'The wind turns by 50° or more, it gets colder than the day explains, and it stays that way.'
  },
  breeze: {
    name: 'Sea or valley breeze',
    see: 'A teal line that moves in from the side.',
    means: 'Cooler, damp wind undercuts the lift. Some fly its edge, at the coast it ends the day.',
    how: 'The wind turns and the lowest air cools, while higher up nothing changes.'
  },
  outflow: {
    name: 'Air thrown out by a storm',
    see: 'A dark line that moves in from the side.',
    means: 'The gust front. It can be the strongest wind of the day, under a clear sky.',
    how: 'As a breeze, but with a storm in the hours around it.'
  },
  limit: {
    name: 'Over your limit',
    see: 'Hatched with an amber edge. Red where it is far over.',
    means: 'At that hour and height the wind is more than you told us you fly in.',
    how: 'Your own limits, compared with the wind at every height. Red from 1.35 times the limit, as in the call.'
  },
  valley: {
    name: 'Valley wind',
    see: 'A hatched hump on the floor, with a flag.',
    means: 'The landing field is over your limit, even when launch is calm. Land before it, or somewhere else.',
    how: 'The wind at the landing. A 7 km grid makes valley winds too weak, so trust a station more than this.'
  },
  missing: {
    name: 'Not in this forecast',
    see: 'Grey hatching.',
    means: 'We do not know. It does not mean clear or calm.',
    how: 'Some models leave out cloud heights, sight or gusts.'
  },
  outlook: {
    name: 'Far ahead',
    see: 'Everything gets paler from the fourth day on.',
    means: 'Good for choosing a day, not for choosing an hour. Gusts are not checked.',
    how: 'Only the 25 km global model reaches that far, in steps of three hours. That makes the best lift read 5 to 14 % too weak and about an hour and a half late.'
  }
};
/** Which word belongs to a thing in a picture. */
export const topicOf = (kind: Kind, fact: Readonly<Record<string, unknown>> = {}): Topic =>
  kind === 'heap'
    ? fact.kind === 'tower'
      ? 'tower'
      : fact.kind === 'spread'
        ? 'spread'
        : 'heap'
    : kind === 'storm' && fact.dry
      ? 'dry'
      : kind;
