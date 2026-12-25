/** The little wing that marks the time and flies along the hills. */
import { light } from '@av/tokens';

const CANOPY = 'M-11 -4.500C-6.500 -10.500 6.500 -10.500 11 -4.500 6 -6.500 -6 -6.500 -11 -4.500z';
export const wing = (size = 1, color: string = light.time): string =>
  `<g transform="scale(${size})">` +
  `<path d="${CANOPY}M-10 -5.200L0 4.500 10 -5.200M-4 -6.800L0 4.500 4 -6.800" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>` +
  '<circle cy="5" r="3.800" fill="#fff"/>' +
  `<path d="M-10 -5L0 4.500 10 -5M-4 -6.800L0 4.500 4 -6.800" stroke="${light.ink}" stroke-width="1" fill="none"/>` +
  `<path d="${CANOPY}" fill="${color}" stroke="${light.ink}" stroke-width="1" stroke-linejoin="round"/>` +
  `<circle cy="5" r="2.300" fill="${light.ink}"/></g>`;
