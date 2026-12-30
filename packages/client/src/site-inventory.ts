import { SITE_SQUARES } from './site-squares.ts';

export const hasSiteTile = (key: number): boolean =>
  Number.isInteger(key) && key >= 0 && key < SITE_SQUARES.length * 32 && (SITE_SQUARES[key >> 5]! & (1 << (key & 31))) !== 0;
