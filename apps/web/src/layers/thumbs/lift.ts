/** Pictures of the layers about lift. */
import { rises } from '@av/air';
import { clamp, f, RAD } from '@av/air/math';
import { path, placed } from '@av/sky/svg';
import { liftArrows, liftStep } from '@av/tokens';
import { wing } from '../../paint/wing.ts';
import { HILL, line, type Draw } from './pieces.ts';

const FOUR = [0, 1, 2, 3] as const;
export const climbThumb: Draw = ({ facts }) => {
  const climb = facts?.climb ?? null;
  const count = rises(climb) ? liftArrows(climb, FOUR.length) : 0;
  const arrows = FOUR.map(i => {
    const d = `M20 ${f(30 - i * 6.8)}l10 -7.5 10 7.5`;
    return i < count ? line('climb', d, { lift: liftStep(climb!) }) : path('thumb-line', d, { line: 'missing' });
  });
  return HILL + arrows.join('');
};
/** The height of the lift, with a wing on top. */
export const topThumb: Draw = ({ facts }, spot) => {
  const { climb = null, top = null } = facts ?? {};
  if (top === null || !rises(climb)) return HILL + placed({ x: 30, y: 29 }, wing(1.05, { faint: true }));
  const y = 30 - clamp((top - spot.alt + 500) / 2300) * 25;
  const lift = path('thumb-lift', `M6 36C14 ${f(y + 12)} 19 ${f(y)} 30 ${f(y)}S46 ${f(y + 12)} 54 36z`, {
    lift: liftStep(climb)
  });
  return lift + HILL + placed({ x: 30, y: Math.max(11, y - 1) }, wing(1.05));
};
/** Wind onto a slope of the strongest arrow, m/s. */
const STRONG = 7;
const CORNERS = 10;
const STARS = [0, 1, 2, 3, 4] as const;
function star(x: number, isLit: boolean): string {
  const [y, r] = [7, 5.6];
  const points = Array.from({ length: CORNERS }, (_, i) => {
    const angle = (i * 2 * Math.PI) / CORNERS - Math.PI / 2;
    const reach = i % 2 ? r * 0.44 : r;
    return `${f(x + Math.cos(angle) * reach)} ${f(y + Math.sin(angle) * reach)}`;
  });
  return path('thumb-star', `M${points.join('L')}Z`, { lit: isLit });
}
export const starsThumb: Draw = ({ facts }) => {
  const count = Math.floor(facts?.hour.stars ?? 0);
  return HILL + STARS.map(i => star(7.6 + i * 11.2, i < count)).join('');
};
/** Wind up a ridge: the part of it that blows onto the slope. */
export const ridgeThumb: Draw = ({ facts }, { faces }) => {
  const wind = facts?.wind;
  const onto = wind && faces !== null ? wind.speed * Math.cos((wind.from - faces) * RAD) : 0;
  const strength = clamp(onto / STRONG);
  const ridge = path('thumb-ground', 'M0 40V35C12 33 20 23 30 11c4-5 8-4 12 1 7 9 11 14 18 16V40z');
  return ridge + line('ridge', 'M2 27C14 25 19 15 27 4.5M18.5 5.5L28 3l1.5 9.5', { strength });
};
export const verticalThumb: Draw = ({ facts }) => {
  const up = line('rising', 'M20 23V3M13.5 9L20 2.5l6.5 6.5', { faint: !rises(facts?.climb) });
  return HILL + up + line('sinking', 'M41 2V21M34.5 15l6.5 6.5 6.5-6.5');
};
export const xcThumb: Draw = ({ facts }) => {
  const faint = !rises(facts?.climb);
  return HILL + line('xc', 'M14 27L30 8L46 27Z', { faint });
};
