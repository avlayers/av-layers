/** The wing that marks the current time, and the pilot on a glide or a route. */
import { circle, drawingParts, group, path, placed, type Data } from '@av/sky/svg';

const CANOPY = 'M-11 -4.5C-6.5 -10.5 6.5 -10.5 11 -4.5 6 -6.5 -6 -6.5 -11 -4.5z';
const LINES = 'M-10 -5L0 4.5 10 -5M-4 -6.8L0 4.5 4 -6.8';
const ART =
  path('wing-halo', CANOPY + LINES) +
  circle('wing-pilot halo', 0, 5, 3.8) +
  path('wing-lines', LINES) +
  path('wing-canopy', CANOPY) +
  circle('wing-pilot', 0, 5, 2.3);
export const wing = (size = 1, data: Data = {}): string => group('wing', placed({ scale: size }, ART), data);
/** On the map, at the place where it was moved to. */
export const WING_MARK = drawingParts('', { width: 34, height: 27, view: [-17, -15, 34, 27] }, wing(1.4));
