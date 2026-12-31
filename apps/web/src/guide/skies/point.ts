/** The first position of the marker on an example: at its topic. */
import { topicOf, type Frame, type Topic } from '@av/sky';
import type { Day, Feature, Found } from '@av/air';
import { clamp, minBy, mix } from '@av/air/math';
import { dayOf } from './library.ts';
import { frameOf, type Paper } from './paint.ts';

/** The marker is at this share of the time of a topic: earlier for those of the morning. */
const EARLY: ReadonlySet<Topic> = new Set(['cold', 'fog']);
const EARLY_AT = 0.4;
const LATER_AT = 0.55;
/** Its height in lift, as a share of the height of the lift: well inside of it. Everywhere else it is in the middle of what is visible. */
const IN_LIFT = 0.6;

/** An hour, and a height above the sea, m. */
interface Point {
  readonly hour: number;
  readonly z: number;
}
type Part = Found & Pick<Point, 'hour'>;
/** The hours of a feature that are a case of the topic and in the picture. */
function partsOf({ kind, hours, layers }: Feature, topic: Topic, { from, to, hi }: Frame): readonly Part[] {
  return hours.flatMap((hour, i) => {
    const found = { kind, layer: layers[i]!, hour } as Part;
    return hour > from && hour < to && found.layer.lo < hi && topicOf(found) === topic ? [found] : [];
  });
}
function pointFor({ features, airs }: Day, topic: Topic | undefined, frame: Frame): Point {
  const { from, to, lo, hi } = frame;
  const longest =
    topic &&
    minBy(
      features.map(feature => partsOf(feature, topic, frame)),
      parts => -parts.length
    );
  if (longest?.length) {
    const { kind, layer, hour } = longest[Math.floor(longest.length * (EARLY.has(topic!) ? EARLY_AT : LATER_AT))]!;
    const z =
      kind === 'lift' ? mix(layer.lo, layer.hi, IN_LIFT) : (Math.max(layer.lo, lo) + Math.min(layer.hi, hi)) / 2;
    return { hour, z };
  }
  const noon = airs[airs.length >> 1]!;
  if (topic === 'freeze' && noon.freezingLevel !== null) return { hour: noon.hour.hour, z: noon.freezingLevel };
  return { hour: (from + to) / 2, z: lo + (hi - lo) * 0.55 };
}
/** `u` across and `v` down, from 0 to 1. */
export function pointAt(id: string, paper: Paper, topic?: Topic): { readonly u: number; readonly v: number } {
  const frame = frameOf(id, paper);
  const { hour, z } = pointFor(dayOf(id), topic, frame);
  const u = (hour - frame.from) / (frame.to - frame.from);
  return { u: clamp(u, 0.03, 0.97), v: clamp(frame.y(z) / paper.h, 0.03, 0.95) };
}
