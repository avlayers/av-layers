/** Keyboard shortcuts, the same as in v1. `pages/more/Keys.tsx` lists them. */
import { drawNow, render } from '../core/frames.ts';
import { act, define } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { sliderOf } from '../core/touch.ts';
import { mapStage } from '../map/MapView.tsx';
import { paneView } from '../parts/panes.ts';

/** Zoom and movement of the map with one key, the movement in px. */
const ZOOM = 1.35;
const STRIDE = 120;
/** The command of a key, or a function that returns it. */
const KEYS: Readonly<Record<string, string | (() => string)>> = {
  ArrowRight: 'later:1',
  ArrowLeft: 'later:-1',
  PageDown: 'day-by:1',
  PageUp: 'day-by:-1',
  n: 'now',
  '/': 'show:find',
  f: () => (S.relief ? 'relief-tap' : `tap:${S.map.x},${S.map.y}`),
  b: 'board',
  g: 'glide',
  x: 'route',
  Enter: () => (isWide() ? 'big' : 'charts'),
  c: () => (isWide() ? 'big' : 'whole'),
  l: 'layers',
  v: 'last-layer',
  h: 'bare',
  p: 'bare',
  s: () => `layer:${S.map.layer === 'vertical' ? 'climb' : 'vertical'}`,
  z: 'over:airspace',
  w: 'over:wind',
  i: 'over:live',
  k: 'drawn:numbers',
  j: 'drawn:peaks',
  ',': 'fade:-0.1',
  '.': 'fade:0.1',
  e: () => `theme:${S.theme === 'sat' ? 'stone' : 'sat'}`,
  '[': 'theme:-',
  ']': 'theme:+',
  m: 'next-model',
  a: 'above',
  u: 'units',
  '+': 'zoom:1',
  '=': 'zoom:1',
  '-': 'zoom:-1',
  'Shift ArrowRight': `drag:${-STRIDE},0`,
  'Shift ArrowLeft': `drag:${STRIDE},0`,
  'Shift ArrowUp': `drag:0,${STRIDE}`,
  'Shift ArrowDown': `drag:0,${-STRIDE}`,
  '?': () => (S.full ? 'shut' : `show:${isWide() ? 'keys' : 'guide'}`)
};
define({
  /** Opens and closes the pages of the open launch. */
  charts() {
    if (S.pane === 'launch') act(S.page ? 'page:' : 'page:why');
  },
  /** Opens and closes all pages of the open launch at full height. */
  whole() {
    if (S.pane !== 'launch') return;
    S.tall = !S.tall;
    S.page ??= 'sky';
  },
  zoom(steps) {
    const by = ZOOM ** Number(steps);
    if (S.relief) act(`relief-zoom:${by}`);
    else mapStage()?.zoom(by);
  },
  /** Moves the map, or turns the 3D view. */
  drag(text) {
    const [dx = 0, dy = 0] = text.split(',').map(Number);
    if (S.relief) act(`relief-turn:${text}`);
    else mapStage()?.drag(dx, dy);
  },
  /** Closes the topmost part. */
  back() {
    if (S.naming) return act('named');
    if (S.full) return act('shut');
    if (S.relief) return act('relief');
    if (S.isLarge) return act('big');
    if (S.tall) {
      S.tall = false;
      return;
    }
    if (S.page) {
      S.page = null;
      S.week = false;
      return;
    }
    act('leave');
  }
});
/** Hides the colours of the map while the space bar is held. */
function peek(on: boolean): void {
  if (on === S.isPeeking || (on && S.map.hidesLayer)) return;
  S.isPeeking = on;
  S.map.hidesLayer = on;
  render();
}

/** Null leaves the key to the browser. */
type Action = (() => void) | null;
const command = (text: string) => (): void => {
  act(text);
};
const isPress = (key: string): boolean => key === 'Enter' || key === ' ';
function whileTyping({ key, isComposing }: KeyboardEvent): Action {
  if (isComposing) return null;
  if (key === 'Escape') return command('back');
  return key === 'Enter' && S.naming ? command('named') : null;
}
/** Arrow keys move the focused slider. */
const STEPS: Readonly<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
function onSlider(key: string, focus: Element): Action {
  const by = STEPS[key];
  const el = focus.closest<HTMLElement>('[role=slider]');
  const [slider, arg] = (el && sliderOf(el)) ?? [];
  if (!by || !slider?.step) return null;
  return () => {
    slider.step!(by, arg!);
    render();
  };
}
function shortcut(key: string, isRepeat: boolean): Action {
  if (key === ' ')
    return () => {
      if (!isRepeat) peek(true);
    };
  const does = KEYS[key] ?? KEYS[key.toLowerCase()];
  if (does === undefined) return null;
  return command(typeof does === 'string' ? does : does());
}
/** Buttons and links handle Enter and Space themselves; a slider ignores them. */
const isPressed = (key: string, focus: Element): boolean => isPress(key) && focus.matches('button,a,[role=slider]');
/** Enter and Space on an element that only has the role of a button. */
function onDrawing(key: string, focus: Element): Action {
  const { act: text } = (focus as HTMLElement).dataset;
  return isPress(key) && focus.matches('[role=button]') && text ? command(text) : null;
}
/** Only `?` works on a full page. Letters can be turned off in the settings. */
const isShortcut = (key: string): boolean => (S.full ? key === '?' : key.length > 1 || !S.hasNoLetterKeys);
/** The key as in `KEYS`: the Latin letter on a Cyrillic or Greek keyboard, and `Shift` before an arrow. */
function nameOf({ key, code, shiftKey }: KeyboardEvent): string {
  if (key.length === 1 && key > '\u036f' && code.startsWith('Key')) return code.slice(3).toLowerCase();
  return shiftKey && key.startsWith('Arrow') ? `Shift ${key}` : key;
}
function actionOf(event: KeyboardEvent, root: HTMLElement): Action {
  const { repeat, altKey, metaKey, ctrlKey } = event;
  const key = nameOf(event);
  const target = event.target as Element;
  if (target.matches('input,textarea')) return whileTyping(event);
  if (metaKey || ctrlKey) {
    const undo = paneView(S.pane)?.undo;
    return key === 'z' && undo ? command(undo) : null;
  }
  const isInside = root.contains(target);
  if (altKey || (!isInside && target !== document.body)) return null;
  if (key === 'Escape') return command('back');
  const own = isInside ? (onSlider(key, target) ?? onDrawing(key, target)) : null;
  if (own || (isInside && isPressed(key, target))) return own;
  return isShortcut(key) ? shortcut(key, repeat) : null;
}
export function listenKeys(root: HTMLElement): void {
  document.addEventListener('keydown', event => {
    const does = actionOf(event, root);
    if (!does) return;
    event.preventDefault();
    does();
    drawNow();
  });
  document.addEventListener('keyup', ({ key }) => {
    if (key === ' ') peek(false);
  });
  addEventListener('blur', () => peek(false));
}
