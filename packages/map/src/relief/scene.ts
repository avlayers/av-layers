/** What the host shows in the view from the side. */
import type { Box, Pos } from '@av/pilot';
import type { Corners } from './flat.ts';
import type { Axes, Vec3 } from './gl.ts';
import type { Sun, World } from './world.ts';

/** What the picture is about, and where the camera goes for it: kilometres away, along a compass direction (null: as before), and how steep. */
export interface Subject {
  /** The camera starts over when this changes. */
  readonly id: string;
  readonly at: Pos;
  readonly far: number;
  readonly along: number | null;
  readonly pitch: number;
  readonly up?: number;
}
export interface Moment {
  readonly sun: Sun;
  /** 0 a clear sky, 1 a grey one. */
  readonly dull: number;
  readonly night: boolean;
  readonly wet: boolean;
  readonly lid: { readonly at: number; readonly strength: number } | null;
  readonly deck: { readonly base: number; readonly top: number; readonly cover: number } | null;
  /** Base of a thunderstorm over the middle, m. */
  readonly storm: number | null;
  /** How strongly the lines show on the slopes: top of the lift, cloud base, freezing height. */
  readonly lines: Vec3;
  heights(x: number, y: number): readonly [top: number, base: number, freeze: number];
}
/** One cloud: kinds 0 to 3 are small, 4 is a tower. */
export interface Puff {
  readonly at: Pos;
  readonly z: number;
  readonly wide: number;
  readonly kind: 0 | 1 | 2 | 3 | 4;
  readonly strength: number;
}
export interface Kit {
  readonly world: World;
  readonly axes: Axes;
  readonly eye: Vec3;
  /** Kilometres to what the picture is about: lines get thicker with it. */
  readonly zoom: number;
  readonly standing: boolean;
  /** Seconds since the last frame, 0 for people who ask for less motion. */
  readonly dt: number;
  readonly w: number;
  readonly h: number;
  /** On the screen, and how far away; null outside the picture. */
  screen(point: Vec3): Vec3 | null;
  /** Out of sight behind a ridge. */
  hidden(point: Vec3): boolean;
}
export interface ReliefScene {
  /** What the picture of the land is made from, and what the light of the hour is: a new one when a part of it is another one. */
  readonly look: readonly unknown[];
  readonly light: readonly unknown[];
  readonly t: number;
  /** The land is a photo, which brings its own light. */
  readonly photo: boolean;
  readonly moment: Moment;
  readonly puffs: readonly Puff[];
  /** The eye on launch, or null for the view from outside. */
  readonly stand: { readonly at: Pos; readonly z: number } | null;
  paint(box: Box, size: number): TexImageSource;
  /** Everything of flat colour: hidden behind the land, and drawn over it. `moves`: draw again right away. */
  build(kit: Kit): { readonly flat: Corners; readonly free: Corners; readonly moves: boolean };
  words(kit: Kit): void;
}
