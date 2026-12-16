import type { LayerId } from '@av/contracts/layers';

/** Height reference the lift layer is shown against. */
export type AltitudeReference = 'agl' | 'msl';

export const LIFT = { agl: 'usable-lift-agl', msl: 'usable-lift-msl' } as const satisfies Record<AltitudeReference, LayerId>;
export const isLiftLayer = (layer: LayerId): boolean => layer === LIFT.agl || layer === LIFT.msl;

/** Lowest net climb on the Climb ramp, m/s. */
export const CLIMB_DRAWN_MPS = 0.3;
