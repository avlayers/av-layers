/** What is in the air at a position, and how strong it is. */
import type { Format } from '@av/pilot';
import { climbAt, featuresAt, RULES, type Day, type Found, type Hour } from '@av/air';
import { minBy } from '@av/air/math';
import { NAMES, topicOf, WORDS, type Topic } from '@av/sky';
import { climbText } from './texts.ts';
import type { View } from './view.ts';

export interface Finding {
  readonly topic: Topic;
  readonly amount: string;
}
/** In tenths of the sky. */
const coverText = (cover: number): string => `${Math.round(cover * 10) * 10}%`;
function amountOf(format: Format, { kind, layer }: Found, z: number, hour: Pick<Hour, 'rough'>): string {
  const { units, climbRate, rain, rise, warmer } = format;
  switch (kind) {
    case 'inversion':
      return warmer(layer.gain);
    case 'deck':
      return coverText(layer.cover);
    case 'high-cloud':
      return coverText(layer.value);
    case 'cumulus':
      return `${rise(layer.hi - layer.lo)} deep`;
    case 'rain':
    case 'sleet':
    case 'snow':
    case 'freezing-rain':
      return `${rain(layer.value)} mm/h`;
    case 'lift':
      return `${climbText(format, climbAt(layer, z), hour)} ${units.climb}`;
    case 'wave':
      return climbRate(layer.value);
    default:
      return '';
  }
}
/** The nearest hour of a day that the forecast has. */
export const nearestAir = ({ airs }: Day, hour: number) => minBy(airs, air => Math.abs(air.hour.hour - hour))!;
/** The most important feature at an hour and a height. */
function findingAt(format: Format, day: Day, hour: number, z: number): Finding | null {
  const [one] = featuresAt(day, hour, z);
  return one ? { topic: topicOf(one), amount: amountOf(format, one, z, nearestAir(day, hour).hour) } : null;
}
/** The climb rate at an hour and a height, null without lift, and a storm or the most important other feature, or the one of a topic if it is there. */
export function climbAndMore(format: Format, day: Day, hour: number, z: number, wanted?: Topic) {
  const found = featuresAt(day, hour, z);
  const { hour: known, storm } = nearestAir(day, hour);
  const lift = found.find(({ kind }) => kind === 'lift');
  const others = found.filter(one => topicOf(one) !== 'lift');
  const nameOf = (one: Found): Finding => ({
    topic: topicOf(one),
    amount: one === lift ? '' : amountOf(format, one, z, known)
  });
  const asked = others.find(one => topicOf(one) === wanted);
  /* a storm counts at every height */
  const struck: Finding | null = storm ? { topic: storm < RULES.storm ? 'dry' : 'storm', amount: '' } : null;
  const first = others[0] ? nameOf(others[0]) : null;
  return {
    climb: lift ? amountOf(format, lift, z, known) : null,
    more: asked ? nameOf(asked) : (struck ?? first)
  };
}
/** What is in the air over a place at an hour and a height, in words: its name, how strong it is and what it means. Empty if there is nothing. */
export function explainedAt(
  { format, airOn }: Pick<View, 'format' | 'airOn'>,
  day: number,
  hour: number,
  z: number
): string {
  const finding = findingAt(format, airOn(day), hour, z);
  if (!finding) return '';
  const { topic, amount } = finding;
  return `${NAMES[topic]}${amount ? ` ${amount}` : ''}. ${WORDS[topic].means}`;
}
