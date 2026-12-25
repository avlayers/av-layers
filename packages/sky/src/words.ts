/**
 * Names and explanations for everything the pictures show. The guide, the readout of a touched picture and screen readers use them.
 * `see`: how it is drawn. `means`: its effect on a flight. `how`: how it is calculated.
 */
import type { Kind } from './day/index.ts';
import type { ThermalCloud } from './read/index.ts';
import { KNOTS } from './math.ts';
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
  storms: "One forecast storm in five has lightning nearby, and two real storms in three aren't forecast at all."
} as const;

export const WORDS: Readonly<Record<Topic, Explanation>> = {
  lift: {
    name: 'Thermals',
    see: 'The coloured hill is the lift: how high it goes, hour by hour. One arrow for each m/s of climb.',
    means: 'Yellow is weak, orange is good. Dark red is strong, and rough.',
    how: `Worked out from how hard the sun heats the ground and how deep the mixed layer gets, minus ${R.sink} m/s for your own sink. Above the hill, thermals rise slower than you sink.`
  },
  shear: {
    name: 'Sheared thermals',
    see: 'Broken arrows.',
    means:
      'The wind changes so much on the way up that thermals lean over and fall apart. Expect to lose the core a lot.',
    how: `More than ${R.shear} m/s of change over 1000 m inside the lift.`
  },
  inversion: {
    name: 'Inversion',
    see: 'The brown line, with a warm tint above it. The thicker the line, the stronger the inversion.',
    means:
      'Warm air sitting on top. Thermals, smoke and haze stop here until the ground gets hot enough to punch through.',
    how: `At least ${R.inversionGain} °C warmer at the top than at the bottom. From ${R.inversionStrong} °C the line is at its thickest.`
  },
  cold: {
    name: 'Cold valley air',
    see: 'Blue near the ground, and chimney smoke that goes flat.',
    means: 'Calm and smooth. Nothing goes up until the sun has warmed the valley.',
    how: 'An inversion that starts at the ground, the kind you get after a clear night.'
  },
  deck: {
    name: 'Cloud layer',
    see: 'A grey band as deep as the cloud. Gaps mean broken cover.',
    means: 'Solid cover caps your height and shuts off the sun. Broken cover still lets some thermals through.',
    how: "Air that is close to saturated at that height, plus the model's own low, medium and high cloud."
  },
  cumulus: {
    name: 'Cumulus',
    see: 'White clouds with flat bottoms.',
    means: 'You can climb to the base and no further. Big ones can suck you in, so leave early.',
    how: `Where rising air starts to condense. Against ${CHECKED.airports} US airports, GFS put it ${CHECKED.base.tooHigh} m too high on average, and within ${CHECKED.base.half} m half the time.`
  },
  spread: {
    name: 'Spreading cumulus',
    see: 'Cumulus running together into a grey layer.',
    means: 'They hit an inversion, spread out and shade the ground. The thermals die off.',
    how: 'Thermals reach cloud just under an inversion, and the damp layer there is deep enough to fill in.'
  },
  tower: {
    name: 'Storm cloud',
    see: 'Tall and dark, with an anvil on top.',
    means: 'Be on the ground before it gets to you. The gusts arrive well ahead of the rain.',
    how: 'Cumulus with enough energy to grow several kilometres tall and make lightning.'
  },
  storm: {
    name: 'Thunderstorm',
    see: 'The yellow bolt.',
    means: "Don't fly. A storm can throw gusts many kilometres ahead of itself.",
    how: `Rain with at least ${R.stormCape} J/kg of storm energy (CAPE). ${CHECKED.storms} Keep looking up.`
  },
  dry: {
    name: 'Dry thunderstorm',
    see: 'The hollow bolt.',
    means: 'The rain dries up on the way down, and the cold air that drops out with it hits the ground as hard gusts.',
    how: "Only some models forecast it, so no bolt doesn't mean no dry storm."
  },
  rain: {
    name: 'Rain',
    see: 'Blue streaks under the cloud.',
    means: 'No thermals, and a wet wing can stall.',
    how: `From ${R.rainMin} mm/h. Above ${R.rainHard} mm/h it counts as heavy and the streaks get thicker.`
  },
  snow: {
    name: 'Snow',
    see: 'Flakes. Where they melt, they turn into streaks.',
    means: "You can't see far, and the wing gets wet and heavy.",
    how: 'Goes by the wet-bulb temperature, because that decides whether snow survives the way down.'
  },
  sleet: {
    name: 'Sleet',
    see: 'Flakes and streaks together.',
    means: "Half snow, half rain. A few hundred metres up it's all snow.",
    how: 'Wet-bulb temperature around 0 °C at the ground.'
  },
  'freezing-rain': {
    name: 'Freezing rain',
    see: 'Red streaks.',
    means: 'It freezes on whatever it touches: your wing, your lines, the road home.',
    how: "A warm layer over ground that's below freezing."
  },
  fog: {
    name: 'Fog',
    see: 'White from the ground up.',
    means: 'Launch can be in sunshine while the landing is fogged in.',
    how: `Saturated air from the ground to at least ${R.fogMin} m, or less than ${R.fogSight / 1000} km of visibility.`
  },
  'high-cloud': {
    name: 'High cloud',
    see: 'Thin streaks along the top.',
    means: 'Takes the edge off the sun, so thermals are weaker. Often the first hint of a front.',
    how: "The model's high cloud cover."
  },
  haze: {
    name: 'Haze',
    see: 'A milky tint low down.',
    means: "You won't see far. It often sits under an inversion.",
    how: `Less than ${R.haze / 1000} km of visibility. Only the global and the American models forecast it.`
  },
  freeze: {
    name: 'Freezing level',
    see: 'The dotted blue line with the snowflake.',
    means: "Above it it's below zero, and cloud can freeze onto your wing.",
    how: 'If the temperature crosses zero more than once, this is the highest crossing.'
  },
  icing: {
    name: 'Icing',
    see: 'Small blue flakes inside a cloud.',
    means: 'Droplets colder than freezing that turn to ice the moment they touch you.',
    how: `Liquid cloud between 0 and −${-R.iceCold} °C.`
  },
  wave: {
    name: 'Mountain wave',
    see: 'Smooth purple lines, sometimes with a lens cloud.',
    means: 'Strong, silky lift up high and violent rotor underneath. Leave it to people who fly wave.',
    how: `In the model, air above the thermals rises at ${R.waveUp} m/s or more, in stable air with at least ${Math.round(R.waveWind * KNOTS)} kt of wind. Rotors are too small for it to see.`
  },
  sink: {
    name: 'Sinking air',
    see: 'Arrows pointing down.',
    means: 'High pressure pushing the air down. Blue sky, low inversions, weak thermals.',
    how: `Air above the thermals sinking at ${R.sinkDown} m/s or more.`
  },
  front: {
    name: 'Front',
    see: 'A sloping blue line with teeth.',
    means: 'Colder air moving in. The wind can swing round and pick up within minutes.',
    how: `The wind turns by ${R.turn}° or more, and the air cools and stays cool.`
  },
  breeze: {
    name: 'Sea or valley breeze',
    see: 'A teal line sliding in from the side.',
    means: 'Cool, damp air pushes in along the ground and shuts the thermals down.',
    how: 'The wind turns and the lowest air cools, while nothing changes higher up.'
  },
  outflow: {
    name: 'Gust front',
    see: 'A dark line sliding in from the side.',
    means: 'Cold air running out from under a storm. It can be the strongest wind of the day, with blue sky above you.',
    how: 'Looks like a breeze, but with a storm in the hours around it.'
  },
  limit: {
    name: 'Over your limit',
    see: "Hatching with an amber edge, or a red one when it's way over.",
    means: "That's more wind than you want to fly in, at that hour and height.",
    how: 'Your limits against the wind at every height. Red means the same wind at launch would be a no.'
  },
  valley: {
    name: 'Valley wind',
    see: 'Hatching at the bottom, with a flag.',
    means: 'Too much wind for you at the landing, even if launch is calm.',
    how: 'A 7 km grid makes valley winds too weak. If there is a station nearby, trust that instead.'
  },
  missing: {
    name: 'No data',
    see: 'Grey hatching.',
    means: "The model doesn't say. That's not the same as clear or calm.",
    how: 'Some models leave out cloud heights, visibility or gusts.'
  },
  outlook: {
    name: 'Outlook',
    see: 'Paler from the fourth day on.',
    means: "Good enough to pick a day. Leave the hour open. Gusts aren't checked.",
    how: 'Only the 25 km global model reaches this far, in 3-hour steps. It smears out short showers, and its thermals come out a little weak and about 1.5 hours late.'
  }
};
/** The topic of a feature in a picture. A cumulus has its kind. */
export const topicOf = (kind: Kind, cloud?: ThermalCloud['kind']): Topic =>
  kind === 'cumulus' && cloud ? cloud : kind;
