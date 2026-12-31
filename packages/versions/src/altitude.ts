import { ISA } from '@av/thermodynamics/constants';

/** External forecast links retain the rounded inverse ISA fit from #360 when selecting pressure levels. */
const LINK_ALTITUDE_SCALE_M = 44_330.8,
  LINK_PRESSURE_EXPONENT = 0.190263;
export const linkAltitudeM = (hPa: number): number =>
  LINK_ALTITUDE_SCALE_M * (1 - (hPa / ISA.seaLevelHpa) ** LINK_PRESSURE_EXPONENT);
