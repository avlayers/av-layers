/** Canonical XC wing preset order, trim speeds, and full speed-bar speed/sink pairs. */
export const XC_POLARS = ['pg-club', 'pg-sport', 'pg-comp', 'hang-glider'] as const;
export type XcPolarId = (typeof XC_POLARS)[number];
export const DEFAULT_XC_POLAR = 'pg-sport' satisfies XcPolarId;
export const isXcPolar = (value: unknown): value is XcPolarId => (XC_POLARS as readonly unknown[]).includes(value);

export const XC_ROUTE_MODES = ['fai', 'flat', 'oar', 'open'] as const;
export type XcRouteMode = (typeof XC_ROUTE_MODES)[number];
export type XcShapeMode = 'open' | 'triangle';
export type XcWindowMode = 'hour' | 'day';
/** XC files hold longer flights as this distance. */
export const XC_MAX_KM = 540;

/** A solver speed selects a wing. A suggested leg carries an achieved ground speed. */
export const MIN_SOLVER_SPEED_KMH = 5, MAX_SOLVER_SPEED_KMH = 85;

interface XcPolarSpec {
  readonly trimSpeedKmh: number;
  readonly maxSpeedKmh: number;
  readonly maxSpeedSinkMps: number;
}

/** Shared wing polar specs in `XC_POLARS` order: trim speed (km/h) and full speed-bar speed (km/h) / sink (m/s). */
export const XC_POLAR_SPECS: Readonly<Record<XcPolarId, XcPolarSpec>> = {
  'pg-club': { trimSpeedKmh: 36, maxSpeedKmh: 47, maxSpeedSinkMps: 2.05 },
  'pg-sport': { trimSpeedKmh: 39, maxSpeedKmh: 53, maxSpeedSinkMps: 2.1 },
  'pg-comp': { trimSpeedKmh: 42, maxSpeedKmh: 60, maxSpeedSinkMps: 2.2 },
  'hang-glider': { trimSpeedKmh: 50, maxSpeedKmh: 82, maxSpeedSinkMps: 2.85 }
};

/** Canonical horizontal bar/cruise speeds (km/h) corresponding to `XC_POLARS`, used for continuous bracket interpolation. */
export const XC_POLAR_SPEEDS_KMH: Readonly<Record<XcPolarId, number>> = /* @__PURE__ */ (() =>
  Object.fromEntries(XC_POLARS.map(id => [id, XC_POLAR_SPECS[id].trimSpeedKmh])) as Record<XcPolarId, number>)();
