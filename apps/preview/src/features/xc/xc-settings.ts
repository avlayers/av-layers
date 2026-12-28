import { DEFAULT_XC_POLAR, isXcPolar, type XcPolarId, type XcShapeMode, type XcWindowMode } from '@av/contracts/layers';

export interface XcSettings {
  readonly xcShape: XcShapeMode;
  readonly xcWindow: XcWindowMode;
  readonly xcPolar: XcPolarId;
  readonly xcHatches: boolean;
}

export const XC_DEFAULTS: XcSettings = { xcShape: 'open', xcWindow: 'hour', xcPolar: DEFAULT_XC_POLAR, xcHatches: true };

/** A missing or invalid choice leaves the link or saved Field free to supply its fallback. */
export function readXcSettings(shape: unknown, windowMode: unknown, polar: unknown, hatches?: unknown) {
  return {
    xcShape: shape === 'open' || shape === 'triangle' ? shape : null,
    xcWindow: windowMode === 'hour' || windowMode === 'day' ? windowMode : null,
    xcPolar: isXcPolar(polar) ? polar : null,
    xcHatches: typeof hatches === 'boolean' ? hatches : null
  } as const;
}

export function resolveXcSettings(choices: { [K in keyof XcSettings]?: XcSettings[K] | null }, saved?: Partial<XcSettings>): XcSettings {
  return {
    xcShape: choices.xcShape ?? saved?.xcShape ?? XC_DEFAULTS.xcShape,
    xcWindow: choices.xcWindow ?? saved?.xcWindow ?? XC_DEFAULTS.xcWindow,
    xcPolar: choices.xcPolar ?? saved?.xcPolar ?? XC_DEFAULTS.xcPolar,
    xcHatches: choices.xcHatches ?? saved?.xcHatches ?? XC_DEFAULTS.xcHatches
  };
}
