/**
 * Colours, line widths in px and fonts for the canvases of the map, which cannot use stylesheets.
 * `light` is for pale land, `dark` for dark land, satellite pictures and wind over coloured layers, `classicStyle` for the classic style.
 */
import { fade } from './color.ts';
import { fontFamily, drawnScale, weights, type DrawnSize } from './sizes.ts';
import { lines, MIDNIGHT, NAVY, paint, WHITE } from './palette.ts';
import { zones, type ZoneName } from './zones.ts';

/** A line with a wider one below it, so it is visible on any ground. */
export interface Stroke {
  readonly color: string;
  readonly width: number;
  readonly halo: string;
  readonly haloWidth: number;
}
/** Diagonal lines over an area without data, or cross-hatched with a halo for XC hazards. */
export interface Hatching {
  readonly color: string;
  readonly width: number;
  readonly gap: number;
  readonly cross?: true;
  readonly halo?: string;
  readonly haloWidth?: number;
}
/** Text with a halo. */
export interface Lettering {
  readonly font: string;
  readonly color: string;
  readonly halo: string;
  readonly haloWidth: number;
}
const font = (weight: keyof typeof weights, size: DrawnSize): string =>
  `${weights[weight]} ${drawnScale[size]}px ${fontFamily}`;

/** Halos on pale and on dark land. */
const PALE = fade(WHITE, 0.87);
const DEEP = fade(MIDNIGHT, 0.75);
/** Lines on a coloured layer have a thinner edge. */
const DEEP_SOFT = fade(NAVY, 0.6);
const BLACK = '#000000';

const barb = (color: string, halo: string) => ({ color, width: 1.6, halo, haloWidth: 4 });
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

interface ZoneInk {
  readonly color: string;
  readonly dash: readonly number[];
}
function airspaceIn(look: 0 | 1): { readonly airspace: Readonly<Record<ZoneName, ZoneInk>> } {
  const inkOf = (name: ZoneName): ZoneInk => ({ color: lines[zones[name].line][look], dash: zones[name].dash });
  return {
    airspace: {
      ctl: inkOf('ctl'),
      radio: inkOf('radio'),
      nogo: inkOf('nogo'),
      danger: inkOf('danger'),
      notice: inkOf('notice')
    }
  };
}

export const mapStyle = {
  light: {
    ...airspaceIn(0),
    barb: barb(NAVY, PALE),
    flow: trails(fade(NAVY, 0.86), fade(WHITE, 0.7)),
    names: lettering('#43566a', PALE, '#5b5148'),
    number: { font: font('strong', 'xs'), color: NAVY, halo: PALE, haloWidth: 3.4 },
    ...isobar('#33475c', '#eff1ea'),
    shade: '#41536a',
    xcHazard: {
      color: fade(paint.no, 0.58),
      width: 1.15,
      gap: 20,
      cross: true,
      halo: fade(WHITE, 0.45),
      haloWidth: 2.2
    } satisfies Hatching
  },
  dark: {
    ...airspaceIn(1),
    barb: barb(WHITE, DEEP_SOFT),
    flow: trails(WHITE, fade(NAVY, 0.42)),
    names: lettering('#c9d6e3', DEEP, '#afc0d1'),
    number: { font: font('strong', 'xs'), color: WHITE, halo: DEEP, haloWidth: 3.4 },
    ...isobar('#dce6f0', '#1b2b3c'),
    shade: MIDNIGHT,
    xcHazard: {
      color: fade(lines['no-text'][1], 0.65),
      width: 1.2,
      gap: 20,
      cross: true,
      halo: fade(MIDNIGHT, 0.55),
      haloWidth: 2.4
    } satisfies Hatching
  }
} as const;
/** Of the classic style: black names on white, as on the classic soaring maps, also over a layer. */
export const classicStyle = {
  ...mapStyle.light,
  names: lettering(BLACK, fade(WHITE, 0.92), '#0a5a00'),
  ...isobar('#0f172a', WHITE)
} as const;
export type MapStyle = (typeof mapStyle)['light' | 'dark'] | typeof classicStyle;

