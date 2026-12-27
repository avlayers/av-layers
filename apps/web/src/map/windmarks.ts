/** Barbs on an even grid over the map. */
import { drawBarb, spread, type Stage } from '@av/map';
import { latLon } from '@av/pilot';
import { polar } from '@av/sky/math';
import type { MapStyle } from '@av/tokens';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { windNow } from './fields.ts';

/** Between two marks, or two numbers, px. */
export const GAP = 46;

export function drawBarbs(stage: Stage, sheet: 'lines' | 'top', style: MapStyle): void {
  const wind = S.map.wind && S.map.marks ? windNow() : null;
  if (!wind) return;
  const c = stage.sheet(sheet);
  const isSouth = latLon([stage.view.x, stage.view.y]).lat < 0;
  const look = { stroke: style.barb, half: format().halfFeather, isSouth };
  spread(stage.bounds(10), 1 / stage.view.k, GAP, (x, y) => {
    const blow = wind(x, y);
    if (blow) drawBarb(c, stage.at(x, y), polar(...blow), look);
  });
}
