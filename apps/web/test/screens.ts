import { xy } from '@av/pilot';

/** Opens the launch at a position. By its id only a launch on the map is found. */
const at = (lat: number, lon: number): string => `here:${xy(lat, lon).join()}`;
const ELFER = at(47.0986, 11.3243);
const SEEGRUBE = at(47.3052, 11.3774);
/** A launch by winch, outside of the first view. */
export const TOW_FIELD = at(47.9651, 11.7713);
/** The commands that lead from the map to every screen, or the link that opens it. */
export const SCREENS: Readonly<Record<string, readonly string[]>> = {
  map: [],
  words: ['words'],
  launch: [ELFER],
  sky: [ELFER, 'page:sky'],
  checks: [ELFER, 'page:why'],
  sounding: [ELFER, 'page:sound'],
  models: [ELFER, 'page:models'],
  runs: [ELFER, 'page:runs'],
  live: [ELFER, 'page:live'],
  place: [ELFER, 'page:info'],
  above: [ELFER, 'page:sky', 'above'],
  week: [ELFER, 'week'],
  'tow field': [TOW_FIELD, 'page:why'],
  'tow field by height': [TOW_FIELD, 'page:sky'],
  anywhere: ['here:196000,129000'],
  'where no forecast is': ['here:196000,131000'],
  'my launches': ['board'],
  'launches in view': ['board', 'list:view'],
  layers: ['layers'],
  'forecast models': ['layers', 'models'],
  glide: [ELFER, 'glide'],
  route: ['route', 'route-load:stubai'],
  legs: ['route', 'route-load:stubai', 'route-page:legs'],
  group: ['route', 'route-load:stubai', 'route-page:group'],
  wave: ['route', 'route-load:stubai', 'route-page:wave'],
  send: ['route', 'route-load:stubai', 'route-page:send'],
  'saved routes': ['route', 'route-page:saved'],
  zone: [SEEGRUBE, 'zone:'],
  frame: ['frame'],
  find: ['show:find'],
  you: ['show:you'],
  share: [ELFER, 'show:share'],
  driver: ['route', 'route-load:stubai', 'show:driver'],
  brief: [ELFER, 'show:brief'],
  guest: ['?site=47.09860,11.32430&sent=2026-08-13T06:00:00Z'],
  offline: ['show:offline'],
  guide: ['show:guide'],
  'guide topic': ['show:guide', 'guide-topic:inversion'],
  'guide days': ['guide:days'],
  'guide day': ['guide:days', 'guide-topic:day-annecy'],
  'guide signs': ['guide:signs'],
  'guide map': ['guide:map'],
  'guide accuracy': ['guide:accuracy'],
  'guide controls': ['guide:controls'],
  keys: ['show:keys'],
  sources: ['show:sources'],
  report: ['show:report'],
  privacy: ['show:privacy'],
  robot: ['show:robot'],
  install: ['show:install'],
  '3D': [ELFER, 'relief'],
  'on launch in 3D': [ELFER, 'relief', 'stand']
};
