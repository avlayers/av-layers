/** What the app knows right now. One plain object: everything on the screen is drawn from it, and every command changes only it. */
import type { FieldId, WindHeight } from '@av/feed';
import {
  METRIC,
  PILOTS,
  WINGS,
  type LatLon,
  type Limits,
  type PilotId,
  type Pos,
  type Spot,
  type Units,
  type Wing
} from '@av/pilot';
import type { IconName } from '@av/tokens/icons';

export type Pane = 'launch' | 'board' | 'layers' | 'glide' | 'route' | 'zone' | 'frame';
/** Pages of a launch, in the order of their names. */
export const LAUNCH_PAGES = ['sky', 'why', 'sound', 'models', 'runs', 'live', 'info'] as const;
export type LaunchPage = (typeof LAUNCH_PAGES)[number];
export const ROUTE_PAGES = ['legs', 'group', 'wave', 'send', 'saved'] as const;
export type RoutePage = (typeof ROUTE_PAGES)[number];
/** Pages that cover everything. */
export const FULL_PAGES = [
  'find',
  'you',
  'share',
  'driver',
  'guest',
  'brief',
  'offline',
  'guide',
  'keys',
  'sources',
  'report',
  'privacy',
  'robot',
  'install'
] as const;
export type FullPage = (typeof FULL_PAGES)[number];
export const GUIDE_PAGES = ['sky', 'days', 'map', 'nums', 'trust', 'hands'] as const;
export type GuidePage = (typeof GUIDE_PAGES)[number];
export type LayerId = 'call' | 'speed' | FieldId;
/** Looks of the map, in the order one key turns through them. */
export const THEMES = ['stone', 'slate', 'chart', 'classic', 'sat'] as const;
export type Theme = (typeof THEMES)[number];
/** What lies on top of the map, in the order of its buttons. */
export const OVERLAYS = ['launches', 'live', 'wind', 'rain', 'cloud', 'airspace', 'meeting', 'pressure'] as const;
export type Overlay = (typeof OVERLAYS)[number];

/** A place somebody asked for that is not on the screen yet. */
interface Wanted extends LatLon {
  readonly name?: string;
}

interface MapState extends Record<Overlay, boolean> {
  /** Middle of the map in world units, and screen pixels per unit. */
  x: number;
  y: number;
  k: number;
  layer: LayerId;
  /** The colours are hidden, and how strong they are. */
  bare: boolean;
  fade: number;
  height: WindHeight;
  /** How wind is drawn: moving lines, barbs or arrows on top, numbers. */
  flow: boolean;
  marks: boolean;
  mark: 'barb' | 'arrow';
  numbers: boolean;
  peaks: boolean;
}

/** A glide the pilot is looking at. */
interface GlideState {
  /** Starts at the open launch, at a turnpoint of the route, or at any spot. */
  from:
    | { readonly kind: 'site' }
    | { readonly kind: 'turn'; readonly index: number }
    | { readonly kind: 'spot'; readonly at: Pos };
  goal: Pos | null;
  /** Metres above the ground at the start, and metres to have left at the end. */
  extra: number;
  spare: number;
  still: boolean;
  back: Pane | null;
}

/** The route on the map. Distances and times are worked out from it, never stored. */
interface RouteState {
  points: readonly Pos[];
  name: string;
  /** Average speed, m/s: through the air, or over the ground. */
  speed: number;
  overGround: boolean;
  /** The turnpoint whose numbers show. */
  selected: number | null;
  /** Slowest, middle and fastest wing of a group, m/s. */
  group: readonly [number, number, number];
  /** Drawing with one finger. */
  drawing: boolean;
  /** What it was before each change, newest last, for undo. */
  past: readonly RouteStep[];
}
interface RouteStep {
  readonly points: readonly Pos[];
  readonly name: string;
  /** A kept route that was removed. */
  readonly removed?: SavedRoute;
}
/** What to keep in view: its points, pixels free around them, and the closest the map may come. */
export interface Frame {
  /** null while they are not known yet. */
  readonly points: () => readonly Pos[] | null;
  readonly pad: number;
  readonly most: number;
}
export interface SavedRoute {
  readonly id: string;
  readonly name: string;
  readonly points: readonly Pos[];
}

/** One short line over the map that leaves by itself: signs for the eye, words for a screen reader. */
export interface Message {
  readonly icon: IconName;
  readonly words: string;
  /** What the eye reads too, where a sign cannot say it. */
  readonly text?: string;
  /** The command that takes it back. */
  readonly undo?: string;
  readonly done: boolean;
}

