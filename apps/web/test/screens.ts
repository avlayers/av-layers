import { xy } from '@av/pilot';

/** Opens the launch at a position. By its id only a launch on the map is found. */
const at = (lat: number, lon: number): string => `here:${xy(lat, lon).join()}`;
const ELFER = at(47.0986, 11.3243);
/** Under several airspaces. */
export const SEEGRUBE = at(47.3052, 11.3774);
/** A launch by winch, outside of the first view. */
export const TOW_FIELD = at(47.9651, 11.7713);
/** The commands that lead from the map to every screen, or the link that opens it. */
export const SCREENS: Readonly<Record<string, readonly string[]>> = {
  map: [],
  words: ['words'],
  launch: [ELFER],
  windgram: [ELFER, 'page:windgram'],
  meteogram: [ELFER, 'page:meteogram'],
  sounding: [ELFER, 'page:sounding'],
  models: [ELFER, 'page:models'],
  runs: [ELFER, 'page:runs'],
  info: [ELFER, 'page:info'],
  above: [ELFER, 'page:windgram', 'above'],
  'three days': [ELFER, 'span:3'],
  'tow field': [TOW_FIELD, 'page:meteogram'],
  'tow field by height': [TOW_FIELD, 'page:windgram'],
  anywhere: ['here:196000,129000'],
  'where no forecast is': ['here:196000,131000'],
  'saved launches': ['board'],
  'launches in view': ['board', 'list:view'],
  'launches by week': ['board', 'list:view', 'list-week'],
  layers: ['layers'],
  'xc layer': ['layer:xc'],
  'xc layers': ['layer:xc', 'layers'],
  'forecast models': ['layers', 'more:models'],
  glide: [ELFER, 'glide'],
  'glide tuned': [ELFER, 'glide', 'tap:195912,129480', 'glide-tune'],
  route: ['route', 'route-load:stubai'],
  'route xc': ['route', 'route-page:xc'],
  legs: ['route', 'route-load:stubai', 'route-page:legs'],
  wave: ['route', 'route-load:stubai', 'route-page:wave'],
  send: ['route', 'route-load:stubai', 'route-page:send'],
  'saved routes': ['route', 'route-page:saved'],
  zone: [SEEGRUBE, 'zone:'],
  frame: ['frame'],
  search: ['show:search'],
  settings: ['show:settings'],
  share: [ELFER, 'show:share'],
  pickup: ['route', 'route-load:stubai', 'show:pickup'],
  shared: ['?site=47.09860,11.32430&sent=2026-08-13T06:00:00Z'],
  offline: ['show:offline'],
  guide: ['show:guide'],
  'guide topic': ['guide:windgram', 'guide-topic:inversion'],
  'guide examples': ['guide:examples'],
  'guide example': ['guide:examples', 'guide-topic:day-annecy'],
  'guide symbols': ['guide:symbols'],
  'guide map': ['guide:map'],
  'guide accuracy': ['guide:accuracy'],
  'guide controls': ['guide:controls'],
  keys: ['show:keys'],
  sources: ['show:sources'],
  privacy: ['show:privacy'],
  install: ['show:install'],
  '3D': [ELFER, 'relief'],
  'on launch in 3D': [ELFER, 'relief', 'stand']
};
