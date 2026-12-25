/** What the host supplies for the 3D view. */
import type { Box, Pos } from '@av/pilot';
import type { Corners } from './flat.ts';
import type { Axes, Vec3 } from './gl.ts';
import type { Sun, World } from './world.ts';

/** The subject, and the camera for it: distance in km, compass direction (null keeps the current one), and pitch. */
export interface Subject {
  /** A new key moves the camera. */
  readonly id: string;
  readonly at: Pos;
  readonly far: number;
  readonly along: number | null;
  readonly pitch: number;
  readonly up?: number;
}
export interface Moment {
  readonly sun: Sun;
  /** 0 clear, 1 overcast. */
  readonly overcast: number;
  readonly night: boolean;
  readonly isRaining: boolean;
  readonly inversion: { readonly at: number; readonly strength: number } | null;
  readonly deck: { readonly base: number; readonly top: number; readonly cover: number } | null;
  /** Base of a thunderstorm over the subject, m. */
  readonly storm: number | null;
  /** Strength of the lines on the slopes: top of the lift, cloud base, freezing level. */
  readonly lines: Vec3;
  heights(x: number, y: number): readonly [top: number, base: number, freeze: number];
}
/** A cloud. Kinds 0 to 3 are small, 4 is a tower. */
export interface Puff {
  readonly at: Pos;
  readonly z: number;
  readonly wide: number;
  readonly kind: 0 | 1 | 2 | 3 | 4;
  readonly strength: number;
}
export interface FrameContext {
  readonly world: World;
  readonly axes: Axes;
  readonly eye: Vec3;
  /** Distance to the subject, km. Lines get thicker with it. */
  readonly zoom: number;
  readonly isFromLaunch: boolean;
  /** Seconds since the last frame, 0 with reduced motion. */
  readonly dt: number;
  readonly w: number;
  readonly h: number;
  /** Position on the screen and distance; null outside of the picture. */
  toScreen(point: Vec3): Vec3 | null;
  /** Hidden by a ridge. */
  isHidden(point: Vec3): boolean;
}
export interface ReliefScene {
  /** Keys of the picture of the land and of the light. They change with their content. */
  readonly look: readonly unknown[];
  readonly light: readonly unknown[];
  readonly t: number;
  /** The land is a satellite picture, which includes light. */
  readonly photo: boolean;
  readonly moment: Moment;
  readonly puffs: readonly Puff[];
  /** The camera on launch, or null for the view from outside. */
  readonly launchView: { readonly at: Pos; readonly z: number } | null;
  paint(box: Box, size: number): TexImageSource;
  /** Flat shapes, hidden by the land or drawn over it. `moves` requests another frame. */
  build(context: FrameContext): { readonly flat: Corners; readonly free: Corners; readonly moves: boolean };
  drawLabels(context: FrameContext): void;
}