export interface State {
  /** The hour on the screen. */
  t: number;
  /** A finger moves the time. */
  scrub: boolean;
  play: boolean;

  site: Spot | null;
  want: Wanted | null;
  pane: Pane | null;
  page: LaunchPage | RoutePage | null;
  tall: boolean;
  week: boolean;
  /** The open page, and the pages behind it. */
  full: FullPage | null;
  trail: readonly FullPage[];
  /** A link somebody sent: when, the moment it was meant for if that day is over, epoch ms, and whose limits come back when the map opens. */
  sent: {
    readonly ms: number;
    readonly over: number | null;
    readonly own: { readonly pilot: PilotId; readonly limits: Limits };
  } | null;
  guide: {
    readonly page: GuidePage;
    readonly topic: string | null;
    readonly probe: { readonly id: string; readonly u: number; readonly v: number } | null;
  };
  /** What a report is about. */
  wrong: number;
  /** Pixels a side of the square that will be kept for no signal. */
  cut: number;
  /** The mountains from the side, and the eye standing on launch in there. */
  relief: boolean;
  stand: boolean;
  naming: boolean;
  board: 'mine' | 'view';
  pair: boolean;
  /** On a big screen: the launch covers the map. */
  big: boolean;
  models: boolean;
  /** A cut through the airspace: where, in which direction, and the zone it is about. */
  zone: { readonly at: Pos; readonly azimuth: number; readonly id: string } | null;
  query: string;
  message: Message | null;
  hello: boolean;
  peek: boolean;
  /** Heights above launch or ground instead of above the sea. */
  above: boolean;
  /** What the map keeps in view while the pane changes its height, until a finger moves it. */
  frame: Frame | null;
  glide: GlideState;
  route: RouteState;
  routes: readonly SavedRoute[];

  pilot: PilotId;
  limits: Limits;
  wing: Wing;
  units: Units;
  words: boolean;
  keysOff: boolean;
  still: boolean;
  theme: Theme;
  /** null: the best forecast for the place. */
  model: string | null;
  saved: readonly Spot[];
  /** Where the pilot stood, and when the phone measured it, epoch ms. */
  me: { readonly at: Pos; readonly ms: number } | null;
  map: MapState;
}

const initial = (): State => ({
  t: 12,
  scrub: false,
  play: false,
  site: null,
  want: null,
  pane: null,
  page: null,
  tall: false,
  week: false,
  full: null,
  trail: [],
  sent: null,
  guide: { page: 'sky', topic: null, probe: null },
  wrong: 0,
  cut: 250,
  relief: false,
  stand: false,
  naming: false,
  board: 'mine',
  pair: false,
  big: false,
  models: false,
  zone: null,
  query: '',
  message: null,
  hello: false,
  peek: false,
  above: false,
  frame: null,
  glide: { from: { kind: 'site' }, goal: null, extra: 10, spare: 50, still: false, back: null },
  route: {
    points: [],
    name: '',
    speed: 24 / 3.6,
    overGround: false,
    selected: null,
    group: [5, 22 / 3.6, 7.5],
    drawing: false,
    past: []
  },
  routes: [],
  pilot: 'local',
  limits: { ...PILOTS.local },
  wing: { ...WINGS.std },
  units: METRIC,
  words: false,
  keysOff: false,
  still: false,
  theme: 'stone',
  model: null,
  saved: [],
  me: null,
  map: {
    x: 195_960,
    y: 129_300,
    k: 0.92,
    layer: 'call',
    bare: false,
    fade: 1,
    wind: false,
    height: { kind: 'launch' },
    flow: true,
    marks: false,
    mark: 'barb',
    numbers: false,
    peaks: false,
    launches: true,
    live: false,
    airspace: false,
    rain: true,
    cloud: false,
    meeting: false,
    pressure: false
  }
});

export const S: State = initial();
/** Puts everything back to how a first visit starts, then applies `change`. @internal */
export function reset(change: Partial<State> = {}): void {
  const { map } = S;
  const { map: first, ...rest } = initial();
  /* the map on the page looks at this very object */
  Object.assign(S, rest, change, { map: Object.assign(map, first, change.map) });
}
export const isDark = (): boolean => S.theme === 'slate';
/** The open page of the launch, null while its first one or another pane is open. */
export const launchPage = ({ pane, page }: State): LaunchPage | null =>
  (pane === 'launch' && LAUNCH_PAGES.find(id => id === page)) || null;
