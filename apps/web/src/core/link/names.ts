/** Names in links. v1 and v2 use the same ones, except for things that only v2 has. */
import {
  LAUNCH_PAGES,
  THEMES,
  type LaunchPage,
  type LayerId,
  type MapState,
  type Overlay,
  type Theme
} from '../state.ts';

/** Several names for a layer are all read; the first one is written. */
const LAYERS: Readonly<Record<LayerId, readonly [name: string, ...others: string[]]>> = {
  call: ['call'],
  climb: ['thermal-velocity'],
  top: ['thermal-top-msl', 'usable-lift-msl', 'usable-lift-agl'],
  base: ['surface-lcl-msl'],
  stars: ['star-rating'],
  vertical: ['bl-w', 'bl-terrain-w', 'bl-convergence'],
  gust: ['wind-gust-10m'],
  cape: ['cape-jkg'],
  cover: ['cloud-cover-total'],
  'low-cloud': ['cloud-cover-low'],
  sight: ['visibility'],
  speed: ['speed'],
  rain: ['rain'],
  storm: ['storm'],
  ridge: ['ridge']
};
export const isLayer = (text: string): text is LayerId => Object.hasOwn(LAYERS, text);
export const layerFrom = (name: string): LayerId | null =>
  Object.keys(LAYERS)
    .filter(isLayer)
    .find(id => LAYERS[id].includes(name)) ?? null;
export const layerName = (id: LayerId): string => LAYERS[id][0];

/** The views of v1. Pages without one are null. */
const VIEWS: Readonly<Record<LaunchPage, string | null>> = {
  sky: 'windgram',
  why: 'meteogram',
  sound: 'sounding',
  models: 'models',
  runs: null,
  live: null,
  info: null
};
export const viewName = (page: LaunchPage): string | null => VIEWS[page];
export const pageFrom = (page: string | null, view: string | null): LaunchPage | null =>
  LAUNCH_PAGES.find(id => id === page) ?? LAUNCH_PAGES.find(id => view !== null && VIEWS[id] === view) ?? null;
export const themeFrom = (name: string | null): Theme | null => THEMES.find(theme => theme === name) ?? null;

type WindStyle = Pick<MapState, 'flow' | 'marks'>;
const WIND_STYLES: Readonly<Record<string, WindStyle>> = {
  trails: { flow: true, marks: false },
  barbs: { flow: false, marks: true },
  hybrid: { flow: true, marks: true }
};
export const windStyleFrom = (name: string | null): WindStyle | null => WIND_STYLES[name ?? ''] ?? null;
/** Undefined if neither lines nor marks are on. */
export const windStyleName = ({ flow, marks }: WindStyle): string | undefined =>
  Object.keys(WIND_STYLES).find(name => WIND_STYLES[name]!.flow === flow && WIND_STYLES[name]!.marks === marks);

export const OVERLAY_NAMES: Readonly<Record<Overlay, string>> = {
  launches: 'launches',
  live: 'live',
  wind: 'wind',
  rain: 'rain',
  cloud: 'clouds',
  airspace: 'airspace',
  meeting: 'convlines',
  pressure: 'isobars'
};
