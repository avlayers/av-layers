/** The sounding of the current hour, on the same scale of heights as the day, with the wind beside it. */
import type { Spot } from '@av/pilot';
import { paintColumn, RULES, type Air } from '@av/sky';
import { drawing, placed, rect, words } from '@av/sky/svg';
import { liftStep } from '@av/tokens';
import { iconAt } from '@av/ui';
import { format, heightText } from '../core/format.ts';
import { S } from '../core/state.ts';
import { windBetween } from '../paint/moment.ts';
import { airOf } from '../paint/place.ts';
import { GUTTER } from '../paint/sheet.ts';
import { axisButton, emptySky, paperOf, windHeights } from '../paint/sky/index.ts';
import { windChip } from '../paint/windchip.ts';
import { wing } from '../paint/wing.ts';

/** Width of the column of winds, px. */
const WINDS = 62;

/** The top of the lift, with its height on the side that has room. */
function topArt(spot: Spot, { top, climb }: NonNullable<Air['lift']>, x: number, y: number, isRight: boolean): string {
  const look = { size: 'base', lift: liftStep(climb), anchor: isRight ? 'end' : undefined } as const;
  return (
    placed({ x, y: y - 6 }, wing(1.25)) + words('number', x + (isRight ? -22 : 22), y + 2, heightText(top, spot), look)
  );
}
/** The temperature in the valley from which thermals reach launch. */
const triggerArt = (celsius: number, h: number): string =>
  iconAt('thermo', GUTTER + 20, h - 22, 'sm', { on: 'ground' }) +
  words('number', GUTTER + 32, h - 17, format().degrees(celsius), { size: 'base', on: 'ground' }) +
  rect(
    'touch',
    { x: GUTTER + 8, y: h - 36, width: 64, height: 28 },
    { hold: 'Thermals reach launch once the valley is this warm' }
  );

export function sounding(spot: Spot, w: number, h: number): string {
  const air = airOf(spot, S.t);
  const paper = paperOf(spot, w, h);
  const { y, scale } = paper;
  const { behind, before } = emptySky(paper, S.t, 'sounding');
  const right = w - WINDS;
  const { lo, hi } = scale;
  const { art, thermal, trigger } = paintColumn(air, spot.alt, {
    id: 'sounding',
    x0: GUTTER + 4,
    x1: right,
    y,
    lo,
    hi,
    degrees: format().degrees
  });
  const winds = [...windHeights(paper), ...(scale.flat ? [] : [spot.alt])].map(z => {
    const at = y(z);
    const wind = windBetween(spot, z === spot.alt ? z + RULES.overLaunch : z, S.t);
    return wind && at >= 10 && at <= h - 14 ? windChip(w, at, -1, wind) : '';
  });
  const top =
    thermal !== null && air.lift
      ? topArt(spot, air.lift, thermal, y(Math.min(hi, air.lift.top)), thermal > (GUTTER + right) / 2)
      : '';
  const label = `Sounding for ${spot.name}: temperature red, dew point blue. Thermals rise straight up`;
  const parts = [behind, art, before, top, trigger === null ? '' : triggerArt(trigger, h), ...winds];
  return drawing('sky-art', { width: w, height: h, label }, parts.join('') + axisButton(paper, GUTTER));
}
