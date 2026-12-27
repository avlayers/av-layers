/** Colours, line widths and light of the 3D view, which cannot use stylesheets. */
import { light } from './theme.ts';

const { outline: NAVY, 'on-strong': WHITE } = light;

/** Lines on the slopes. The guide explains them in the same colours. */
export const slopeLines = { lift: '#e8591f', base: '#5c6d83', freezing: '#1f62a8' } as const;

/**
 * Objects over the land. The width of a line, and `end`, its width at the far end, are shares of the distance between the subject and the camera.
 * Lift without a colour has the one of its climb rate, airspace the one of its class.
 */
export const objects3d = {
  /** The winds over a launch, and the lift beside them. */
  mast: {
    halo: { color: WHITE, opacity: 0.95, width: 0.0042 },
    line: { color: NAVY, opacity: 1, width: 0.0018 },
    lift: { opacity: 0.5, width: 0.012, end: 0.02 }
  },
  wind: { ok: NAVY, care: '#c77700', no: light.no, unknown: NAVY, halo: WHITE },
  /** The lift over every launch. */
  stem: {
    halo: { color: WHITE, opacity: 0.8, width: 0.0075, end: 0.011 },
    line: { opacity: 1, width: 0.0045, end: 0.0085 }
  },
  /** A flight in the colours of the route on the map, with an area down to the ground. */
  flight: {
    halo: { color: WHITE, opacity: 0.95, width: 0.0086 },
    line: { opacity: 1, width: 0.0045 },
    area: { opacity: 0.2 }
  },
  airspace: {
    all: { edge: { opacity: 0.8, width: 0.0016 }, area: { opacity: 0.13 } },
    open: { edge: { opacity: 1, width: 0.004 }, area: { opacity: 0.18 } }
  },
  /** The side view through the airspace. */
  cut: { halo: { color: WHITE, opacity: 0.95, width: 0.0075 }, line: { color: NAVY, opacity: 1, width: 0.0038 } },
  rain: { color: '#336194', opacity: 0.34, width: 0.0011 },
  /** A streak of wind, from its pointed start. */
  streak: { color: WHITE, opacity: 0.85, width: 0, end: 0.0021 }
} as const;

/** Light as shares of red, green and blue. It multiplies the colours of the land and the clouds, so it can be more than 1. */
export const light3d = {
  sun: { high: [0.72, 0.67, 0.58], low: [1.04, 0.7, 0.4] },
  glow: { high: [1, 0.95, 0.8], low: [1, 0.62, 0.3] },
  night: { sky: [0.22, 0.28, 0.42], air: [0.2, 0.27, 0.42], high: [0.07, 0.11, 0.24] },
  clear: { sky: [0.44, 0.5, 0.6], air: [0.77, 0.85, 0.93], high: [0.36, 0.6, 0.86] },
  overcast: { sky: [0.68, 0.71, 0.76], air: [0.74, 0.78, 0.83], high: [0.62, 0.68, 0.75] },
  /** The air with a low sun, and below an inversion. */
  warmAir: [0.95, 0.8, 0.66],
  lowAir: [0.66, 0.71, 0.78],
  wetLand: [0.8, 0.86, 0.92],
  cloud: [1, 1, 1.04],
  /** Closed layers from above and from below, and the base of a thunderstorm. */
  layer: { top: [1.02, 1.03, 1.06], base: [0.74, 0.79, 0.86], storm: [0.5, 0.55, 0.63] }
} as const;
/** Shares of the light on land with dark colours, and of sunlight and skylight on pictures, which have shade of their own. */
export const landLight = { dark: 0.82, photo: { sun: 0.55, sky: 1.35 }, wet: 0.5 } as const;
/** Opacity of clouds in the 3D view: closed layers, thin high ones, thunderstorms from outside and from launch, and single clouds from the side and from above. */
export const cloudLook = {
  closed: 0.9,
  high: 0.5,
  storm: { outside: 0.42, launch: 0.9 },
  puff: { beside: 0.94, above: 0.62 }
} as const;
