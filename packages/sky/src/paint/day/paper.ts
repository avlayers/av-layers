/** The paper one day is painted on. The host owns the frame: where an hour and a height are. Every layer of the picture measures on it here. */
import type { Day, Kind, Thing } from '../../day/index.ts';
import type { Place } from '../../hour.ts';
import { clamp, mix } from '../../math.ts';
import type { Air } from '../../read/index.ts';
import type { Pt } from '../../shapes/index.ts';
import type { Limits } from '../../strain.ts';

export interface Frame {
  readonly id: string;
  readonly x: (hour: number) => number;
  readonly y: (height: number) => number;
  /** First and last hour drawn (edges, not middles), and the heights at the bottom and top of the paper. */
  readonly from: number;
  readonly to: number;
  readonly lo: number;
  readonly hi: number;
  readonly floor: number;
  /** 0 a week column, 1 a small card, 2 the full picture. */
  readonly detail: 0 | 1 | 2;
  readonly limits: Limits;
  /** Wind on the landing field for each hour of the day, m/s: valleys have a wind of their own. */
  readonly valley?: readonly (number | null)[];
}
export interface Paper extends Frame {
  readonly airs: readonly Air[];
  readonly things: readonly Thing[];
  readonly place: Place;
  /** A week column, and the full picture. */
  readonly small: boolean;
  readonly big: boolean;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  /** Paper for one hour, and hours between two forecasts. */
  readonly hourWide: number;
  readonly step: number;
  /** The middle of an hour, kept on the paper. */
  at(hour: number): number;
  /** Edges of a thing: half a step before its first hour and after its last. */
  start(thing: Thing): number;
  end(thing: Thing): number;
  /** Things of one kind that reach onto the paper. */
  all(kind: Kind): readonly Thing[];
  /** A line of heights through a thing's hours, carried out to its edges. */
  along(thing: Thing, heights: readonly number[]): Pt[];
}

/** The smallest step of a day, no more than three hours. */
function stepOf(airs: Day['airs']): number {
  const steps = airs.slice(1).map(({ hour }, i) => hour.hour - airs[i].hour.hour);
  const known = steps.filter(step => step > 0);
  return known.length ? Math.min(3, ...known) : 1;
}
export function paperOf({ airs, things }: Day, place: Place, frame: Frame): Paper {
  const { x, y, from, to, detail } = frame;
  const step = stepOf(airs);
  const half = step / 2;
  const left = x(from);
  const right = x(to);
  const at = (hour: number) => clamp(x(hour), left, right);
  const start = ({ hours }: Thing) => at(hours[0] - half);
  const end = ({ hours }: Thing) => at(hours.at(-1)! + half);
  return {
    ...frame,
    airs,
    things,
    place,
    small: detail === 0,
    big: detail === 2,
    left,
    right,
    top: -4,
    hourWide: Math.abs(x(1) - x(0)),
    step,
    at,
    start,
    end,
    all: kind =>
      things.filter(thing => thing.kind === kind && thing.hours.at(-1)! + half > from && thing.hours[0] - half < to),
    along: (thing, heights) => {
      const line = thing.hours.map((hour, i): Pt => [at(hour), y(heights[i])]);
      return [[start(thing), line[0][1]], ...line, [end(thing), line.at(-1)![1]]];
    }
  };
}
/** A value between two of a list that stands at rising positions. */
export function between(positions: readonly number[], values: readonly number[], at: number): number {
  let i = 0;
  while (i < positions.length - 1 && positions[i + 1] < at) i++;
  const next = Math.min(positions.length - 1, i + 1);
  const share = clamp((at - positions[i]) / (positions[next] - positions[i] || 1));
  return mix(values[i], values[next], share);
}
