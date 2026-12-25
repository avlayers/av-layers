/** How strong it rises, how high it goes, and where. */
import { liftTone, RULES } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import { starsOf } from '../../core/stars.ts';
import { heightText, U } from '../../core/world.ts';
import { wing } from '../../paint/wing.ts';
import { DEEP, edged, GROUND, HILL, LIFT, NONE, QUIET, SINK, type Draw } from './pieces.ts';

const FOUR = [0, 1, 2, 3] as const;
/** Chevrons over the hill, one for each m/s. */
export const climbScene: Draw = ({ facts }) => {
  const climb = facts?.climb ?? null;
  const rises = climb !== null && climb >= RULES.climbMin;
  const count = rises ? clamp(Math.round(climb), 1, 4) : 0;
  const chevrons = FOUR.map(i => {
    const d = `M20 ${f(32 - i * 7.2)}l10 -7.500 10 7.500`;
    return i < count ? edged(d, liftTone(climb! + 0.8), 4) : edged(d, QUIET, 1.4, 0.28);
  });
  const number = rises ? U().climb(climb) : '0';
  return { art: HILL + chevrons.join(''), number: climb === null ? '' : number };
};
/** Lift as a hill of its own, with a wing on top. */
export const topScene: Draw = ({ facts }, spot) => {
  const { climb = null, top = null } = facts ?? {};
  if (top === null || climb === null || climb < RULES.climbMin)
    return { art: `${HILL}<g transform="translate(30 33)">${wing(1.05, '#c9d3dd')}</g>`, number: NONE };
  const y = 34 - clamp((top - spot.alt + 500) / 2300) * 25;
  const lift = `<path d="M6 40C14 ${f(y + 12)} 19 ${f(y)} 30 ${f(y)}S46 ${f(y + 12)} 54 40z" fill="${liftTone(climb)}"/>`;
  const glider = `<g transform="translate(30 ${f(Math.max(11, y - 1))})">${wing(1.05, light.time)}</g>`;
  return { art: lift + HILL + glider, number: heightText(top, spot) };
};
const CORNERS = 10;
function star(x: number, isLit: boolean): string {
  const [y, r] = [11.5, 6.6];
  const points = Array.from({ length: CORNERS }, (_, i) => {
    const angle = (i * 2 * Math.PI) / CORNERS - Math.PI / 2;
    const reach = i % 2 ? r * 0.44 : r;
    return `${f(x + Math.cos(angle) * reach)} ${f(y + Math.sin(angle) * reach)}`;
  });
  const look = isLit ? `fill="#ffd54a" stroke="${DEEP}"` : 'fill="#fff" fill-opacity="0.55" stroke="#9fb2c6"';
  return `<path d="M${points.join('L')}Z" ${look} stroke-width="1" stroke-linejoin="round"/>`;
}
export const starsScene: Draw = (look, spot) => {
  const count = starsOf(look, spot);
  return { art: HILL + FOUR.map(i => star(9.5 + i * 13.6, i < count)).join(''), number: '' };
};
/** Wind up a ridge: the stronger it blows, the bolder. */
export const ridgeScene: Draw = ({ facts }) => {
  const strength = clamp((facts?.wind?.speed ?? 0) / 7.2);
  const ridge = `<path d="M0 44V39C12 37 20 27 30 15c4-5 8-4 12 1 7 9 11 14 18 16V44z" fill="${GROUND}"/>`;
  const arrow = 'M2 31C14 29 19 19 27 8.500M18.500 9.500L28 7l1.500 9.500';
  return { art: ridge + edged(arrow, LIFT, 1.8 + 2.2 * strength, 0.35 + 0.65 * strength), number: '' };
};
export const verticalScene: Draw = ({ facts }) => {
  const rises = (facts?.climb ?? 0) >= RULES.climbMin;
  const up = edged('M20 27V7M13.500 13L20 6.500l6.500 6.500', LIFT, 3.8, rises ? 1 : 0.35);
  return { art: HILL + up + edged('M41 6V25M34.500 19l6.500 6.500 6.500-6.500', SINK, 3.8), number: '' };
};
