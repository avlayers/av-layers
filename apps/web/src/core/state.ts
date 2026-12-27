/** The state of the app: one plain object. The screen is drawn from it, and commands change it. */
import type { FieldId, WindHeight } from '@av/feed';
import type { View } from '@av/map';
import {
  DEFAULT_LIMITS,
  DEFAULT_WING,
  kmh,
  latLon,
  METRIC,
  type LatLon,
  type Limits,
  type Pos,
  type Spot,
  type Units,
  type ValueRange,
  type Wing
} from '@av/pilot';
import { MINUTE_MS } from '@av/sky/math';
import { land, landUnderLayer, plainLand, type LandName, type LandTheme } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';

export type Pane = 'launch' | 'board' | 'layers' | 'glide' | 'route' | 'zone' | 'frame';
interface PanePlace {
  /** It draws on the flat map, so the 3D view closes. */
  readonly drawsOnMap?: true;
  /** It changes the map of the pane below, which stays on it and gets its taps. */
  readonly isPicker?: true;
}
const PANES: Readonly<Record<Pane, PanePlace>> = {
  launch: {},
  board: {},
  layers: { isPicker: true },
  glide: {},
  route: {},
  zone: {},
  frame: { drawsOnMap: true }
};
const isPane = (pane: Pane | null, is: keyof PanePlace): boolean => pane !== null && PANES[pane][is] === true;
export const drawsOnMap = (pane: Pane | null): boolean => isPane(pane, 'drawsOnMap');
export const isPicker = (pane: Pane | null): boolean => isPane(pane, 'isPicker');
/** Pages of a launch, in the order of its tabs. */
export const LAUNCH_PAGES = ['windgram', 'meteogram', 'sounding', 'models', 'runs', 'info'] as const;
export type LaunchPage = (typeof LAUNCH_PAGES)[number];
export const ROUTE_PAGES = ['legs', 'wave', 'send', 'saved'] as const;
export type RoutePage = (typeof ROUTE_PAGES)[number];
/** Pages that cover the whole screen. */
export const FULL_PAGES = [
  'search',
  'settings',
  'share',
  'pickup',
  'shared',
  'offline',
  'guide',
  'keys',
  'sources',
  'privacy',
  'install'
] as const;
export type FullPage = (typeof FULL_PAGES)[number];
export const GUIDE_PAGES = ['windgram', 'examples', 'symbols', 'map', 'accuracy', 'controls'] as const;
export type GuidePage = (typeof GUIDE_PAGES)[number];
/** Rain, storms and low cloud are drawn as signs, not in colours. */
export type LayerId = 'call' | 'speed' | Exclude<FieldId, 'rain' | 'rise' | 'storm' | 'low-cloud'>;
/** Overlays of the map, in the order of their buttons. */
export const OVERLAYS = ['launches', 'wind', 'rain', 'cloud', 'airspace', 'meeting', 'pressure'] as const;
export type Overlay = (typeof OVERLAYS)[number];

/** A requested place that is still loading. */
export interface RequestedPlace extends LatLon {
  readonly name?: string;
  readonly aloft?: number;
}

/** The moment of an opened link, and the time and the time zone in which it is shown. */
export interface LinkedMoment {
  /** Epoch ms. */
  readonly ms: number;
  readonly place: LatLon;
  /** Not only the nearest full hour. */
  readonly isExact: boolean;
  readonly t: number;
  readonly zone: string;
}

/** Range of the opacity of the colours. */
export const OPACITY: ValueRange = [0.15, 1];
export interface MapState extends Record<Overlay, boolean>, View {
  layer: LayerId;
  /** Shows the calls while `layer` keeps the selection. */
  hidesLayer: boolean;
  /** Opacity of the colours. */
  opacity: number;
  height: WindHeight;
  /** Styles of the wind: moving lines, marks and numbers. */
  flow: boolean;
  marks: boolean;
  numbers: boolean;
  peaks: boolean;
}

interface GlideState {
  /** The start, and its launch if it is one that was open. Null before the first glide. */
  from: { readonly at: Pos; readonly spot: Spot | null } | null;
  goal: Pos | null;
  /** Height above the ground at the start, and the least height at the goal, m. */
  startHeight: number;
  goalHeight: number;
  /** Distance of the wing from the start, m; null until it is moved. */
  along: number | null;
  still: boolean;
  /** The wing of a link; null for the one of the pilot. */
  wing: Wing | null;
}

