/** Limits for tests, below and above the default ones. */
import { kmh, type Limits } from '../src/limits.ts';

export const STRICT: Limits = { wind: kmh(15), gust: kmh(20) };
export const LOOSE: Limits = { wind: kmh(28), gust: kmh(38) };
