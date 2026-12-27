import { LAYER_IDS, type LayerId } from '@av/contracts/layers';
import { MAP_THEMES, themeOption, type MapTheme } from '../themes/registry';

/** Field opacity cap applied on Satellite toggle-on so surface imagery reads underneath. */
export const SATELLITE_OPACITY_CAP = 0.55;

/** Opacities the pilot set, keyed by `opacityKey`. */
export type OpacityChoices = Readonly<Record<string, number>>;

/** The view an opacity belongs to: a map theme and the shown field (`lift`, `xc-distance`, or a field layer such as Climb); both Convergence layers share one. */
export const opacityKey = (theme: MapTheme, customLayer: LayerId | null, satellite = false, xcDistance = false): string =>
  `${satellite ? 'sat:' : ''}${theme}:${xcDistance ? 'xc-distance' : customLayer === 'bl-w' ? 'bl-convergence' : customLayer ?? 'lift'}`;

/** The pilot's opacity for this theme and field, capped at `SATELLITE_OPACITY_CAP` while Satellite is active unless adjusted there. */
export function layerOpacity(view: {
  theme: MapTheme;
  customLayer: LayerId | null;
  opacityChoices: OpacityChoices;
  satelliteActive?: boolean;
  xcDistance?: boolean;
}): number {
  const isField = Boolean(view.xcDistance || view.customLayer);
  const base = view.opacityChoices[opacityKey(view.theme, view.customLayer, false, Boolean(view.xcDistance))]
    ?? themeOption(view.theme).opacity[isField ? 'field' : 'lift'];
  if (!view.satelliteActive) return base;
  return view.opacityChoices[opacityKey(view.theme, view.customLayer, true, Boolean(view.xcDistance))]
    ?? Math.min(base, SATELLITE_OPACITY_CAP);
}

/** Clears satellite-specific overrides above `SATELLITE_OPACITY_CAP` when Satellite is toggled on. */
export function capSatelliteOpacities(choices: OpacityChoices): OpacityChoices {
  const entries = Object.entries(choices).filter(([key, value]) => !key.startsWith('sat:') || value <= SATELLITE_OPACITY_CAP);
  return entries.length === Object.keys(choices).length ? choices : Object.fromEntries(entries);
}

const BASE_KEYS = MAP_THEMES.flatMap(theme =>
  ['lift', 'xc-distance', ...LAYER_IDS.filter(layer => layer !== 'bl-w')].map(field => `${theme}:${field}`)
);
const KEYS = new Set([...BASE_KEYS, ...BASE_KEYS.map(key => `sat:${key}`)]);

/** Stored choices with unknown views and out-of-range values dropped; `{}` for anything unreadable. */
export function parseOpacityChoices(raw: string | null): OpacityChoices {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return {};
    // Terrain and wave kept its own opacity before Convergence shared one; it fills the shared one where that is unset.
    const entries = Object.entries(parsed).map(([key, value]) => [key.endsWith(':bl-w') && !(key.replace(':bl-w', ':bl-convergence') in parsed) ? key.replace(':bl-w', ':bl-convergence') : key, value] as const);
    return Object.fromEntries(entries.filter(([key, value]) => KEYS.has(key) && typeof value === 'number' && value >= 0 && value <= 1));
  } catch { return {}; }
}
