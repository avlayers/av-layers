/** The height of the values above the charts of a launch: that of the last touch on a chart, or the altitude of the wind on the map. */
import type { Spot } from '@av/pilot';
import { assess } from './assessment.ts';
import { S } from './state.ts';
import { wholeHour } from './time.ts';

/** In m above the sea; null on the ground at launch. */
export function cursorOver(spot: Spot): number | null {
  const { wind, height } = S.map;
  if (S.probe !== null) return S.probe;
  if (!wind || height.kind === 'surface') return null;
  if (height.kind === 'top') return assess(spot, wholeHour(S.t)).facts?.top ?? null;
  return height.kind === 'sea' ? height.metres : spot.alt + height.metres;
}
