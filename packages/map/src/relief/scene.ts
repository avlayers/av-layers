/** What the host supplies for the 3D view. */
import type { Box, Pos } from '@av/pilot';
import type { CloudKind } from './clouds.ts';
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
  /** What has to be in the picture. The camera is farther away than `far` if they need it. */
  readonly places?: readonly Pos[];
}
/** A wing that the camera flies behind: its position, x, y and m above the sea, its direction, degrees, and the distance of the camera, km. */
export interface Chase {
  readonly at: Vec3;
  readonly course: number;
  readonly back: number;
}
/** Fog or a cloud layer over the whole ground, m above the sea. */
export interface Layer {
  readonly base: number;
  readonly top: number;
  /** 0 to 1. */
  readonly cover: number;
}
/** Light and weather at one moment. */
export interface Conditions {
  readonly sun: Sun;
  /** 0 clear, 1 overcast. */
  readonly overcast: number;
  /** The land has dark colours. */
  readonly isDark: boolean;
  readonly isRaining: boolean;
  readonly inversion: { readonly at: number; readonly strength: number } | null;
  /** At most `MAX_LAYERS`. */
  readonly layers: readonly Layer[];
  /** Base of a thunderstorm over the subject, m. */
  readonly storm: number | null;
  /** Strength of the lines on the slopes: top of the lift, cloud base, freezing level. */
  readonly lines: Vec3;
  /** Heights at a place, m above the sea: null for none. */
  heights(x: number, y: number): readonly [top: number | null, base: number | null, freeze: number | null];
}
export interface Puff {
  readonly at: Pos;
  readonly z: number;
  readonly wide: number;
  readonly kind: CloudKind;
  readonly strength: number;
}
export interface FrameContext {
  readonly world: World;
  readonly axes: Axes;
  readonly eye: Vec3;
  /** Distance to the subject, km. Lines get thicker with it. */
  readonly zoom: number;
  readonly isFromLaunch: boolean;
  readonly w: number;
  readonly h: number;
  /** Position on the screen and distance; null outside of the picture. */
  toScreen(point: Vec3): Vec3 | null;
  /** Hidden by a ridge. */
  isHidden(point: Vec3): boolean;
}
/** A picture over the ground that changes more often than the land: the colours of a layer. */
export interface Tint {
  /** Changes with the pictures. */
  readonly key: readonly unknown[];
  /** For the fine and for the wide square, with a side of a power of two. */
  paint(part: 'fine' | 'wide'): TexImageSource;
  /** Darkens the land like a filter; otherwise it covers it. */
  readonly multiplies: boolean;
}
export interface Shapes {
  readonly flat: Corners;
  readonly free: Corners;
}
export interface ReliefScene {
  readonly tint: Tint;
  /** Keys of the picture of the land and of the light. They change with their content. */
  readonly look: readonly unknown[];
  readonly light: readonly unknown[];
  readonly t: number;
  /** The land is a satellite picture, which includes light. */
  readonly photo: boolean;
  readonly conditions: Conditions;
  readonly puffs: readonly Puff[];
  /** The camera on launch, or null for the view from outside. */
  readonly launchView: { readonly at: Pos; readonly z: number } | null;
  readonly chase: Chase | null;
  paint(box: Box, size: number): TexImageSource;
  /** Places the labels, and makes the flat shapes, hidden by the land or drawn over it. Called for every new camera. */
  build(context: FrameContext): Shapes;
  /** Flat shapes that move by themselves, `dt` seconds after the last ones. As long as there are some, the next frame follows at once. */
  moving(context: FrameContext, dt: number): Corners;
}
