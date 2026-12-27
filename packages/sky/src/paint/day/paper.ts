/** The sheet of one day. The host sets the frame, which maps hours and heights to px. */
import { featureOf, type Day, type Feature, type Kind } from '../../day/index.ts';
import type { Place } from '../../hour.ts';
import { clamp } from '../../math.ts';
import type { Air } from '../../read/index.ts';
import type { Pt } from '../../shapes/index.ts';
import type { Strain } from '../../strain.ts';

export interface Frame {
  readonly id: string;
  readonly x: (hour: number) => number;
  readonly y: (height: number) => number;
  /** First and last hour of the frame (edges, not centres), and the heights at the bottom and the top. */
  readonly from: number;
  readonly to: number;
  readonly lo: number;
  readonly hi: number;
  readonly floor: number;
  readonly detail: 'days' | 'card' | 'full';
  readonly strain: Strain;
  /** Lines of equal temperature, °C, with their labels. */
  readonly isotherms?: readonly { readonly level: number; readonly text: string }[];
}
/** The air over a place in a row of places, and its position, px. Null without a forecast. */
export interface Column {
  readonly x: number;
  readonly air: Air | null;
}
/** What a sheet of clouds needs of a frame. */
type Scale = Omit<Frame, 'strain' | 'isotherms'>;
export interface Sheet extends Scale {
  readonly airs: readonly Air[];
  readonly features: readonly Feature[];
  /** `detail` is `days`, or `full`. */
  readonly small: boolean;
  readonly big: boolean;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  /** The sheet for one hour, and the hours between two forecasts. */
  readonly hourWide: number;
  readonly step: number;
  /** The centre of an hour, limited to the sheet. */
  at(hour: number): number;
  /** Edges of a feature: half a step before its first hour and after its last one. */
  start(feature: Feature): number;
  end(feature: Feature): number;
  /** Features of one kind that are on the sheet. */
  all<K extends Kind>(kind: K): readonly Feature<K>[];
  /** A line of heights through the hours of a feature, extended to its edges. */
  along(feature: Feature, heights: readonly number[]): Pt[];
}
/** The sheet of a day at a place. */
export type Paper = Sheet & Frame & { readonly place: Place };

/** The smallest step of a day, at most three hours. */
function stepOf(airs: Day['airs']): number {
  const steps = airs.slice(1).map(({ hour }, i) => hour.hour - airs[i].hour.hour);
  const known = steps.filter(step => step > 0);
  return known.length ? Math.min(3, ...known) : 1;
}
export function sheetOf({ airs, features }: Day, frame: Scale): Sheet {
  const { x, y, from, to, detail } = frame;
  const step = stepOf(airs);
  const half = step / 2;
  const left = x(from);
  const right = x(to);
  const at = (hour: number) => clamp(x(hour), left, right);
  const start = ({ hours }: Feature) => at(hours[0] - half);
  const end = ({ hours }: Feature) => at(hours.at(-1)! + half);
  return {
    ...frame,
    airs,
    features,
    small: detail === 'days',
    big: detail === 'full',
    left,
    right,
    top: -4,
    hourWide: Math.abs(x(1) - x(0)),
    step,
    at,
    start,
    end,
    all<K extends Kind>(kind: K) {
      const isShown = (feature: Feature): feature is Feature<K> =>
        feature.kind === kind && feature.hours.at(-1)! + half > from && feature.hours[0] - half < to;
      return features.filter(isShown);
    },
    along: (feature, heights) => {
      const line = feature.hours.map((hour, i): Pt => [at(hour), y(heights[i])]);
      return [[start(feature), line[0][1]], ...line, [end(feature), line.at(-1)![1]]];
    }
  };
}
export const paperOf = (day: Day, place: Place, frame: Frame): Paper => ({ ...frame, ...sheetOf(day, frame), place });
/** Parts of a feature: runs of hours with the same look. */
export function runsOf<K extends Kind>(
  feature: Feature<K>,
  lookOf: (layer: Feature<K>['layers'][number], hour: number) => unknown
): readonly Feature<K>[] {
  const { kind, hours, layers } = feature;
  const looks = hours.map((hour, i) => lookOf(layers[i], hour));
  const starts = looks.flatMap((look, i) => (i > 0 && look === looks[i - 1] ? [] : [i]));
  return starts.map((from, n) => featureOf(kind, hours.slice(from, starts[n + 1]), layers.slice(from, starts[n + 1])));
}
