/** The state of the app: one plain object. The screen is drawn from it, and commands change it. */
import type { FieldId, Run, WindHeight, XcEstimate, XcMode, XcOptions, XcPolar, XcShape, XcWindow } from '@av/feed';
import {
  DEFAULT_LIMITS,
  DEFAULT_ROUTE_SPEED,
  DEFAULT_WING,
  GLIDE_HEIGHTS_M,
  latLon,
  METRIC,
  xy,
  type LatLon,
  type Limits,
  type Pos,
  type Spot,
  type Units,
  type ValueRange,
  type View,
  type Wing
} from '@av/pilot';
import { MINUTE_MS } from '@av/air/math';
import type { Command } from './commands.ts';
import type { SignName, Theme } from './design.ts';

export type Pane = 'launch' | 'board' | 'glide' | 'route' | 'zone' | 'frame';
/** Pages of a launch, in the order of its tabs. */
export const LAUNCH_PAGES = ['windgram', 'meteogram', 'sounding', 'models', 'runs', 'info'] as const;
export type LaunchPage = (typeof LAUNCH_PAGES)[number];
export const ROUTE_PAGES = ['legs', 'xc', 'wave', 'send', 'saved'] as const;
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
export const GUIDE_PAGES = ['symbols', 'windgram', 'map', 'examples', 'controls', 'accuracy'] as const;
export type GuidePage = (typeof GUIDE_PAGES)[number];
/** Rain, storms and low cloud are drawn as signs, not in colours. */
export type LayerId = 'call' | 'speed' | 'xc' | Exclude<FieldId, 'rain' | 'rise' | 'storm' | 'low-cloud'>;
/** Overlays of the map, in the order of their buttons. */
export const OVERLAYS = ['launches', 'wind', 'rain', 'cloud', 'airspace', 'meeting', 'pressure'] as const;
export type Overlay = (typeof OVERLAYS)[number];
/** Drawing options for the wind and the values on the map. */
export const DRAWINGS = ['flow', 'marks', 'speeds', 'numbers', 'peaks'] as const;
export type Drawing = (typeof DRAWINGS)[number];

/** A requested place that is still loading. */
export interface RequestedPlace extends LatLon {
  readonly name?: string;
  readonly aloft?: number;
}

export interface SenderLimits extends Limits {
  /** Wind unit used for the sender's verdict. */
  readonly unit: Units['wind'];
}

/** The moment of an opened link, and the time and the time zone in which it is shown. */
export interface LinkedMoment {
  /** Epoch ms. */
  readonly ms: number;
  readonly place: LatLon;
  /** Not only the nearest full hour. */
  readonly isExact: boolean;
  /** The route points or glide goal opened by a driver link. */
  readonly pickup?: readonly Pos[] | Pos | null;
  /** The arrival that the driver link stated, epoch ms. Only for its departure. */
  readonly arrival?: number | null;
  readonly t: number;
  readonly zone: string;
}

export interface XcState extends XcOptions {
  readonly hatches: boolean;
  readonly start: XcWindow;
}
/** Range of the opacity of the colours. */
export const OPACITY: ValueRange = [0.15, 1];
export interface MapState extends Record<Overlay | Drawing, boolean>, View {
  layer: LayerId;
  /** Shows the calls while `layer` keeps the selection. */
  hidesLayer: boolean;
  /** Opacity of the colours. */
  opacity: number;
  height: WindHeight;
}

/** What a pilot sets once for all glides: the wing, and the least height at a goal, m above the ground. */
export interface GlideSettings extends Wing {
  readonly goalHeight: number;
}
interface GlideState {
  /** The start, and its launch if it is one that was open. Null before the first glide. */
  from: { readonly at: Pos; readonly spot: Spot | null; readonly pending?: RequestedPlace } | null;
  goal: Pos | null;
  /** m above the ground. */
  startHeight: number;
  /** Distance of the wing from the start, m; null until it is moved. */
  along: number | null;
  /** The glide is calculated in still air, without the forecast wind. */
  isWindless: boolean;
  /** The dials are open beside a goal. Without a goal they always are. */
  tuned: boolean;
  /** The settings of a link; null for those of the pilot. */
  wing: GlideSettings | null;
}

