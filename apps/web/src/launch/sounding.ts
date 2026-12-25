/** Sounding: a cut through the sky at the orange line, on the same height scale as the day, with the wind beside it. */
import type { Spot } from '@av/pilot';
import { liftInk, paintColumn, type Air } from '@av/sky';
import { f } from '@av/sky/math';
import { escapeText, iconAt } from '@av/ui';
import { isDark, S } from '../core/state.ts';
import { heightText, U } from '../core/world.ts';
import { GUTTER } from '../paint/chart.ts';
import { windBetween } from '../paint/moment.ts';
import { airOf } from '../paint/place.ts';
import { axisButton, emptySky, paperOf, windHeights } from '../paint/sky/index.ts';
import { SKY_LOW, text } from '../paint/text.ts';
import { windChip } from '../paint/windchip.ts';
import { wing } from '../paint/wing.ts';

/** Room for the wind on the right. */
const WINDS = 62;
/** Launch wind is read this far above the ground, m. */
const OVER_LAUNCH_M = 30;

/** The wing on top of the lift, with its height on the side that has room. */
function topArt(spot: Spot, { top, climb }: NonNullable<Air['lift']>, x: number, y: number, isRight: boolean): string {
  const [dx, align] = isRight ? [-22, 'end' as const] : [22, 'start' as const];
  const style = { size: 15.5, weight: 800, color: liftInk(climb, isDark()), halo: SKY_LOW };
  return `<g transform="translate(${f(x)} ${f(y - 6)})">${wing(1.25)}</g>${text(x + dx, y + 2, heightText(top, spot), { ...style, align })}`;
}
/** No lift yet: how warm the ground has to get. */
const triggerArt = (celsius: number, h: number): string =>
  iconAt('thermo', GUTTER + 12, h - 31, 17, '#fff', 2.4) +
  text(GUTTER + 32, h - 17, U().degrees(celsius), { size: 15, weight: 800, color: '#fff' }) +
  `<rect x="${GUTTER + 8}" y="${h - 36}" width="64" height="28" fill="#fff" fill-opacity="0" data-hold="Thermals reach launch when it is this warm in the valley"/>`;

export function sounding(spot: Spot, w: number, h: number): string {
  const air = airOf(spot, S.t);
  const paper = paperOf(spot, w, h);
  const { y, scale } = paper;
  const { behind, before } = emptySky(paper, S.t, 'sounding');
  const right = w - WINDS;
  const { lo, hi } = scale;
  const { art, bubble, trigger } = paintColumn(air, spot.alt, {
    id: 'sounding',
    x0: GUTTER + 4,
    x1: right,
    y,
    lo,
    hi,
    degrees: U().degrees
  });
  const winds = [...windHeights(paper), ...(scale.flat ? [] : [spot.alt])].map(z => {
    const at = y(z);
    const wind = windBetween(spot, z === spot.alt ? z + OVER_LAUNCH_M : z, S.t);
    return wind && at >= 10 && at <= h - 14 ? windChip(w, at, -1, wind) : '';
  });
  const top =
    bubble !== null && air.lift
      ? topArt(spot, air.lift, bubble, y(Math.min(hi, air.lift.top)), bubble > (GUTTER + right) / 2)
      : '';
  return (
    `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Sounding for ${escapeText(spot.name)}: temperature red, dew point blue, rising air goes straight up">` +
    `${behind}${art}${before}${top}${trigger === null ? '' : triggerArt(trigger, h)}${winds.join('')}${axisButton(paper, GUTTER)}</svg>`
  );
}
