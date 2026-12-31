/** Lightning, and the base of a storm. */
import { path, placed } from '../svg.ts';

/** Outline of a bolt around 0, 0, 19 px high. */
export const BOLT = 'M2.5 -8l-7.5 9.5h4.5l-2 7.5 8.5-10.5h-4.8l3.3-6.5z';
/** Lightning. Hollow where it is only possible. */
export const bolt = (x: number, y: number, size: number, hollow = false): string =>
  placed({ x, y, scale: size }, path('bolt', BOLT, { hollow }));
/** The base of a storm along the top of a picture `width` wide. */
export const stormCeiling = (width: number): string =>
  path(
    'storm-ceiling',
    `M-6 -6H${width + 6}V22c-16 14-34 12-48 3-14 16-44 15-58 0-18 18-52 16-66-1-16 20-56 22-72 2-18 17-50 15-62-2-16 12-40 12-52 0-14 9-26 8-38 3z`
  );
