/** The forecast of a place for the charts (@av/charts). The mast in 3D needs no more than this. */
import type { Spot } from '@av/pilot';
import type { Forecast } from '@av/charts';
import { hourAt } from '@av/state';

export const forecastOf = (spot: Spot): Forecast => ({ spot, hourAt: t => hourAt(spot, t) });
