/** The airspace release the deploy put under `/airspace/<tag>/` (`docs/operations.md`), or '' where this build has none. */
export const AIRSPACE_TAG = import.meta.env.VITE_AIRSPACE ?? '';
/** Airspace draws from this map zoom (`airspace-layer.ts`); the Layers switch says so further out. */
export const AIRSPACE_MIN_ZOOM = 7;
