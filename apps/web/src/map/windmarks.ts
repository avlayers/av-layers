/** Barbs on an even grid over the map. */
import { drawBarb, spread, type Stage } from '@av/map';
import { latLon, type Pos } from '@av/pilot';
import { polar, type Wind } from '@av/air/math';
import { format, S } from '@av/state';
import type { MapStyle } from '@av/tokens';
import { windNow } from './fields.ts';

/** Between two marks, or two numbers, px. */
export const GAP = 46;
/** Room for the feathers and halo of one barb plus the next speed (up to four characters), px. */
export const LABEL_GAP = 58;

export interface Barb {
  readonly at: Pos;
  readonly mark: Wind;
}

/** Keep the sampled vectors only for labels, which wait for launches and place names. */
export function drawBarbs(stage: Stage, sheet: 'lines' | 'top', style: MapStyle): readonly Barb[] | undefined {
  const wind = windNow(stage);
  if (!wind) return;
  const c = stage.sheet(sheet);
  const isSouth = latLon([stage.view.x, stage.view.y]).lat < 0;
  const look = { stroke: style.barb, half: format().halfFeather, isSouth };
  const labels: Barb[] | undefined = S.map.speeds ? [] : undefined;
  spread(stage.bounds(10), 1 / stage.view.k, labels ? LABEL_GAP : GAP, (x, y) => {
    const blow = wind(x, y);
    if (!blow) return;
    const mark = polar(...blow);
    if (!Number.isFinite(mark.speed)) return;
    const at = stage.at(x, y);
    drawBarb(c, at, mark, look);
    labels?.push({ at, mark });
  });
  return labels;
}
