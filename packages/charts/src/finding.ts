/** What is in the air at a position, and how strong it is. */
import type { Format } from '@av/pilot';
import { climbAt, featuresAt, type Day, type Found } from '@av/air';
import { topicOf, WORDS, type Topic } from '@av/sky';
import type { View } from './view.ts';

export interface Finding {
  readonly topic: Topic;
  readonly amount: string;
}
/** In tenths of the sky. */
const coverText = (cover: number): string => `${Math.round(cover * 10) * 10}%`;
function amountOf(format: Format, { kind, layer }: Found, z: number): string {
  const { climbRate, rain, rise, warmer } = format;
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
      return climbRate(climbAt(layer, z));
    case 'wave':
      return climbRate(layer.value);
    default:
      return '';
  }
}
/** The most important feature at an hour and a height. */
function findingAt(format: Format, day: Day, hour: number, z: number): Finding | null {
  const [one] = featuresAt(day, hour, z);
  return one ? { topic: topicOf(one), amount: amountOf(format, one, z) } : null;
}
/** The climb rate at an hour and a height, null without lift, and the most important other feature, or the one of a topic if it is there. */
export function climbAndMore(format: Format, day: Day, hour: number, z: number, wanted?: Topic) {
  const found = featuresAt(day, hour, z);
  const lift = found.find(({ kind }) => kind === 'lift');
  const others = found.filter(one => topicOf(one) !== 'lift');
  const more = others.find(one => topicOf(one) === wanted) ?? others[0];
  return {
    climb: lift ? amountOf(format, lift, z) : null,
    more: more ? { topic: topicOf(more), amount: more === lift ? '' : amountOf(format, more, z) } : null
  };
}
/** What is in the air over a place at an hour and a height, in words: its name, how strong it is and what it means. Empty if there is nothing. */
export function explainedAt({ format, airOn }: Pick<View, 'format' | 'airOn'>, day: number, hour: number, z: number): string {
  const finding = findingAt(format, airOn(day), hour, z);
  if (!finding) return '';
  const { name, means } = WORDS[finding.topic];
  return `${name}${finding.amount ? ` ${finding.amount}` : ''}. ${means}`;
}