/** The open route. Distances and times are calculated from it (route/flight.ts). */
interface RouteState {
  points: readonly Pos[];
  name: string;
  /** Average speed with the climbs, m/s: in still air, or over the ground with `overGround`. */
  speed: number;
  overGround: boolean;
  /** The speed of the pilot, while the route of a link is open. */
  own: Pick<RouteState, 'speed' | 'overGround'> | null;
  /** Index of the selected turnpoint. */
  selected: number | null;
  /** Distance of the wing from the start, m; null until it is moved. */
  along: number | null;
  /** Drawing by hand is on. */
  drawing: boolean;
  /** The line or a turnpoint is being dragged. */
  isDragged: boolean;
  /** Earlier versions for undo, newest last. */
  history: readonly RouteStep[];
}
export interface RouteStep {
  readonly points: readonly Pos[];
  readonly name: string;
  readonly along: number | null;
  /** The saved route that this step deleted. */
  readonly removed?: SavedRoute;
}
/** What the map shows of a pane that opens: points, the space around them, px, and the greatest scale, px per unit. */
export interface Extent {
  /** Null while they are loading. */
  readonly points: () => readonly Pos[] | null;
  readonly pad: number;
  readonly max: number;
}
export interface SavedRoute {
  readonly id: string;
  readonly name: string;
  readonly points: readonly Pos[];
}

/** Numbers of days that the windgram can have. */
export const SPANS = [1, 3] as const;
export type Span = (typeof SPANS)[number];

/** What a pane shows. */
type Shown = Pick<State, 'page' | 'tall' | 'folded' | 'span' | 'site' | 'glide' | 'zone'>;
/** A section of the map to return to. */
interface Section extends Readonly<View> {
  /** The pilot has moved the map since: it stays, unless the pane that opens again has a place out of sight. */
  readonly isLeft?: boolean;
}
/** A pane under the open one, and how it was left. */
export interface Opener {
  readonly pane: Pane;
  readonly shown: Shown;
  /** The section of the map. */
  readonly view: Section;
  /** Its time, if the open pane started with another one. */
  readonly t: number | null;
}
/** A toast: an icon and, for screen readers, words. */
export interface Message {
  readonly icon: IconName;
  readonly words: string;
  /** Visible text beside the icon. */
  readonly text?: string;
  /** Command that undoes the change. */
  readonly undo?: string;
  readonly done: boolean;
}

export interface State {
  /** The current time in hours of the app's clock (core/time.ts). */
  t: number;
  /** The time is being dragged. */
  scrub: boolean;
  play: boolean;

  site: Spot | null;
  requested: RequestedPlace | null;
  /** The open pane, and the ones it was opened from. */
  pane: Pane | null;
  paneHistory: readonly Opener[];
  page: LaunchPage | RoutePage | null;
  /** The pane has its full height. In the wide layout a launch has all its charts, over the whole map. */
  tall: boolean;
  /** Only the head of the pane shows. */
  folded: boolean;
  /** The rows of the list have seven days. Else they have the hours of the open day. */
  week: boolean;
  /** Days in the windgram. */
  span: Span;
  /** The height of the values above the charts of a launch, m; null at the altitude of the wind on the map. */
  probe: number | null;
  /** The open full page, and the ones it was opened from. */
  full: FullPage | null;
  fullHistory: readonly FullPage[];
  linked: LinkedMoment | null;
  /** The shared forecast that is open: when it was sent, epoch ms. */
  sent: { readonly ms: number } | null;
  guide: {
    readonly page: GuidePage;
    /** The heading at which the page opens. */
    readonly part: string | null;
    readonly topic: string | null;
    readonly probe: { readonly id: string; readonly u: number; readonly v: number } | null;
  };
  /** Side of the square to save for offline use, px. */
  areaSize: number;
  /** The 3D view. While it closes it tilts back to the map. */
  relief: 'open' | 'closing' | null;
  /** The 3D view is the view from launch. */
  fromLaunch: boolean;
  /** Where a command has moved the 3D view, away from what is open. */
  looksAt: Pos | null;
  naming: boolean;
  /** The open list; null until the pilot selects one. */
  board: 'saved' | 'view' | null;
  /** Wide layout: the list of launches is open beside the map. */
  hasList: boolean;
  models: boolean;
  /** The cut through the airspace: its place, its direction, degrees, and the selected zone. */
  zone: { readonly at: Pos; readonly azimuth: number; readonly id: string } | null;
  query: string;
  message: Message | null;
  showsNames: boolean;
  /** The colours of the map are hidden while a key is held. */
  isPeeking: boolean;
  /** Heights AGL. Else they are MSL. */
  above: boolean;
  /** Until the pilot moves the map. */
  extent: Extent | null;
  /** The map moves to this section with the next draw. */
  returnsTo: Section | null;
  /** The section before the first pane opened, until the pilot moves the map. */
  cameFrom: Section | null;
  glide: GlideState;
  route: RouteState;
  routes: readonly SavedRoute[];

