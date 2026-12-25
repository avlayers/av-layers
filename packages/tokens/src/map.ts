/**
 * What is drawn on the canvases of the map and in the 3D view, where no stylesheet reaches: colours, widths in px and fonts.
 * `light` stands on pale land, `dark` on dark land, satellite pictures and coloured layers.
 */
import { fontFamily, typeScale, weights, type TypeSize } from './sizes.ts';
import { light } from './theme.ts';

/** A line with a wider one under it, so it reads on any ground. */
export interface Stroke {
  readonly color: string;
  readonly width: number;
  readonly halo: string;
  readonly haloWidth: number;
}
/** Text with a halo. */
export interface Lettering {
  readonly font: string;
  readonly color: string;
  readonly halo: string;
  readonly haloWidth: number;
}
const font = (weight: keyof typeof weights, size: TypeSize): string =>
  `${weights[weight]} ${typeScale[size]}px ${fontFamily}`;

/** Halos on pale and on dark land. */
const PALE = 'rgb(255 255 255 / .87)';
const DEEP = 'rgb(11 24 38 / .75)';
/** Lines on a coloured layer need less of an edge. */
const DEEP_SOFT = 'rgb(21 48 79 / .6)';

const wind = (color: string, halo: string) => ({
  barb: { color, width: 1.6, halo, haloWidth: 4 },
  arrow: { color, width: 2.1, halo, haloWidth: 4.6 }
});
/** Wind trails, and thinner ones behind barbs or numbers. */
const trails = (color: string, edge: string) => ({
  alone: { color, edge, width: 1.7, edgeWidth: 3.3 },
  behind: { color, edge, width: 1.3, edgeWidth: 2.9 }
});
const lettering = (color: string, halo: string, summit: string) => ({
  /** Names by rank: city, town, village and hamlet, summits. */
  city: { font: font('strong', 'lg'), color, halo, haloWidth: 3.6 },
  town: { font: font('text', 'md'), color, halo, haloWidth: 3.6 },
  village: { font: font('body', 'sm'), color, halo, haloWidth: 3.6 },
  summit: { font: font('body', 'sm'), color: summit, halo, haloWidth: 3.6 }
});
const isobar = (color: string, ground: string) => ({
  isobar: { color, width: 1.6 },
  isobarNumber: { font: font('strong', 'xs'), color, halo: ground, haloWidth: 5 }
});

export const mapStyle = {
  light: {
    ...wind(light.outline, PALE),
    flow: trails('rgb(21 48 79 / .86)', 'rgb(255 255 255 / .7)'),
    names: lettering('#43566a', PALE, '#5b5148'),
    number: { font: font('strong', 'xs'), color: light.outline, halo: PALE, haloWidth: 3.4 },
    ...isobar('#33475c', '#eff1ea'),
    shade: '#41536a'
  },
  dark: {
    ...wind(light['on-strong'], DEEP_SOFT),
    flow: trails(light['on-strong'], 'rgb(21 48 79 / .42)'),
    names: lettering('#c9d6e3', DEEP, '#afc0d1'),
    number: { font: font('strong', 'xs'), color: light['on-strong'], halo: DEEP, haloWidth: 3.4 },
    ...isobar('#dce6f0', '#1b2b3c'),
    shade: '#0b1826'
  }
} as const;
export type MapStyle = (typeof mapStyle)['light' | 'dark'];

/** Fonts that names and values beside marks are measured with. They match the marks' stylesheet. */
export const markFonts = {
  name: font('strong', 'md'),
  value: font('strong', 'sm'),
  label: font('strong', 'md')
} as const;

/** The same on every ground. */
export const drawn = {
  halo: light['on-strong'],
  /** The coloured layer. A scale can set its own. */
  layer: { opacity: 0.8 },
  verdict: { ok: light.plan, care: light.care, no: light.no, unknown: '#8494a8' },
  cloud: { fill: 'rgb(255 255 255 / .96)', edge: '#8fa3b8', width: 1.3, shadow: 'rgb(21 48 79 / .16)' },
  rain: {
    near: { color: '#1f62a8', width: 2, halo: 'rgb(255 255 255 / .55)', haloWidth: 3.8 },
    far: { color: '#4f97d1', width: 1.7, halo: 'rgb(255 255 255 / .55)', haloWidth: 3.5 }
  },
  storm: {
    cloud: '#7c8b9c',
    severe: '#4a5768',
    edge: '#26313f',
    width: 1.4,
    bolt: light.lightning,
    dryBolt: light.paper,
    boltEdge: light.outline,
    boltWidth: 1.6
  },
  convergence: { color: light.convergence, width: 7.4, halo: 'rgb(255 255 255 / .75)', haloWidth: 12, opacity: 0.85 },
  /** Airspace by how it binds: a solid line needs a clearance, a dashed one a radio call or a look at the notices. */
  airspace: {
    ctl: { color: light.airspace, dash: [] },
    radio: { color: light.airspace, dash: [8, 6] },
    nogo: { color: light.no, dash: [] },
    danger: { color: light.no, dash: [8, 6] },
    notice: { color: light.notam, dash: [3, 6] }
  },
  /** A zone that starts low stands out, one far above stays in the background. */
  zone: {
    low: { fill: 0.15, line: 1, width: 2.2 },
    high: { fill: 0.05, line: 0.55, width: 1.6 },
    open: { fill: 0.16, width: 4 }
  },
  peak: {
    font: font('heavy', 'md'),
    ink: light.outline,
    paper: light['on-strong'],
    high: light.lightning,
    low: light.rain,
    width: 1.8
  },
  route: { width: 5.4, haloWidth: 9 },
  glide: {
    way: { color: light['plan-edge'], width: 4, halo: light['on-strong'], haloWidth: 7 },
    short: light.no,
    dash: [7, 7],
    edge: { color: light.plan, width: 2.6 },
    /** Tight spots over the ground: fill below and above the pilot's reserve. */
    tight: { below: light.care, above: light['on-strong'], rim: light.outline, width: 2.4 }
  },
  /** The reach of a glide: opacity of its colours on the map and in the 3D view, and the veil over everything out of reach. */
  reach: { opacity: 0.52, opacity3d: 0.69, veil: 'rgb(21 48 79 / .33)', veilColor: '#15304f', veilOpacity: 0.33 },
  cut: { color: light.outline, width: 3, halo: PALE, haloWidth: 7, paper: light['on-strong'], rim: 2.5 },
  frame: { color: light.plan, width: 4, corner: 8, veil: 'rgb(21 48 79 / .42)' }
} as const;

/** Lines on the slopes of the 3D view. The guide explains them in the same colours. */
export const slopeLines = { lift: '#e8591f', base: '#5c6d83', freezing: '#1f62a8' } as const;
/** Objects in the 3D view. */
export const objects3d = {
  mast: light.outline,
  halo: light['on-strong'],
  wind: { ok: light.outline, care: '#c77700', no: light.no, unknown: light.outline },
  flight: light.plan,
  rain: '#336194'
} as const;
