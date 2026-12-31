// Kept apart from the schemas in xc-route.ts, so apps read them without loading zod.
/** Closed contract enum of empty-route causes; adding a cause requires client-before-API cutover (like `UNFLYABLE_REASONS`). */
export const UNFLYABLE_CAUSES = [
  'airspace-surface', 'airspace-ceiling', 'storm', 'rain', 'low-cloud',
  'gusts', 'wind-aloft', 'hazard', 'low-top', 'no-lift', 'no-route',
  'unavailable', 'outside-domain', 'no-daylight'
] as const;
export type UnflyableCause = (typeof UNFLYABLE_CAUSES)[number];
/** Causes a later frame could undo: where `forecastEndsAt` is set, apps name the cut in their place. */
export const FORECAST_CUT_CAUSES: ReadonlySet<UnflyableCause> = new Set(['no-lift', 'no-route', 'low-top']);
