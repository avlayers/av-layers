/** Where the finger points before anybody touches a picture: at the thing it is about. */
import type { Day, Frame, Kind } from '@av/sky';
import { clamp, leastBy } from '@av/sky/math';
import { dayOf } from './library.ts';
import { frameOf, type Paper } from './paint.ts';

/** Things that are drawn as another thing's special case. */
const DRAWN_AS: Readonly<Partial<Record<string, Kind>>> = { cold: 'lid', spread: 'heap', tower: 'heap', dry: 'storm' };
/** Things of the morning are pointed at early in their time, all others past the middle; shares of it. */
const EARLY: ReadonlySet<string> = new Set(['cold', 'fog']);
const EARLY_AT = 0.4;
const LATER_AT = 0.55;

/** An hour, and a height above the sea, m. */
interface Point {
  readonly hour: number;
  readonly z: number;
}
type Thing = Day['things'][number];
const isIn = (hour: number, { from, to }: Frame): boolean => hour > from && hour < to;
function pointIn({ kind, hours, lo, hi }: Thing, topic: string, frame: Frame): Point {
  const shown = hours.flatMap((hour, i) => (isIn(hour, frame) ? [i] : []));
  const i = shown[Math.floor(shown.length * (EARLY.has(topic) ? EARLY_AT : LATER_AT))]!;
  const [bottom, top] = [lo[i]!, hi[i]!];
  /* lift is most telling well up in it, everything else in the middle of what shows */
  const z =
    kind === 'lift' ? bottom + (top - bottom) * 0.6 : (Math.max(bottom, frame.lo) + Math.min(top, frame.hi)) / 2;
  return { hour: hours[i]!, z };
}
function pointFor({ things, airs }: Day, topic: string, frame: Frame): Point {
  const kind = DRAWN_AS[topic] ?? topic;
  const shown = things.filter(
    thing => thing.kind === kind && thing.lo[0]! < frame.hi && thing.hours.some(hour => isIn(hour, frame))
  );
  const longest = leastBy(shown, ({ hours }) => -hours.length);
  if (longest) return pointIn(longest, topic, frame);
  const { from, to, lo, hi } = frame;
  const noon = airs[airs.length >> 1]!;
  if (topic === 'freeze' && noon.freeze !== null) return { hour: noon.hour.hour, z: noon.freeze };
  return { hour: (from + to) / 2, z: lo + (hi - lo) * 0.55 };
}
/** As shares of the picture: `u` across, `v` down. */
export function pointAt(id: string, paper: Paper, topic: string): { readonly u: number; readonly v: number } {
  const frame = frameOf(id, paper);
  const { hour, z } = pointFor(dayOf(id), topic, frame);
  const u = (hour - frame.from) / (frame.to - frame.from);
  return { u: clamp(u, 0.03, 0.97), v: clamp(frame.y(z) / paper.h, 0.03, 0.95) };
}
