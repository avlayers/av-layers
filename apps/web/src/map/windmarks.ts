/** Barbs or arrows on an even grid over the map. */
import { arrow, barb, spread, type MarkInk, type Stage } from '@av/map';
import { latLon } from '@av/pilot';
import { polar } from '@av/sky/math';
import { light } from '@av/tokens';
import { S } from '../core/state.ts';
import { U } from '../core/world.ts';
import { windNow } from './fields.ts';
import { shownLayer } from './layers.ts';

/** Pixels between two marks, for barbs and for numbers alike. */
export const GAP = 46;
const DARK: MarkInk = { line: light.ink, halo: 'rgba(255,255,255,.85)' };
const PALE: MarkInk = { line: '#fff', halo: 'rgba(21,48,79,.62)' };

export function drawWindMarks(stage: Stage, c: CanvasRenderingContext2D, isDark: boolean): void {
  const wind = S.map.wind && S.map.marks ? windNow() : null;
  if (!wind) return;
  const ink = isDark || shownLayer() !== null ? PALE : DARK;
  /* the feathers of a barb change sides at the equator */
  const isSouth = latLon([stage.view.x, stage.view.y]).lat < 0;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  spread(stage.bounds(10), 1 / stage.view.k, GAP, (x, y) => {
    const blow = wind(x, y);
    if (!blow) return;
    const [px, py] = stage.at(x, y);
    const [east, north] = blow;
    const { speed, from } = polar(east, north);
    if (S.map.mark === 'arrow') arrow(c, px, py, east, north, ink);
    else barb(c, px, py, U().barb(speed), from, ink, isSouth);
  });
}
