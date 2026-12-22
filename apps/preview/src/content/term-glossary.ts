import { TERMS as launch } from './launch-terms';
import { h } from 'preact';
import type { LayerId } from '@av/contracts/layers';

/**
 * Plain-language explanations of weather, soaring, and aviation terms shown in the UI.
 * Written for newer pilots and non-weather readers: what a term means for flying right now,
 * without nesting more jargon. Single source of truth for inline `<TermTip>` popovers and `Help`.
 */
type TermGroup = 'Lift & sky' | 'Wind & height' | 'Overlays & weather' | 'Charts, models & route';

export interface TermEntry {
  readonly label: string;
  readonly plain: string;
  readonly group: TermGroup;
}

const TERM_GROUPS: readonly TermGroup[] = [
  'Lift & sky',
  'Wind & height',
  'Overlays & weather',
  'Charts, models & route'
];

export const TERMS = {
  'dry-top': {
    label: 'Dry top',
    plain: 'How high thermals climb when there are no cumulus clouds to mark the top.',
    group: 'Lift & sky'
  },
  tol: launch['tol'],
  'peak-net': launch['peak-net'],
  ridge: {
    label: 'Ridge (experimental)',
    plain: 'Experimental slope lift at 50 m AGL, still calibrating. Shelter can extend past the lee hatch. Cliffs read unknown. Relief under 30 m stays blank.',
    group: 'Lift & sky'
  },
  inversion: {
    label: 'Inversion',
    plain: 'Stable air near the ground: light and moderate wind may flow around hills instead of rising over them.',
    group: 'Lift & sky'
  },
  'cloud-base': launch['cloud-base'],
  blue: {
    label: 'Blue',
    plain: 'Thermals are working, but the air is too dry to form cumulus clouds to mark them.',
    group: 'Lift & sky'
  },
  'spreads-out': {
    label: 'Spreads out',
    plain: 'Cumulus clouds may flatten into a wide layer that shades the ground and shuts off thermals.',
    group: 'Lift & sky'
  },
  'base-near-hilltops': {
    label: 'Base near hilltops',
    plain: 'Clouds may sit close to ridges or summits, reducing visibility and clearance above terrain.',
    group: 'Lift & sky'
  },
  sheared: launch['sheared'],
  'ascent-only': {
    label: 'Ascent only',
    plain: 'Hides sinking air on the map so only rising air stands out.',
    group: 'Lift & sky'
  },
  agl: {
    label: 'AGL',
    plain: 'Height measured above the ground directly below you.',
    group: 'Wind & height'
  },
  msl: {
    label: 'MSL',
    plain: 'Altitude measured above mean sea level, matching most altimeters and airspace charts.',
    group: 'Wind & height'
  },
  sfc: {
    label: 'SFC (Surface)',
    plain: 'Wind close to the ground (about 10 m up), used for launch and landing.',
    group: 'Wind & height'
  },
  'below-terrain': {
    label: 'Below terrain',
    plain: 'The chosen sea-level altitude sits underground at this spot, so no wind exists there.',
    group: 'Wind & height'
  },
  lee: {
    label: 'LEE (Lee aloft)',
    plain: 'Stronger wind is blowing over higher ground upwind, which can create turbulent rotor and sink.',
    group: 'Wind & height'
  },
  'rough-aloft': {
    label: 'Rough aloft',
    plain: 'Stronger wind a few hundred metres above launch may mix down as gusts and turbulence.',
    group: 'Wind & height'
  },
  'gust-max': {
    label: 'Gust (1h / 3h max)',
    plain: 'Peak short wind burst expected during that 1-hour or 3-hour window, stronger than steady wind.',
    group: 'Wind & height'
  },
  barbs: {
    label: 'Wind barbs',
    plain: 'Standard weather arrows showing where wind blows from; longer ticks mean stronger wind.',
    group: 'Wind & height'
  },
  convergence: {
    label: 'Convergence (experimental)',
    plain: 'Experimental boundary-layer convergence, still calibrating. Two air flows colliding and forcing air upward along a line, often giving smooth, wide lift.',
    group: 'Overlays & weather'
  },
  'terrain-and-wave': {
    label: 'Terrain and wave (experimental)',
    plain: 'Experimental vertical motion, still calibrating. Includes air pushed up or down by wind flowing over mountains alongside thermal convergence.',
    group: 'Overlays & weather'
  },
  cape: {
    label: 'CAPE',
    plain: 'Energy available for tall storm clouds (in J/kg); higher values mean bigger thunderstorm risk.',
    group: 'Overlays & weather'
  },
  'cloud-cover-total': {
    label: 'Cloud cover',
    plain: 'Total sky cover across all levels (0–100%). Thin high cirrus and low overcast can both read near 100%; check Cloud base or Sounding. Clear under 10%.',
    group: 'Overlays & weather'
  },
  visibility: {
    label: 'Visibility (experimental)',
    plain: 'Horizontal visibility at the surface. RRFS includes smoke and dust. The map is transparent from 10 km (6.2 mi).',
    group: 'Overlays & weather'
  },
  isobars: {
    label: 'Isobars',
    plain: 'Lines of equal air pressure; closely packed lines mean stronger regional wind.',
    group: 'Overlays & weather'
  },
  'bkn-ovc': {
    label: 'BKN / OVC',
    plain: 'Broken (more than half the sky covered) and Overcast (nearly full cloud cover blocking sun).',
    group: 'Overlays & weather'
  },
  'precip-window': {
    label: 'Precip (instant / mean)',
    plain: 'Rain or snow rate either at that exact hour (instant) or averaged over a multi-hour window (mean).',
    group: 'Overlays & weather'
  },
  windgram: launch['windgram'],
  sounding: launch['sounding'],
  meteogram: launch['meteogram'],
  'model-ground': launch['model-ground'],
  'grid-edge': launch['grid-edge'],
  'bl-mean-wind': {
    label: 'BL mean wind',
    plain: 'Average wind speed and direction through the whole thermal layer, from ground to top of lift.',
    group: 'Charts, models & route'
  },
  'hazard-split': {
    label: 'Hazard split',
    plain: 'Different weather models disagree on whether wind, gusts, or storms make this hour unsafe.',
    group: 'Charts, models & route'
  },
  'flight-level': {
    label: 'FL / CTR / TMA',
    plain: 'Airspace labels: FL180 is ~18,000 ft pressure altitude; CTR and TMA are controlled zones around airports.',
    group: 'Charts, models & route'
  },
  rotor: {
    label: 'Rotor',
    plain: 'Spinning, turbulent air that forms downwind of ridges when strong wind blows over mountains.',
    group: 'Charts, models & route'
  },
  'ground-speed': {
    label: 'GS (Ground speed)',
    plain: 'Your actual speed over the ground after adding tailwind or subtracting headwind.',
    group: 'Charts, models & route'
  },
  'extra-sink': {
    label: 'Extra sink',
    plain: 'Conservative margin added to your glider’s sink rate to account for sinking air along a glide.',
    group: 'Charts, models & route'
  }
} as const satisfies Record<string, TermEntry>;

