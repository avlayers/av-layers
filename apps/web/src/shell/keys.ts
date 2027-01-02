/**
 * Keyboard shortcuts, loaded beside the forecast. `docs/swap.md` names those that v1 uses for something else, `pages/more/Keys.tsx` lists all.
 */
import {
  act,
  actText,
  update,
  define,
  inPane,
  isIn3d,
  isPaneFull,
  isWide,
  render,
  S,
  unfoldPages,
  type Command
} from '@av/state';
import { sliderOf } from '../dom/touch.ts';
import { pickerCoversTool, tapFor } from '../map/tools.ts';
import { mapStage } from '../map/stage.ts';
import { paneView } from '../parts/panes.ts';

/** Zoom and movement of the map with one key, the movement in px. */
const ZOOM = 1.35;
const STRIDE = 120;
/** The command of a key, or a function that returns it. */
type Commands = Readonly<Record<string, Command | (() => Command)>>;
/** These repeat while the key is held. */
const STEPS: Commands = {
  ArrowRight: 'later:1',
  ArrowLeft: 'later:-1',
  PageDown: 'day-by:1',
  PageUp: 'day-by:-1',
  'Shift ArrowRight': `drag:${-STRIDE},0`,
  'Shift ArrowLeft': `drag:${STRIDE},0`,
  'Shift ArrowUp': `drag:0,${STRIDE}`,
  'Shift ArrowDown': `drag:0,${-STRIDE}`,
  '+': 'zoom:1',
  '=': 'zoom:1',
  '-': 'zoom:-1',
  ',': 'fade:-0.1',
  '.': 'fade:0.1'
};
const KEYS: Commands = {
  n: 'now',
  '/': 'show:search',
  f: () => tapFor(isIn3d() ? 'relief-tap' : `tap:${S.map.x},${S.map.y}`),
  b: 'board',
  g: 'glide',
  x: 'route',
  Enter: () => (isWide() ? 'whole' : 'charts'),
  c: 'whole',
  l: 'layers',
  v: 'last-layer',
  h: 'bare',
  t: 'layer:climb',
  k: 'layer:stars',
  s: 'layer:vertical',
  d: 'layer:xc',
  w: 'over:wind',
  r: 'over:rain',
  o: 'over:cloud',
  i: 'over:pressure',
  z: 'over:airspace',
  '#': 'drawn:numbers',
  j: 'drawn:peaks',
  '3': 'relief',
  e: 'photo',
  '[': 'theme:-',
  ']': 'theme:+',
  m: 'next-model',
  a: 'above',
  u: 'units',
  '?': () => (S.full ? 'shut' : `show:${isWide() ? 'keys' : 'guide'}`)
};
define({
  /** Opens and closes the pages of the open launch. */
  charts() {
    if (inPane() === 'launch') act(`page:${S.page ? '' : S.lastPage}`);
  },
  /** Opens and closes all pages of the open launch at full height. */
  whole() {
    if (S.pane !== 'launch') return;
    update(S, { tall: !isPaneFull(), isPicking: false });
    unfoldPages();
  },
  zoom(steps) {
    const by = ZOOM ** Number(steps);
    if (isIn3d()) act(`relief-zoom:${by}`);
    else mapStage()?.zoom(by);
  },
  /** Moves the map. The 3D view turns to the side, and moves ahead. */
  drag(text) {
    const [dx = 0, dy = 0] = text.split(',').map(Number);
    if (isIn3d()) act(`relief-step:${text}`);
    else mapStage()?.drag(dx, dy);
  }
});
/** Hides the colours of the map while the space bar is held. */
function peek(on: boolean): void {
  if (on === S.isPeeking || (on && S.map.hidesLayer)) return;
  update(S, { isPeeking: on });
  update(S.map, { hidesLayer: on });
}