export const NO_SCHEDULE = {
  legSpeeds: null,
  launchDwellS: 0,
  scheduledStartMs: null,
  scheduledRun: null,
  scheduledPolar: null,
  suggestedMode: null
};

/** The open route. Distances and times are calculated from it (route/flight.ts). */
export interface RouteState {
  /** Search choice for this visit. A link can only carry the warning on the selected line. */
  includeControlled?: XcEstimate['controlled'];
  controlled?: XcEstimate['controlled'];
  points: readonly Pos[];
  /** Average speed with the climbs, m/s: in still air, or over the ground with `overGround`. */
  speed: number;
  overGround: boolean;
  /** The speed of the pilot, while the route of a link or XC suggestion is open. */
  own: Pick<RouteState, 'speed' | 'overGround'> | null;
  /** Per-leg achieved ground speeds from an XC schedule or link, m/s; null when none is active. */
  legSpeeds: readonly number[] | null;
  /** Launch thermal climb-out dwell before Leg 1 cruise begins, s. */
  launchDwellS: number;
  /** Departure epoch ms for which `legSpeeds` and `launchDwellS` were computed; null if none. */
  scheduledStartMs: number | null;
  /** Forecast run for which an XC suggestion was computed; null for manual lines. */
  scheduledRun: Pick<Run, 'model' | 'cycle' | 'buildId'> | null;
  /** Wing polar used for an XC suggestion; null for manual lines. */
  scheduledPolar: XcPolar | null;
  /** Suggested XC mode currently applied (`fai`, `flat`, `oar`, `open`), or null. */
  suggestedMode: XcMode | null;
  /** Index of the selected turnpoint. */
  selected: number | null;
  /** Distance of the wing from the start, m; null until it is moved. */
  along: number | null;
  /** Drawing by hand is on. */
  drawing: boolean;
  /** The route has only its start, which was chosen: the next tap on the map sets the goal. */
  given: boolean;
  /** The committed line during a drag preview. */
  beforeDrag: RouteLine | null;
  /** Earlier versions for undo, newest last. */
  history: readonly RouteStep[];
}
type RouteLine = Readonly<Pick<RouteState, 'points' | 'controlled' | 'along' | 'given'>>;
type Timing = Readonly<Pick<RouteState, 'speed' | 'overGround' | 'own' | keyof typeof NO_SCHEDULE>>;
export type RouteStep =
  | { readonly kind: 'line'; readonly line: RouteLine; readonly timing?: Timing; readonly t?: number }
  | { readonly kind: 'timing'; readonly timing: Timing }
  | { readonly kind: 'removal'; readonly removed: SavedRoute; readonly index: number };
/** What the map shows of a pane that opens: points, the space around them, px, and the greatest scale, px per unit. */
export interface Extent {
  /** Null while they are loading. */
  readonly points: () => readonly Pos[] | null;
  readonly pad: number;
  readonly max: number;
}
export interface SavedRoute {
  readonly controlled?: XcEstimate['controlled'];
  readonly id: string;
  readonly name: string;
  readonly points: readonly Pos[];
}

/** Numbers of days that the windgram can have. */
export const SPANS = [1, 3] as const;
export type Span = (typeof SPANS)[number];

