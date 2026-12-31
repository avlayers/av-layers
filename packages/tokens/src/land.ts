/** The styles of the land: colours by height, and colours of water, roads, borders and hill shading. A new style is a new entry here. */
import { fade } from './color.ts';
import { paint } from './palette.ts';

/** Colours at heights in metres above sea level, blended in between. */
type HeightRamp = readonly (readonly [height: number, color: string])[];

export interface LandTheme {
  /** The pages of the app with it. */
  readonly pages: 'light' | 'dark';
  /** Names and lines on it are light. */
  readonly isDark: boolean;
  /** Satellite pictures cover the colours of its heights. */
  readonly photo?: true;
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
  pages: 'light',
  isDark: false,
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
/** In the order of the picker. */
const LANDS = {
  stone,
  slate: {
    pages: 'dark',
    isDark: true,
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
  chart: {
    ...stone,
    heights: [
      [500, '#e6e7d4'],
      [900, '#ece6d8'],
      [1500, '#e6dccb'],
      [2200, '#dfd0bc'],
      [3200, '#d8c5ae'],
      [3800, '#e2d8ca']
    ],
    back: '#eceae2',
    water: '#9ec2d8',
    roadEdge: '#a89e8e',
    shadow: '#5b5346',
    highlight: '#fffdf7',
    accent: '#695f50',
    swatch: '#ece0c8'
  },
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
  sat: {
    pages: 'light',
    isDark: true,
    photo: true,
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
} as const satisfies Readonly<Record<string, LandTheme>>;
export type LandName = keyof typeof LANDS;
export const land: Readonly<Record<LandName, LandTheme>> = LANDS;
export const landNames = Object.keys(land) as readonly LandName[];
const inOneColour = (own: LandTheme, color: string): LandTheme => ({
  ...own,
  heights: [
    [0, color],
    [1, color]
  ],
  back: color
});
/** The styles below a layer: bright and in one colour, so the colours over it are those of the legend. Satellite pictures stay. */
export const landUnderLayer: Readonly<Record<LandName, LandTheme>> = {
  stone: inOneColour(stone, paint['under-layer']),
  slate: inOneColour(stone, '#dde3e8'),
  chart: inOneColour(LANDS.chart, '#f5ecda'),
  classic: inOneColour(LANDS.classic, '#eef3e4'),
  sat: LANDS.sat
};
/** The style at the start, and of drawings that have no pictures. */
export const plainLand: LandName = 'stone';
