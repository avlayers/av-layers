/**
 * Every command of the app with its argument. The markup writes it as text, `name` or `name:argument`, and `define` gives it its code. The
 * types reject any other text.
 */
import type { SyncPolicy, XcMode, XcPolar, XcShape, XcWindow } from '@av/feed';
import type { Pos, Units } from '@av/pilot';
import type { Theme } from './design.ts';
import type { Drawing, FullPage, GuidePage, LaunchPage, LayerId, Overlay, RoutePage, Span } from './state.ts';

/** A position on the map or a distance on the screen, `x,y`. */
type Pair = `${number},${number}`;
/** `null` stands for no argument. */
interface Arguments {
  /* what is open */
  /** The Back button or Escape: closes what opened last, such as a full page or the layer picker. */
  back: null;
  /** Closes every pane, down to the map. */
  close: null;
  /** Closes the layer picker, or else the open pane, and shows the one below. */
  leave: null;
  /** The pane one size smaller, then `leave`. A pane that folds keeps its head, and the next call opens it again. */
  lower: null;
  step: null;
  /** The pane stays at this stop, counted from below, after a drag. 0 is `leave`. */
  rest: number;
  layers: null;
  show: FullPage;
  /** Closes the full page, and shows the one before it. `all` shows the map. */
  shut: null | 'all';
  charts: null;
  whole: null;
  page: LaunchPage | '';
  'section-read': LaunchPage;
  span: Span;
  guide: GuidePage | `${GuidePage},${string}`;
  'guide-topic': string;

  /* places */
  open: string;
  pin: string;
  here: Pair;
  tap: Pair;
  offer: null;
  near: null;
  'near-fix': null;
  save: null;
  rename: null;
  name: string;
  named: null;
  'name-undo': null;
  search: string;
  'find-near': null;
  'go-first': null;
  'go-launch': `${Pair},${string}`;
  'go-spot': `${Pair},${string}`;
  'go-town': `${Pair},${string}`;
  'go-summit': `${Pair},${string}`;

  /* time */
  play: null;
  now: null;
  later: number;
  day: number;
  'day-by': number;

  /* list of launches */
  board: null;
  list: 'saved' | 'view';
  'list-week': null;
  /** A launch and a day. */
  cell: `${string},${number}`;

  /* map */
  layer: LayerId;
  'next-layer': number;
  'last-layer': null;
  over: Overlay;
  drawn: Drawing;
  bare: null;
  above: null;
  fade: number;
  theme: Theme | '+' | '-';
  photo: null;
  more: 'models' | 'land';
  /** Empty for the best one. */
  model: string;
  'next-model': null;
  zoom: number;
  drag: Pair;

  /* 3D view */
  relief: null;
  stand: null;
  north: null;
  'relief-aim': null;
  'relief-zoom': number;
  'relief-step': Pair;
  'relief-tap': null;
  'relief-play': null;
  'relief-speed': null;
  'relief-mode': 'overview' | 'chase' | 'cockpit' | 'stand' | 'free';
  'relief-anchor': string;
  'relief-menu': 'turnpoints' | 'alerts' | 'options' | '';
  'relief-lift': null;
  'relief-basemap': 'satellite' | 'topo';
  'relief-quality': 'off' | 'low' | 'medium' | 'high';

  /* glide */
  glide: null;
  /** A start, also with its height and time. */
  'glide-from': Pair | `${Pair};${number};${number}`;
  'glide-goal': null;
  'glide-tune': null;
  'glide-wind': null;
  'glide-at': number;
  'glide-rest': null;
  'glide-route': null;
  dial: `${'ratio' | 'speed' | 'sink' | 'startHeight' | 'goalHeight'},${number}`;

  /* route */
  route: null;
  'route-from': null;
  'route-page': RoutePage | '' | null;
  /** Positions, separated by semicolons. */
  'route-set': Pair | `${Pair};${string}`;
  'route-load': string;
  'route-keep': null;
  'route-forget': string;
  /** Keeps the open route offline, or stops. */
  'route-offline': null;
  'route-draw': null;
  'route-undo': null;
  'route-loop': null;
  'route-turn': null;
  'route-clear': null;
  'route-ground': null;
  'route-speed': number;
  /** Empty for none. */
  'route-pick': number | '';
  'route-bend': number;
  'route-drop': null;
  'route-glide': null;
  'route-at': number;
  'route-here': null;
  'route-file': 'xctsk' | 'cup' | 'gpx' | 'kml';
  'route-copy': null;
  /** A task, or one of its alternatives by rank. */
  'route-xc': XcMode | `${XcMode}.${number}`;
  'xc-controlled': null;
  'xc-shape': XcShape;
  'xc-win': XcWindow;
  'xc-start': XcWindow;
  'xc-polar': XcPolar;
  'xc-haz': null;

  /* airspace: a zone, also with a position */
  zone: string;
  'zone-pick': string;
  'zone-next': number;

  /* areas without signal */
  frame: null;
  'area-size': number;
  'area-keep': null;
  'area-refresh': string;
  'area-stop': null;
  'area-retry': null;
  'area-drop': string;
  'area-policy': SyncPolicy;

  /* settings */
  unit: `${keyof Units},${string}`;
  units: null;
  heights: 'agl' | 'msl';
  shade: 'light' | 'dark';
  words: null;
  'single-keys': null;
  'default-limits': null;
  version: string;
  install: null;
  wipe: null;

  /* sharing */
  'send-view': null;
  'send-driver': null;
  'shared-open': null;
  'choose-landing': null;
  'copy-link': string;
  'copy-gps': string;
  /** What has failed. */
  retry: null | string;
}
export type CommandName = keyof Arguments;
/** The argument as text, empty without one. */
export type ArgumentOf<N extends CommandName> = TextOf<Arguments[N]>;
type TextOf<A> = A extends string | number ? `${A}` : '';
type Written<N extends CommandName, A> = A extends string | number ? `${N}:${A}` : N;
/** Stored before it is used, it needs its type: ``const act: Command = `glide-at:${metres}`;`` */
export type Command = { [N in CommandName]: Written<N, Arguments[N]> }[CommandName];
/** The sliders that a finger drags (dom/touch.ts), and the pictures of the route and the glide (map/ride.ts). */
export type SliderName =
  | 'azimuth'
  | 'bar'
  | 'chart'
  | 'chart-buttons'
  | 'column'
  | 'days'
  | 'dial'
  | 'fade'
  | 'glide'
  | 'glide-start'
  | 'height'
  | 'key'
  | 'limit'
  | 'probe'
  | 'route'
  | 'route-speed'
  | 'sky'
  | 'turn'
  | 'weekline';
/** `data-slide`: a slider, with an argument after a colon. */
export type Slide = SliderName | `${SliderName}:${string}`;

/** A position as an argument. */
export const placeText = ([x, y]: Pos): Pair => `${x},${y}`;