/** What a pane shows, and returns to. */
const SHOWN = [
  ...(['page', 'tall', 'isFolded', 'span', 'probe', 'site', 'requested', 'glide', 'zone'] as const),
  ...(['fromLaunch', 'isOverRelief'] as const)
] as const;
type Shown = Pick<State, (typeof SHOWN)[number]>;
export const shownNow = (): Shown => Object.fromEntries(SHOWN.map(key => [key, S[key]])) as Shown;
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
  /** A route keeps the instant and clock of its departure under an arrival forecast. */
  readonly departure?: Pick<LinkedMoment, 'ms' | 'place'> & {
    readonly points: readonly Pos[];
    readonly linked: LinkedMoment | null;
  };
  /** Its time, if the open pane started with another one. */
  readonly t: number | null;
}
/** A toast: an icon and, for screen readers, words. */
export interface Message {
  readonly icon: SignName;
  readonly words: string;
  /** Command that undoes the change. */
  readonly undo?: Command | undefined;
}

export interface State {
  /** The current time in hours of the app's clock (time.ts). */
  t: number;
  /** The time is being dragged. */
  scrub: boolean;
  play: boolean;

  site: Spot | null;
  requested: RequestedPlace | null;
  /** The launches that have been open, the last one first. */
  visited: readonly Spot[];
  /** The launch whose hours the time bar has while none is open, for as long as it is on the map: the one that was open last, or was in the middle. */
  lastSite: Spot | null;
  /** The launch that has them while that one is not on the map. It stays as long as it is there itself. */
  standInSite: Spot | null;
  /** The open pane, and the ones it was opened from. */
  pane: Pane | null;
  paneHistory: readonly Opener[];
  page: LaunchPage | RoutePage | null;
  /** The page of a launch before its pane was lowered to the picture of the hour. It opens again with it. */
  lastPage: LaunchPage;
  /** The pane has its full height. In the wide layout a launch has all its charts, over the whole map. */
  tall: boolean;
  /** Only the head of the pane shows. */
  isFolded: boolean;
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
  relief: 'open' | null;
  /** The open pane was opened in the 3D view. A step back closes what was opened last. */
  isOverRelief: boolean;
  /** The 3D view is the view from launch. */
  fromLaunch: boolean;
  /** Where a command has moved the 3D view, away from what is open. */
  reliefTarget: Pos | null;
  /** The new name of the open saved place while it is being named; null at other times. */
  nameDraft: { readonly name: string } | null;
  /** The open list; null until the pilot selects one. */
  board: 'saved' | 'view' | null;
  /** Wide layout: the list of launches is open beside the map. */
  hasList: boolean;
  /** The layer picker is open: over the pane on a phone, beside it in the wide layout. The pane stays as it is, and keeps the map. */
  isPicking: boolean;
  /** The part of the picker that is unfolded. */
  more: 'models' | 'land' | null;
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
  senderLimits: SenderLimits | null;
  wing: GlideSettings;
  units: Units;
  words: boolean;
  hasNoLetterKeys: boolean;
  /** Tests turn animations off. Views ask `isStill`, which also reads the setting of the device. */
  hasNoMotion: boolean;
  theme: Theme;
  /** Null selects the best model for the place. */
  model: string | null;
  saved: readonly Spot[];
  /** The position of the pilot and its time, epoch ms. */
  me: { readonly at: Pos; readonly ms: number } | null;
  xc: XcState;
  map: MapState;
}

export const NEW_XC: XcState = { shape: 'open', window: 'day', polar: 'pg-sport', hatches: true, start: 'day' };
export const XC_SHAPES: readonly XcShape[] = ['open', 'triangle'];
export const XC_WINDOWS: readonly XcWindow[] = ['hour', 'day'];
export const XC_WING_NAMES: Readonly<Record<XcPolar, string>> = {
  'pg-club': 'Club',
  'pg-sport': 'Sport',
  'pg-comp': 'Comp',
  'hang-glider': 'HG'
};

