import type { XcPolarId } from '@av/contracts/layers';
import { METRES_PER_MILE } from '@av/contracts/units';

export const WING_CHOICES: readonly (readonly [XcPolarId, string, string])[] = [
  ['pg-club', 'Club', 'Club paraglider'],
  ['pg-sport', 'Sport', 'Sport paraglider'],
  ['pg-comp', 'Comp', 'Comp paraglider'],
  ['hang-glider', 'HG', 'Hang glider']
];
export const dispDist = (km: number, imp: boolean) => Math.round(imp ? (km * 1000) / METRES_PER_MILE : km);
