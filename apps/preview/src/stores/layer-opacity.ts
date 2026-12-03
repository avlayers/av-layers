import { LAYER_IDS, type LayerId } from '@av/contracts/layers';
import { MAP_THEMES, themeOption, type MapTheme } from '../themes/registry';

/** Opacities the pilot set, keyed by `opacityKey`. */
export type OpacityChoices = Readonly<Record<string, number>>;

/** The view an opacity belongs to: a map theme and the shown field (`lift` or a field layer such as Climb); both Convergence layers share one. */
export const opacityKey = (theme: MapTheme, customLayer: LayerId | null): string => `${theme}:${customLayer === 'bl-w' ? 'bl-convergence' : customLayer ?? 'lift'}`;

/** The pilot's opacity for this theme and field, else the theme's default for it. */
export function layerOpacity(view: { theme: MapTheme; customLayer: LayerId | null; opacityChoices: OpacityChoices }): number {
  return view.opacityChoices[opacityKey(view.theme, view.customLayer)] ?? themeOption(view.theme).opacity[view.customLayer ? 'field' : 'lift'];
}

const KEYS = new Set(MAP_THEMES.flatMap(theme => ['lift', ...LAYER_IDS.filter(layer => layer !== 'bl-w')].map(field => `${theme}:${field}`)));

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
