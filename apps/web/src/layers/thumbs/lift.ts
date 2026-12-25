/** Pictures of the layers about lift. */
import { rises } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { path, placed } from '@av/sky/svg';
import { liftStep } from '@av/tokens';
import { format, heightText } from '../../core/format.ts';
import { wing } from '../../paint/wing.ts';
import { HILL, line, NONE, type Draw } from './pieces.ts';

const FOUR = [0, 1, 2, 3] as const;
/** One arrow for each m/s. */
export const climbThumb: Draw = ({ facts }) => {
  const climb = facts?.climb ?? null;
  const count = rises(climb) ? clamp(Math.round(climb), 1, 4) : 0;
  const arrows = FOUR.map(i => {
    const d = `M20 ${f(30 - i * 6.8)}l10 -7.5 10 7.5`;
    return i < count ? line('climb', d, { lift: liftStep(climb! + 0.8) }) : path('thumb-line', d, { line: 'missing' });
  });
  const value = rises(climb) ? format().climb(climb) : '0';
  return { art: HILL + arrows.join(''), value: climb === null ? '' : value };
};
/** The height of the lift, with a wing on top. */
export const topThumb: Draw = ({ facts }, spot) => {
  const { climb = null, top = null } = facts ?? {};
  if (top === null || !rises(climb))
    return { art: HILL + placed({ x: 30, y: 29 }, wing(1.05, { faint: true })), value: NONE };
  const y = 30 - clamp((top - spot.alt + 500) / 2300) * 25;
  const lift = path('thumb-lift', `M6 36C14 ${f(y + 12)} 19 ${f(y)} 30 ${f(y)}S46 ${f(y + 12)} 54 36z`, {
    lift: liftStep(climb)
  });
  return {
    art: lift + HILL + placed({ x: 30, y: Math.max(11, y - 1) }, wing(1.05)),
    value: heightText(top, spot)
  };
};
const CORNERS = 10;
function star(x: number, isLit: boolean): string {
  const [y, r] = [7.5, 6.6];
  const points = Array.from({ length: CORNERS }, (_, i) => {
    const angle = (i * 2 * Math.PI) / CORNERS - Math.PI / 2;
    const reach = i % 2 ? r * 0.44 : r;
    return `${f(x + Math.cos(angle) * reach)} ${f(y + Math.sin(angle) * reach)}`;
  });
  return path('thumb-star', `M${points.join('L')}Z`, { lit: isLit });
}
export const starsThumb: Draw = ({ facts }) => {
  const count = Math.round(facts?.hour.stars ?? 0);
  return { art: HILL + FOUR.map(i => star(9.5 + i * 13.6, i < count)).join(''), value: '' };
};
/** Wind up a ridge. */
export const ridgeThumb: Draw = ({ facts }) => {
  const strength = clamp((facts?.wind?.speed ?? 0) / 7.2);
  const ridge = path('thumb-ground', 'M0 40V35C12 33 20 23 30 11c4-5 8-4 12 1 7 9 11 14 18 16V40z');
  return { art: ridge + line('ridge', 'M2 27C14 25 19 15 27 4.5M18.5 5.5L28 3l1.5 9.5', { strength }), value: '' };
};
export const verticalThumb: Draw = ({ facts }) => {
  const up = line('rising', 'M20 23V3M13.5 9L20 2.5l6.5 6.5', { faint: !rises(facts?.climb) });
  return { art: HILL + up + line('sinking', 'M41 2V21M34.5 15l6.5 6.5 6.5-6.5'), value: '' };
};
