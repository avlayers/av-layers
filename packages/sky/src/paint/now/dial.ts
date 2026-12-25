/** Instruments every pilot reads without a key: the windsock, and which wind a launch works in. */
import { INK } from '../../ink.ts';
import { clamp, f, KMH } from '../../math.ts';
import { LINE } from '../../shapes/index.ts';

/** Windsock: hangs when calm, stands out in wind. */
export function sock(x: number, y: number, speed: number, dir: 1 | -1, size = 1, live = false): string {
  const droop = 82 - 74 * clamp((speed * KMH - 4) / 22);
  return `<g transform="translate(${f(x)} ${f(y)}) scale(${f(dir * size)} ${f(size)}) rotate(${f(droop)})"><path d="M1.5 -4.5l19 2.3v4.4l-19 2.3z" fill="${live ? INK.ink : INK.time}"/><path d="M8 -3.7v7.4M14 -3v6" stroke="${INK.white}" stroke-width="2"/></g>`;
}

const DEGREES = 57.29578;
/** Small compass: green where the launch works, arrow where the wind goes. */
export function rose(
  sectors: readonly number[],
  wind: { readonly speed: number; readonly from: number } | null,
  cx: number,
  cy: number,
  r: number,
  night: boolean,
  guessed = false
): string {
  const rim = (angle: number) => `${f(cx + Math.sin(angle / DEGREES) * r)} ${f(cy - Math.cos(angle / DEGREES) * r)}`;
  const ink = night ? INK.white : INK.ink;
  const face = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${night ? 'rgba(11,24,38,.45)' : INK.paper}" fill-opacity=".85"/>`;
  const works = sectors.map((rating, i) =>
    rating
      ? `<path d="M${rim(i * 45 - 20)}A${r} ${r} 0 0 1 ${rim(i * 45 + 20)}" fill="none" stroke="${night ? INK.okNight : INK.ok}" stroke-width="4.5" stroke-opacity="${rating === 2 ? 1 : 0.38}"${guessed ? ' stroke-dasharray="2.5 2.5"' : ''}/>`
      : ''
  );
  return `${face}${works.join('')}${needle(wind, cx, cy, r, ink)}`;
}
/** An arrow with the wind, a ring when it is calm, a cross when nobody knows. */
function needle(
  wind: { readonly speed: number; readonly from: number } | null,
  cx: number,
  cy: number,
  r: number,
  ink: string
): string {
  if (!wind)
    return `<path d="M${cx - 4} ${cy - 4}l8 8m0 -8l-8 8" ${LINE} stroke="${ink}" stroke-width="2" stroke-opacity=".5"/>`;
  if (wind.speed < 0.85)
    return `<circle cx="${cx}" cy="${cy}" r="3.5" fill="none" stroke="${ink}" stroke-width="2.2"/>`;
  return `<g transform="translate(${cx} ${cy}) rotate(${Math.round(wind.from + 180)})"><path d="M0 ${r - 8}V${8 - r}M-5.5 ${14 - r}L0 ${7.5 - r} 5.5 ${14 - r}" ${LINE} stroke="${ink}" stroke-width="2.5"/></g>`;
}