/** Fonts for measuring names and values beside marks. They match the stylesheet of the marks. */
export const markFonts = {
  name: font('strong', 'md'),
  note: font('text', 'sm'),
  value: font('strong', 'sm'),
  label: font('strong', 'md')
} as const;

/** The same on every ground. */
export const drawn = {
  halo: WHITE,
  /** The coloured layer. A scale can set its own. */
  layer: { opacity: 0.8 },
  noData: { color: fade(paint['no-data'], 0.6), width: 1.6, gap: 8 } satisfies Hatching,
  xcCourse: { color: NAVY, width: 2.1, halo: fade(WHITE, 0.92), haloWidth: 4.6 } satisfies Stroke,
  verdict: { ok: paint.plan, care: paint.care, no: paint.no, unknown: '#8494a8' },
  cloud: { fill: fade(WHITE, 0.96), edge: '#8fa3b8', width: 1.3, shadow: fade(NAVY, 0.16) },
  rain: {
    near: { color: '#1f62a8', width: 2, halo: fade(WHITE, 0.55), haloWidth: 3.8 },
    far: { color: '#4f97d1', width: 1.7, halo: fade(WHITE, 0.55), haloWidth: 3.5 }
  },
  storm: {
    cloud: '#7c8b9c',
    severe: '#4a5768',
    edge: '#26313f',
    width: 1.4,
    bolt: paint.lightning,
    dryBolt: WHITE,
    boltEdge: NAVY,
    boltWidth: 1.6
  },
  /** A strong line is bold, on a soft glow. */
  convergence: {
    thin: { color: paint.convergence, width: 2, halo: fade(WHITE, 0.8), haloWidth: 4.5 },
    strong: { color: paint.convergence, width: 4.2, halo: WHITE, haloWidth: 8 },
    glow: { color: fade(WHITE, 0.4), width: 12, halo: fade(WHITE, 0.22), haloWidth: 20 }
  } satisfies Record<string, Stroke>,
  /** Airspace close to the ground is stronger, high airspace is weaker. On a coloured layer its borders have pale edges. */
  zone: {
    low: { fill: 0.15, line: 1, width: 2.2 },
    high: { fill: 0.05, line: 0.55, width: 1.6 },
    open: { fill: 0.16, width: 4 },
    edge: { color: fade(WHITE, 0.55), width: 1.6 }
  },
  peak: {
    font: font('heavy', 'md'),
    ink: NAVY,
    paper: WHITE,
    high: paint.lightning,
    low: paint.rain,
    width: 1.8
  },
  /** The dashes are for parts whose checks were not possible. */
  route: { width: 5.4, haloWidth: 9, dash: [1, 9] },
  glide: {
    way: { color: paint['plan-edge'], width: 4, halo: WHITE, haloWidth: 7 },
    short: paint.no,
    dash: [7, 7],
    /** The edge of the reach: thin and dark as in v1, as blue there would read as a high arrival on its colours. */
    edge: { color: fade(NAVY, 0.8), width: 1.6, halo: 'transparent', haloWidth: 0 },
    /** The lowest place on the way. */
    low: { plain: WHITE, care: paint.care, no: paint.no, rim: NAVY, width: 2.4 }
  },
  /** The range of a glide: its shadow on the land around it, and lines of height. Its colours are in arrival.ts. */
  reach: {
    shadow: { color: NAVY, opacity: 0.55, metres: 2800 },
    line: { color: fade(NAVY, 0.6), width: 1, halo: fade(WHITE, 0.35), haloWidth: 2.4 },
    number: { font: font('strong', 'xs'), color: NAVY, halo: PALE, haloWidth: 3.4 }
  },
  cut: { color: NAVY, width: 3, halo: PALE, haloWidth: 7, paper: WHITE, rim: 2.5, dot: 6.5 },
  frame: { color: paint.plan, width: 4, corner: 8, veil: fade(NAVY, 0.42) }
} as const;
