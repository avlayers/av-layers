/** What the small scenes are put together from. A scene is 60 wide and goes from 4, its top, to 44. */
import type { Spot } from '@av/pilot';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import type { Look } from '../../core/world.ts';

/** A drawing, and the number of its layer at this place: empty where it has none. */
interface Scene {
  readonly art: string;
  readonly number: string;
}
export type Draw = (look: Look, spot: Spot) => Scene;
/** Nothing rises, or there is no cloud; and nobody knows. */
export const NONE = '–';
export const UNKNOWN = '?';

export const GROUND = 'var(--wm-ground)';
export const DEEP = light.ink;
export const LIFT = '#d64654';
export const SINK = '#8a5a34';
export const QUIET = '#8796a9';
export const HILL = `<path d="M0 44V33C7 32 11 24 18 19c5-3.500 9-2 14 2 6 5 9 9 15 10.500 5 1.200 9 1 13 .5V44z" fill="${GROUND}"/>`;

/** A line with a white edge, so it stands out from any ground. */
export function edged(d: string, color: string, width: number, strength = 1): string {
  const line = `d="${d}" fill="none" stroke-linecap="round" stroke-linejoin="round"`;
  return (
    `<path ${line} stroke="#fff" stroke-width="${f(width + 2.4)}" stroke-opacity="${0.75 * strength}"/>` +
    `<path ${line} stroke="${color}" stroke-width="${f(width)}" stroke-opacity="${strength}"/>`
  );
}
