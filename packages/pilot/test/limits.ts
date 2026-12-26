/** Limits for tests, below and above the default ones. */
import { kmh, type Limits } from '../src/limits.ts';

export const STRICT: Limits = { wind: kmh(15), gust: kmh(20), land: kmh(15), climb: 1.2, gap: 300 };
export const LOOSE: Limits = { wind: kmh(28), gust: kmh(38), land: kmh(30), climb: 5, gap: 100 };
