/** What is in the air at a position, and how strong it is. */
import { climbAt, featuresAt, topicOf, type Day, type Found, type Topic } from '@av/sky';
import { format } from '../core/format.ts';

export interface Finding {
  readonly topic: Topic;
  readonly amount: string;
}
/** In tenths of the sky. */
const coverText = (cover: number): string => `${Math.round(cover * 10) * 10}%`;
function amountOf({ kind, layer }: Found, z: number): string {
  const { climbRate, warmer } = format();
  switch (kind) {
    case 'inversion':
      return warmer(layer.gain);
    case 'deck':
      return coverText(layer.cover);
    case 'lift':
      return climbRate(climbAt(layer, z));
    case 'wave':
      return climbRate(layer.value);
    default:
      return '';
  }
}
/** The most important feature at an hour and a height, or the one of a topic if it is there. */
export function findingAt(day: Day, hour: number, z: number, wanted?: Topic): Finding | null {
  const found = featuresAt(day, hour, z);
  const one = found.find(feature => topicOf(feature) === wanted) ?? found[0];
  return one ? { topic: topicOf(one), amount: amountOf(one, z) } : null;
}
