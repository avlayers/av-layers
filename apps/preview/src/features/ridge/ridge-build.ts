/**
 * The ridge response build the app draws (`/v1/terrain/ridge/<build>`, ADR 0009), or '' where none is pinned: Ridge
 * then stays out of Layers. A new build is pinned here once its manifest is published, so a deploy never points at
 * tiles still being written.
 */
export const RIDGE_BUILD: string = 'ridge-v2-fa356a37-20261218T2343Z';
