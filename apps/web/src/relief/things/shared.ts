/** What everything that stands in the 3D view is made with. */
import type { Color, Corners, Vec3 } from '@av/map/relief';
import type { Verdict } from '@av/pilot';
import { KMH } from '@av/sky/math';
import { light, rgb } from '@av/tokens';

/** Something on the mast or a stem that gets a number. */
export interface HeightMark {
  readonly kind: 'top' | 'base' | 'freeze' | 'wind' | 'cap' | 'gale';
  readonly at: Vec3;
  /** Height above the sea, m. */
  readonly z: number;
  /** Wind: its speed, what the call says of it, and a point downwind. */
  readonly speed?: number;
  readonly gust?: number | null;
  readonly verdict?: Verdict;
  readonly tip?: Vec3;
  /** The climb that reaches this height, m/s. */
  readonly climb?: number;
  /** The launch it belongs to. */
  readonly id?: string;
}
export interface Things {
  /** Behind the land where the land is in front, and over everything. */
  readonly flat: Corners;
  readonly free: Corners;
  readonly marks: HeightMark[];
  /** Something moves by itself: draw again right away. */
  moves: boolean;
}

/** `#1d5bd6` or `rgb(29, 91, 214)`, as shares of 1. */
export function shade(color: string): Color {
  const [red = 0, green = 0, blue = 0] = color.startsWith('#') ? rgb(color) : (color.match(/\d+/g) ?? []).map(Number);
  return [red / 255, green / 255, blue / 255];
}
export const INK = shade(light.ink);
export const PLAN = shade(light.plan);
const WIND_INKS: Readonly<Partial<Record<Verdict, Color>>> = { care: [0.78, 0.47, 0], no: shade(light.no) };
export const windInk = (verdict: Verdict): Color => WIND_INKS[verdict] ?? INK;
/** Weaker wind has no arrow, m/s. */
export const CALM = 2 / KMH;
