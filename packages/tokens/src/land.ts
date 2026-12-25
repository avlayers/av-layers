/** The five looks of the land: colours by height, and colours of water, roads, borders and hill shading. */
import { fade } from './color.ts';

export type LandName = 'stone' | 'classic' | 'chart' | 'slate' | 'sat';
/** Colours at heights in metres above sea level, blended in between. */
type HeightRamp = readonly (readonly [height: number, color: string])[];

export interface LandTheme {
  readonly heights: HeightRamp;
  readonly back: string;
  readonly water: string;
  readonly shore: string;
  readonly river: string;
  readonly road: string;
  readonly roadEdge: string;
  readonly border: string;
  readonly aerialway: string;
  readonly shadow: string;
  readonly highlight: string;
  readonly accent: string;
  /** Strength of the hill shading, 0 to 1. */
  readonly shading: number;
  /** Swatch in the picker. */
  readonly swatch: string;
}

const STONE_HEIGHTS: HeightRamp = [
  [500, '#c6daaa'],
  [850, '#c3d6a9'],
  [1300, '#ccd9b4'],
  [1750, '#d8dac0'],
  [2150, '#ddd6c6'],
  [2600, '#e2ddd5'],
  [3000, '#f6f6f6'],
  [3300, '#ffffff']
];
const SLATE_HEIGHTS: HeightRamp = [
  [500, '#26384a'],
  [1300, '#2f4458'],
  [2100, '#3d5469'],
  [2900, '#5a7186'],
  [3300, '#7d93a6']
];
const stone: LandTheme = {
  heights: STONE_HEIGHTS,
  back: '#e3e7df',
  water: '#a9cbe0',
  shore: '#7fafcb',
  river: '#9bc2da',
  road: '#ffffff',
  roadEdge: '#c3bdb2',
  border: '#8e8197',
  aerialway: '#5d6b7b',
  shadow: '#3f4a5a',
  highlight: '#ffffff',
  accent: '#6d6a5a',
  shading: 0.42,
  swatch: '#dce3d6'
};
export const land: Readonly<Record<LandName, LandTheme>> = {
  stone,
  classic: {
    ...stone,
    heights: [
      [500, '#cfe3be'],
      [900, '#e9ebc0'],
      [1400, '#f0dda8'],
      [2000, '#e2be8c'],
      [2600, '#d8b49e'],
      [3300, '#f7f4f2']
    ],
    shading: 0.5,
    swatch: '#c3d69b'
  },
  chart: { ...stone, back: '#eceae2', shading: 0.36, swatch: '#f1e6c4' },
  slate: {
    heights: SLATE_HEIGHTS,
    back: '#1b2b3c',
    water: '#16344e',
    shore: '#16344e',
    river: '#26506f',
    road: '#5a6f86',
    roadEdge: '#0f1d2c',
    border: '#9db0c4',
    aerialway: '#c9d6e3',
    shadow: '#0b1826',
    highlight: '#8fa3b5',
    accent: '#0b1826',
    shading: 0.55,
    swatch: '#2b3f55'
  },
  sat: {
    heights: SLATE_HEIGHTS,
    back: '#1b2b3c',
    water: '#2c4f66',
    shore: '#2c4f66',
    river: '#53809b',
    road: '#d8d2be',
    roadEdge: fade('#141c14', 0.5),
    border: '#c9d6e3',
    aerialway: '#c9d6e3',
    shadow: '#0b1826',
    highlight: '#ffffff',
    accent: '#0b1826',
    shading: 0.18,
    swatch: '#45563a'
  }
};
