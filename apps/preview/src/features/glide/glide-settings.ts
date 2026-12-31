import { signal } from '@preact/signals';
import { GLIDE_DEFAULT_POLAR } from '@av/versions';
import type { Settings } from './glide-model';

/** The panel and saved views always carry the full polar, even where solver inputs are optional. */
export type GlideSettings = Readonly<Required<Settings>>;
const [ratio, speedKmh, extraM, extraSinkMs, minArrival] = GLIDE_DEFAULT_POLAR;
export const GLIDE_DEFAULT_SETTINGS: GlideSettings = { ratio, speedKmh, extraM, extraSinkMs, minArrival };
/**
 * The pilot's wing as Glide has it, also for the 3D route's glide ratio. One signal is safe because the app installs
 * one Glide (`app/glide-wiring.ts`), which resets it to the defaults on install and owns every write.
 */
export const glideSettings = signal<GlideSettings>(GLIDE_DEFAULT_SETTINGS);
export type GlideMode = 'Forecast' | 'Still air';
export const DEFAULT_GLIDE_MODE: GlideMode = 'Forecast';

export interface GlideOpenOptions {
  readonly push?: boolean;
  readonly mode?: GlideMode;
  readonly settings?: GlideSettings;
}

export function sameGlideSettings(a?: GlideSettings, b?: GlideSettings): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.ratio === b.ratio && a.speedKmh === b.speedKmh && a.extraM === b.extraM && a.extraSinkMs === b.extraSinkMs && a.minArrival === b.minArrival;
}