export const NEW_GLIDE: GlideState = {
  from: null,
  goal: null,
  startHeight: GLIDE_HEIGHTS_M.slope,
  along: null,
  isWindless: false,
  tuned: false,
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
  speeds: false,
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
  visited: [],
  lastSite: null,
  standInSite: null,
  pane: null,
  paneHistory: [],
  page: null,
  lastPage: 'windgram',
  tall: false,
  isFolded: false,
  week: false,
  span: 1,
  probe: null,
  full: null,
  fullHistory: [],
  linked: null,
  sent: null,
  guide: { page: 'symbols', part: null, topic: null, probe: null },
  areaSize: 0,
  relief: null,
  isOverRelief: false,
  fromLaunch: false,
  reliefTarget: null,
  nameDraft: null,
  board: null,
  hasList: false,
  isPicking: false,
  more: null,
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
    speed: DEFAULT_ROUTE_SPEED,
    overGround: false,
    own: null,
    ...NO_SCHEDULE,
    selected: null,
    along: null,
    drawing: false,
    given: false,
    beforeDrag: null,
    history: []
  },
  routes: [],
  hasLimits: false,
  limits: DEFAULT_LIMITS,
  senderLimits: null,
  wing: { ...DEFAULT_WING, goalHeight: GLIDE_HEIGHTS_M.goal },
  units: METRIC,
  words: false,
  hasNoLetterKeys: false,
  hasNoMotion: false,
  theme: 'stone',
  model: null,
  saved: [],
  me: null,
  xc: { ...NEW_XC },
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
/** Whether the map shows the wind: drawn, or as its colours. */
export const isWindShown = (): boolean => S.map.wind || shownLayer() === 'speed';
/** The place with an open pane. */
export const openPlace = ({ pane, site }: State): Spot | null => (pane === 'launch' ? site : null);
/** The open page of the launch, null while its first one or another pane is open. */
export const launchPage = ({ pane, page }: State): LaunchPage | null =>
  (pane === 'launch' && LAUNCH_PAGES.find(id => id === page)) || null;

/** The speed of the pilot for routes. The route of a link can have another one. */
export const ownSpeed = ({ route }: State): Pick<RouteState, 'speed' | 'overGround'> => {
  const { speed, overGround } = route.own ?? route;
  return { speed, overGround };
};
/** The settings of the open glide. */
export const glideWing = ({ glide, wing }: State): GlideSettings => glide.wing ?? wing;

/** Discard only the preview. A cancelled edit never enters undo history. */
export function cancelRouteDrag(): void {
  const { beforeDrag } = S.route;
  if (beforeDrag) assign(S.route, { ...beforeDrag, beforeDrag: null });
}

/** A new line or glide goal replaces the plan from a driver link. */
export function pickupPlan(): readonly Pos[] | Pos | null {
  if (S.pane === 'route') return S.route.points;
  return S.pane === 'glide' ? S.glide.goal : null;
}
/** A place keeps its coordinates through terrain and launch lookup. */
type Selection = RequestedPlace | Spot;
export const selectedPlace = (state: State): Selection | null => state.requested ?? openPlace(state);
/** The open place, also while it is loading, or else the centre of the map. */
export const middle = (): LatLon => selectedPlace(S) ?? latLon([S.map.x, S.map.y]);
/** A flight uses the selected point, including a pending pin, before any fallback. */
export function flightOrigin(fallback?: () => Spot | null): Pos {
  const place = selectedPlace(S);
  if (!place) return fallback?.()?.at ?? [S.map.x, S.map.y];
  return 'at' in place ? place.at : xy(place.lat, place.lon);
}
/** The place whose time zone the clock shows: the start of the open route or glide, or else `middle()`. */
export function clockPlace(): LatLon {
  if (S.pane === 'route') {
    const start = S.route.beforeDrag?.points[0] ?? S.route.points[0];
    if (start) return latLon(start);
  }
  if (S.pane === 'glide' && S.glide.from) return S.glide.from.spot ?? latLon(S.glide.from.at);
  return middle();
}
/** Greatest age of a position of the device, ms. */
const POSITION_MS = 10 * MINUTE_MS;
export const positionNow = (): Pos | null => (S.me && Date.now() - S.me.ms < POSITION_MS ? S.me.at : null);
export const isIn3d = (): boolean => S.relief === 'open';
