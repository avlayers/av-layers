import { PRODUCTION_API_ORIGINS } from '@av/contracts/paths';

/** Immutable builds. Pin a published manifest before enabling its terrain. */
export const RIDGE_BUILD: string = 'ridge-v2-fa356a37-20261219T0000Z';
export const RIDGE_DETAIL_BUILD: string = PRODUCTION_API_ORIGINS.includes((import.meta.env.AV_API_BASE ?? '').replace(/\/+$/, ''))
  ? 'ridge-v3-fa356a37-20261220T164631Z' : '';

/** Ridge paints map tiles z9–11 and shows from half a zoom below. */
export const RIDGE_MIN_ZOOM = 9, RIDGE_MAX_ZOOM = 11;
export const RIDGE_VISIBLE_ZOOM = RIDGE_MIN_ZOOM - 0.5;

/** Shared decoded terrain slots across both resolutions. */
export const RIDGE_MAX_TILES = 64;
