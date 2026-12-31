import { DEFAULT_XC_POLAR, isXcPolar, type XcPolarId, type XcShapeMode, type XcWindowMode } from '@av/contracts/layers';

// Outside 1½ solar time zones of Greenwich, a fallback UTC day can pick the wrong solar day (#1828).
export const UTC_DAY_MAX_LONGITUDE_DEG = 22.5;

export interface XcSettings {
  readonly xcShape: XcShapeMode;
  readonly xcWindow: XcWindowMode;
  readonly xcPolar: XcPolarId;
  readonly xcHatches: boolean;
  readonly xcStart: XcWindowMode;
}

export const XC_DEFAULTS: XcSettings = {
  xcShape: 'open',
  xcWindow: 'day',
  xcPolar: DEFAULT_XC_POLAR,
  xcHatches: true,
  xcStart: 'day'
};

/** A missing or invalid choice leaves the link or saved Field free to supply its fallback. */
export function readXcSettings(shape: unknown, windowMode: unknown, polar: unknown, hatches?: unknown, startMode?: unknown) {
  return {
    xcShape: shape === 'open' || shape === 'triangle' ? shape : null,
    xcWindow: windowMode === 'hour' || windowMode === 'day' ? windowMode : null,
    xcPolar: isXcPolar(polar) ? polar : null,
    xcHatches: typeof hatches === 'boolean' ? hatches : null,
    xcStart: startMode === 'hour' || startMode === 'day' ? startMode : null
  } as const;
}

export function resolveXcSettings(choices: { [K in keyof XcSettings]?: XcSettings[K] | null }, saved?: Partial<XcSettings>): XcSettings {
  return {
    xcShape: choices.xcShape ?? saved?.xcShape ?? XC_DEFAULTS.xcShape,
    xcWindow: choices.xcWindow ?? saved?.xcWindow ?? XC_DEFAULTS.xcWindow,
    xcPolar: choices.xcPolar ?? saved?.xcPolar ?? XC_DEFAULTS.xcPolar,
    xcHatches: choices.xcHatches ?? saved?.xcHatches ?? XC_DEFAULTS.xcHatches,
    xcStart: choices.xcStart ?? saved?.xcStart ?? XC_DEFAULTS.xcStart
  };
}
