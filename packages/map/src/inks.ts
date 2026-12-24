/** Colours of water, roads, borders and shade in each look of the land. */
import type { GroundLook } from './stage.ts';

export interface Inks {
  readonly back: string;
  readonly water: string;
  readonly shore: string;
  readonly river: string;
  readonly road: string;
  readonly edge: string;
  readonly border: string;
  readonly lift: string;
  readonly shadow: string;
  readonly light: string;
  readonly accent: string;
  readonly strength: number;
}
const PALE: Inks = {
  back: '#e3e7df',
  water: '#a9cbe0',
  shore: '#7fafcb',
  river: '#9bc2da',
  road: '#ffffff',
  edge: '#c3bdb2',
  border: '#8e8197',
  lift: '#5d6b7b',
  shadow: '#3f4a5a',
  light: '#ffffff',
  accent: '#6d6a5a',
  strength: 0.42
};
export const INKS: Readonly<Record<GroundLook, Inks>> = {
  stone: PALE,
  classic: { ...PALE, strength: 0.5 },
  chart: { ...PALE, back: '#eceae2', strength: 0.36 },
  slate: {
    back: '#1b2b3c',
    water: '#16344e',
    shore: '#16344e',
    river: '#26506f',
    road: '#5a6f86',
    edge: '#0f1d2c',
    border: '#9db0c4',
    lift: '#c9d6e3',
    shadow: '#0b1826',
    light: '#8fa3b5',
    accent: '#0b1826',
    strength: 0.55
  },
  sat: {
    back: '#1b2b3c',
    water: '#2c4f66',
    shore: '#2c4f66',
    river: '#53809b',
    road: '#d8d2be',
    edge: 'rgba(20,28,20,.5)',
    border: '#c9d6e3',
    lift: '#c9d6e3',
    shadow: '#0b1826',
    light: '#ffffff',
    accent: '#0b1826',
    strength: 0.18
  }
};