export type TermKey = keyof typeof TERMS;

/** Glossary entries grouped in display order for `Help`. */
const GROUPED_TERMS: readonly (readonly [TermGroup, readonly TermEntry[]])[] =
  TERM_GROUPS.map(group => [group, (Object.values(TERMS) as TermEntry[]).filter(entry => entry.group === group)]);

/** Maps a map LayerId to its glossary term key. */
export const LAYER_TERM = {
  'usable-lift-agl': 'dry-top', 'usable-lift-msl': 'dry-top', 'thermal-velocity': 'peak-net',
  'surface-lcl-msl': 'cloud-base', 'cloud-cover-total': 'cloud-cover-total', 'cape-jkg': 'cape', 'bl-convergence': 'convergence', 'bl-w': 'terrain-and-wave',
  visibility: 'visibility'
} as const satisfies Partial<Record<LayerId, TermKey>>;

export type LayerTermId = keyof typeof LAYER_TERM;

/** Grouped glossary section rendered inside `Help` (kept in the lazy glossary chunk). */
export function HelpTerms() {
  return h('section', { 'aria-label': 'Terms', className: 'sh-help-terms' },
    h('h3', null, 'Terms'),
    GROUPED_TERMS.map(([group, entries]) =>
      h('details', { key: group, className: 'sh-help-term-group' },
        h('summary', null, group),
        h('dl', null, entries.map(entry =>
          h('div', { key: entry.label }, h('dt', null, entry.label), h('dd', null, entry.plain))
        ))
      )
    )
  );
}
