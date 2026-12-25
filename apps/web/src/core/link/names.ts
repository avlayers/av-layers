/** What the old app's links call things, beside the names of the new app. The first of several is the one that is written. */
import type { FieldId } from '@av/feed';
import { LAUNCH_PAGES, THEMES, type LaunchPage, type LayerId, type Overlay, type Theme } from '../state.ts';

type Names<T> = readonly (readonly [old: string, name: T])[];
const LAYERS: Names<FieldId> = [
  ['thermal-velocity', 'climb'],
  ['thermal-top-msl', 'top'],
  ['usable-lift-msl', 'top'],
  ['usable-lift-agl', 'top'],
  ['surface-lcl-msl', 'base'],
  ['star-rating', 'stars'],
  ['bl-w', 'vertical'],
  ['bl-terrain-w', 'vertical'],
  ['wind-gust-10m', 'gust'],
  ['cape-jkg', 'cape'],
  ['cloud-cover-total', 'cover'],
  ['cloud-cover-low', 'low-cloud'],
  ['visibility', 'sight']
];
/** Only the new app has these; the old one passes over the name. */
const OWN_LAYERS: ReadonlySet<string> = new Set<LayerId>(['speed', 'rain', 'storm', 'ridge']);
const PAGES: Names<LaunchPage> = [
  ['windgram', 'sky'],
  ['meteogram', 'why'],
  ['sounding', 'sound'],
  ['models', 'models']
];

const newName = <T>(names: Names<T>, text: string | null): T | null => names.find(([old]) => old === text)?.[1] ?? null;
const oldName = <T>(names: Names<T>, name: T): string | null => names.find(([, own]) => own === name)?.[0] ?? null;

export const isLayer = (text: string): text is LayerId =>
  text === 'call' || OWN_LAYERS.has(text) || LAYERS.some(([, name]) => name === text);
export const layerCalled = (text: string | null): LayerId | null =>
  text !== null && OWN_LAYERS.has(text) ? (text as LayerId) : newName(LAYERS, text);
export const callLayer = (layer: LayerId): string => oldName<LayerId>(LAYERS, layer) ?? layer;
export const pageCalled = (own: string | null, old: string | null): LaunchPage | null =>
  LAUNCH_PAGES.find(page => page === own) ?? newName(PAGES, old);
export const callPage = (page: LaunchPage): string | null => oldName(PAGES, page);
/** The old app has the same looks under the same names. */
export const themeCalled = (text: string | null): Theme | null => THEMES.find(theme => theme === text) ?? null;

/** How wind is drawn: moving lines, barbs, or both. */
interface WindStyle {
  readonly flow: boolean;
  readonly marks: boolean;
}
const WIND_STYLES: Readonly<Record<string, WindStyle>> = {
  trails: { flow: true, marks: false },
  barbs: { flow: false, marks: true },
  hybrid: { flow: true, marks: true }
};
export const windStyleCalled = (text: string | null): WindStyle | null => WIND_STYLES[text ?? ''] ?? null;
export const callWindStyle = ({ flow, marks }: WindStyle): string | undefined =>
  Object.keys(WIND_STYLES).find(name => WIND_STYLES[name]!.flow === flow && WIND_STYLES[name]!.marks === marks);

/** What lies on top of the map. The old app has no launches or live wind to switch off. */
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
