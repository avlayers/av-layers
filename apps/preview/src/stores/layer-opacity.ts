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

const KEYS = new Set(MAP_THEMES.flatMap(theme => ['lift', ...LAYER_IDS].map(field => `${theme}:${field}`)));

/** Stored choices with unknown views and out-of-range values dropped; `{}` for anything unreadable. */
export function parseOpacityChoices(raw: string | null): OpacityChoices {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed).filter(([key, value]) => KEYS.has(key) && typeof value === 'number' && value >= 0 && value <= 1));
  } catch { return {}; }
}
