/** What the objects of the 3D view have in common. */
import type { Color, Corners, Vec3 } from '@av/map/relief';
import type { Verdict } from '@av/pilot';
import { KMH } from '@av/sky/math';
import { objects3d, rgb } from '@av/tokens';

/** A height with a label. */
export interface HeightMark {
  readonly kind: 'top' | 'base' | 'freeze' | 'wind' | 'cap' | 'launch';
  readonly at: Vec3;
  /** Height above the sea, m. */
  readonly z: number;
  /** Of a wind: its speed, m/s, its verdict, and a point downwind. */
  readonly speed?: number;
  readonly gust?: number | null;
  readonly verdict?: Verdict;
  readonly tip?: Vec3;
  /** Of a lift: its climb rate, m/s. */
  readonly climb?: number;
  /** Of a launch. */
  readonly id?: string;
}
export interface SceneObjects {
  /** Hidden behind the land. */
  readonly flat: Corners;
  /** Drawn over the land. */
  readonly free: Corners;
  readonly marks: HeightMark[];
  /** Needs another frame at once. */
  moves: boolean;
}

/** `#rrggbb` as shares of 1. */
function shade(hex: string): Color {
  const [red, green, blue] = rgb(hex);
  return [red / 255, green / 255, blue / 255];
}
/** A look from @av/tokens with its colour for WebGL. */
export const inked = <T extends { readonly color: string }>(look: T) => ({ ...look, color: shade(look.color) });
const WIND_HALO = shade(objects3d.wind.halo);
export const windInk = (verdict: Verdict) => ({ color: shade(objects3d.wind[verdict]), halo: WIND_HALO });
/** Weaker wind has no arrow, m/s. */
export const CALM = 2 / KMH;
