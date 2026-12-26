/** Barbs or arrows on an even grid over the map. */
import { drawWind, spread, type Stage } from '@av/map';
import { latLon } from '@av/pilot';
import { polar } from '@av/sky/math';
import type { MapStyle } from '@av/tokens';
import { S } from '../core/state.ts';
import { windNow } from './fields.ts';

/** Between two marks, or two numbers, px. */
export const GAP = 46;

export function drawWindMarks(stage: Stage, sheet: 'lines' | 'top', style: MapStyle): void {
  const wind = S.map.wind && S.map.marks ? windNow() : null;
  if (!wind) return;
  const c = stage.sheet(sheet);
  const isSouth = latLon([stage.view.x, stage.view.y]).lat < 0;
  spread(stage.bounds(10), 1 / stage.view.k, GAP, (x, y) => {
    const blow = wind(x, y);
    if (blow) drawWind(c, ...stage.at(x, y), polar(...blow), style, { kind: S.map.mark, isSouth });
  });
}
