import { part } from '../parts/lazy.ts';

/** The XC command and the open tab share one optional import. */
export const xcFinder = part(() => import('./XcFinder.tsx').then(m => m.XcFinder));