  /** The pilot has changed a limit. */
  hasLimits: boolean;
  /** The limits of the pilot. Those in use can be others: `limitsNow` in limits.ts. */
  limits: Limits;
  /** The limits in the opened link. */
  senderLimits: Limits | null;
  wing: Wing;
  units: Units;
  words: boolean;
  hasNoLetterKeys: boolean;
  still: boolean;
  theme: LandName;
  /** Null selects the best model for the place. */
  model: string | null;
  saved: readonly Spot[];
  /** The position of the pilot and its time, epoch ms. */
  me: { readonly at: Pos; readonly ms: number } | null;
  map: MapState;
}

export const NEW_GLIDE: GlideState = {
  from: null,
  goal: null,
  startHeight: 10,
  goalHeight: 50,
  along: null,
  still: false,
  wing: null
};
/** The first view: how high the lift goes, and the wind. */
export const NEW_MAP: State['map'] = {
  x: 195_960,
  y: 129_300,
  k: 0.92,
  layer: 'top',
  hidesLayer: false,
  opacity: 1,
  wind: true,
  height: { kind: 'surface' },
  flow: true,
  marks: false,
  numbers: false,
  peaks: false,
  launches: true,
  airspace: false,
  rain: true,
  cloud: false,
  meeting: true,
  pressure: false
};
const initial = (): State => ({
  t: 12,
  scrub: false,
  play: false,
  site: null,
  requested: null,
  pane: null,
  paneHistory: [],
  page: null,
  tall: false,
  folded: false,
  week: false,
  span: 1,
  probe: null,
  full: null,
  fullHistory: [],
  linked: null,
  sent: null,
  guide: { page: 'windgram', part: null, topic: null, probe: null },
  areaSize: 250,
  relief: null,
  fromLaunch: false,
  looksAt: null,
  naming: false,
  board: null,
  hasList: false,
  models: false,
  zone: null,
  query: '',
  message: null,
  showsNames: false,
  isPeeking: false,
  above: false,
  extent: null,
  returnsTo: null,
  cameFrom: null,
  glide: { ...NEW_GLIDE },
  route: {
    points: [],
    name: '',
    speed: kmh(24),
    overGround: false,
    own: null,
    selected: null,
    along: null,
    drawing: false,
    isDragged: false,
    history: []
  },
  routes: [],
  hasLimits: false,
  limits: DEFAULT_LIMITS,
  senderLimits: null,
  wing: DEFAULT_WING,
  units: METRIC,
  words: false,
  hasNoLetterKeys: false,
  still: false,
  theme: plainLand,
  model: null,
  saved: [],
  me: null,
  map: { ...NEW_MAP }
});

export const S: State = initial();
/** `Object.assign` with a type check, for changes to several fields. */
export const assign = <T extends object>(target: T, values: Partial<T>): void => {
  Object.assign(target, values);
};
/** Puts everything back to how a first visit starts, then applies `change`. @internal */
export function reset(change: Partial<State> = {}): void {
  /* the map on the page reads this object, so it is not replaced */
  const { map } = S;
  assign(map, { ...NEW_MAP, ...change.map });
  assign(S, { ...initial(), ...change, map });
}
/** The layer on the map, or null. */
export const shownLayer = (): Exclude<LayerId, 'call'> | null =>
  S.map.hidesLayer || S.map.layer === 'call' ? null : S.map.layer;
export const landNow = (): LandTheme => (shownLayer() ? landUnderLayer : land)[S.theme];
/** Whether the pages of the app are dark, and whether the land on the map is. */
export const isDarkPage = (): boolean => land[S.theme].pages === 'dark';
export const isDarkMap = (): boolean => landNow().isDark;
/** The open pane, or the one below a picker, which is still in use. */
export const usedPane = ({ pane, paneHistory }: State): Pane | null =>
  isPicker(pane) ? (paneHistory.at(-1)?.pane ?? null) : pane;
/** Its page. */
export const usedPage = ({ pane, page, paneHistory }: State): State['page'] =>
  isPicker(pane) ? (paneHistory.at(-1)?.shown.page ?? null) : page;
/** The place with an open pane. */
export const openPlace = (state: State): Spot | null => (usedPane(state) === 'launch' ? state.site : null);
/** The open page of the launch, null while its first one or another pane is open. */
export const launchPage = (state: State): LaunchPage | null =>
  (usedPane(state) === 'launch' && LAUNCH_PAGES.find(id => id === usedPage(state))) || null;

/** The wing of the open glide. */
export const glideWing = ({ glide, wing }: State): Wing => glide.wing ?? wing;

/** The open place, also while it is loading, or else the centre of the map. */
export const middle = (): LatLon => S.requested ?? S.site ?? latLon([S.map.x, S.map.y]);
/** Greatest age of a position of the device, ms. */
const POSITION_MS = 10 * MINUTE_MS;
export const hasPosition = (): boolean => S.me !== null && Date.now() - S.me.ms < POSITION_MS;
export const isIn3d = (): boolean => S.relief === 'open';
