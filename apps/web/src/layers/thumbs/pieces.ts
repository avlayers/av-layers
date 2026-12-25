/** Parts of the pictures of the layers. Each is 60 wide and 40 high. */
import type { Spot } from '@av/pilot';
import { path, type Data } from '@av/sky/svg';
import type { Assessment } from '../../core/assessment.ts';

/** A picture with the value of its layer at the place; empty for layers without a number. */
interface Thumb {
  readonly art: string;
  readonly value: string;
}
export type Draw = (assessment: Assessment, spot: Spot) => Thumb;
/** In place of a value: there is no lift or no cloud, and it is not known. */
export const NONE = '–';
export const UNKNOWN = '?';

export const HILL = path(
  'thumb-ground',
  'M0 40V29C7 28 11 20 18 15c5-3.5 9-2 14 2 6 5 9 9 15 10.5 5 1.2 9 1 13 .5V40z'
);
/** A line that reads on any background. */
export const line = (kind: string, d: string, data: Data = {}): string =>
  path('thumb-line halo', d, { ...data, line: kind }) + path('thumb-line', d, { ...data, line: kind });