/** Null leaves the key to the browser. */
type Action = Command | (() => void) | null;
const isPress = (key: string): boolean => key === 'Enter' || key === ' ';
/** In the search the arrow keys move between the field and the results. */
function amongResults(key: string, focus: Element): Action {
  const by = { ArrowDown: 1, ArrowUp: -1 }[key];
  if (S.full !== 'search' || !by) return null;
  const stops = [...document.querySelectorAll<HTMLElement>('.page:not([data-leaving]) :is([data-type=search], .line)')];
  const next = stops[stops.indexOf(focus as HTMLElement) + by];
  return next ? () => next.focus() : null;
}
function onChoice(key: string, target: Element): Action {
  const radio = target.matches('[role=radio]');
  if (!radio && !target.matches('[role=tab]')) return null;
  const by = (radio && { ArrowDown: 1, ArrowUp: -1 }[key]) || { ArrowRight: 1, ArrowLeft: -1 }[key];
  if (!by && key !== 'Home' && key !== 'End') return null;
  const options = [...target.parentElement!.querySelectorAll<HTMLElement>('[role=tab],[role=radio]')];
  const edge = key === 'Home' ? 0 : options.length - 1;
  const next = options[by ? (options.indexOf(target as HTMLElement) + by + options.length) % options.length : edge];
  if (!next) return null;
  return () => {
    next.focus();
    const text = next.dataset['act'] ?? next.dataset['keyAct'];
    if (text && !next.matches('[aria-checked=true],[aria-selected=true]')) actText(text);
  };
}
/** Arrow keys move the focused slider, also after a tap on a button beside it. */
const ARROWS: Readonly<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
function sliderAt(focus: Element): HTMLElement | null {
  const inside = focus.closest('[role=slider]')?.closest<HTMLElement>('[data-slide]');
  if (inside) return inside;
  const beside = focus.closest<HTMLElement>('[data-slide]');
  return beside?.querySelector(':scope > [role=slider]') ? beside : null;
}
function onSlider(key: string, focus: Element): Action {
  const by = ARROWS[key];
  const el = sliderAt(focus);
  const [slider, arg] = (el && sliderOf(el)) ?? [];
  if (!by || !slider?.step) return null;
  return () => {
    slider.step!(by, arg!);
    render();
  };
}
const nothing = (): void => {};
function shortcut(key: string, isRepeat: boolean): Action {
  if (key === ' ') return isRepeat ? nothing : () => peek(true);
  const does = STEPS[key] ?? KEYS[key] ?? KEYS[key.toLowerCase()];
  if (does === undefined) return null;
  if (isRepeat && !(key in STEPS)) return nothing;
  return typeof does === 'string' ? does : does();
}
/** Buttons and links handle Enter and Space themselves; a slider ignores them. */
const isPressed = (key: string, focus: Element): boolean => isPress(key) && focus.matches('button,a,[role=slider]');
/** Enter and Space on an element that only has the role of a button. */
function onDrawing(key: string, focus: Element): Action {
  const { act: text } = (focus as HTMLElement).dataset;
  return isPress(key) && focus.matches('[role=button]') && text ? () => actText(text) : null;
}
/** Only `?` works on a full page. Letters can be turned off in the settings. */
const isShortcut = (key: string): boolean => (!S.full || key === '?') && (key.length > 1 || !S.hasNoLetterKeys);
/** The key as in `KEYS`: the Latin letter on a Cyrillic or Greek keyboard, and `Shift` before an arrow. */
function nameOf({ key, code, shiftKey }: KeyboardEvent): string {
  if (key.length === 1 && key > '\u036f' && code.startsWith('Key')) return code.slice(3).toLowerCase();
  return shiftKey && key.startsWith('Arrow') ? `Shift ${key}` : key;
}
/** Undo. With Shift it means redo, which there is not. */
function withControl({ key, shiftKey }: KeyboardEvent): Action {
  const undo = S.full || pickerCoversTool() ? undefined : paneView(S.pane)?.undo;
  return key === 'z' && !shiftKey && undo ? undo : null;
}
function onControl(key: string, target: Element): Action {
  return amongResults(key, target) ?? onChoice(key, target) ?? onSlider(key, target) ?? onDrawing(key, target);
}
export function shortcutFor(event: KeyboardEvent, target: Element): Action {
  const key = nameOf(event);
  if (target.matches('input,textarea')) return amongResults(key, target);
  if (event.metaKey || event.ctrlKey) return withControl(event);
  if (event.altKey) return null;
  const own = onControl(key, target);
  if (own || isPressed(key, target)) return own;
  return isShortcut(key) ? shortcut(key, event.repeat) : null;
}
export function listenForRelease(): void {
  document.addEventListener('keyup', ({ key }) => {
    if (key === ' ') peek(false);
  });
  addEventListener('blur', () => peek(false));
}
