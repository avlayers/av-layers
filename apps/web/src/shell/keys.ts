/** Shortcut keys: the same letters as in the old app. `pages/more/Keys.tsx` lists them for people. */
import { drawNow, render } from '../core/frames.ts';
import { act, define } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { sliderOf } from '../core/touch.ts';
import { mapStage } from '../map/MapView.tsx';

const ZOOM = 1.35;
/** What a key does: a command, or what makes one out of the state. */
const KEYS: Readonly<Record<string, string | (() => string)>> = {
  ArrowRight: 'later:1',
  ArrowLeft: 'later:-1',
  PageDown: 'day-by:1',
  PageUp: 'day-by:-1',
  n: 'now',
  '/': 'show:find',
  f: () => `here:${S.map.x},${S.map.y}`,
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
  '?': () => (S.full ? 'shut' : `show:${isWide() ? 'keys' : 'guide'}`)
};
define({
  /** The charts of the open launch, and back to its picture. */
  charts() {
    if (S.pane === 'launch') act(S.page ? 'page:' : 'page:why');
  },
  /** Every chart of the open launch, and back. */
  whole() {
    if (S.pane !== 'launch') return;
    S.tall = !S.tall;
    S.page ??= 'sky';
  },
  zoom: steps => mapStage()?.zoom(ZOOM ** Number(steps)),
  /** One step back: the uppermost thing that is open closes. */
  back() {
    if (S.naming) return act('named');
    if (S.full) return act('shut');
    if (S.relief) return act('relief');
    if (S.big) return act('big');
    if (S.tall) {
      S.tall = false;
      return;
    }
    if (S.page) {
      S.page = null;
      S.week = false;
      return;
    }
    act(S.pane === 'glide' ? 'glide-back' : 'close');
  }
});
/** The map without its colours while the space bar is held. */
function peek(on: boolean): void {
  if (on === S.peek || (on && S.map.bare)) return;
  S.peek = on;
  S.map.bare = on;
  render();
}

/** What a key does right now; null leaves it to the browser. */
type Meaning = (() => void) | null;
const command = (text: string) => (): void => {
  act(text);
};
const isPress = (key: string): boolean => key === 'Enter' || key === ' ';
function whileTyping({ key, isComposing }: KeyboardEvent): Meaning {
  if (isComposing) return null;
  if (key === 'Escape') return command('back');
  return key === 'Enter' && S.naming ? command('named') : null;
}
/** Arrow keys turn the slider they are pressed on. */
const TURNS: Readonly<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
function onSlider(key: string, focus: Element): Meaning {
  const by = TURNS[key];
  const el = focus.closest<HTMLElement>('[role=slider]');
  const [slider, arg] = (el && sliderOf(el)) ?? [];
  if (!by || !slider?.step) return null;
  return () => {
    slider.step!(by, arg!);
    render();
  };
}
function byItself(key: string, isRepeat: boolean): Meaning {
  if (key === ' ')
    return () => {
      if (!isRepeat) peek(true);
    };
  const does = KEYS[key] ?? KEYS[key.toLowerCase()];
  if (does === undefined) return null;
  return command(typeof does === 'string' ? does : does());
}
/** Buttons and links handle these keys themselves, and a slider has nothing to press. */
const isPressed = (key: string, focus: Element): boolean => isPress(key) && focus.matches('button,a,[role=slider]');
/** A drawing with a command is no native button. */
function onDrawing(key: string, focus: Element): Meaning {
  const { act: text } = (focus as HTMLElement).dataset;
  return isPress(key) && focus.matches('[role=button]') && text ? command(text) : null;
}
/** While a page covers the map only `?` works, which closes the list of keys. Letters can be turned off. */
const isShortcut = (key: string): boolean => (S.full ? key === '?' : key.length > 1 || !S.keysOff);
/** The Latin letter on a key of a Cyrillic or Greek keyboard. */
const latin = ({ key, code }: KeyboardEvent): string =>
  key.length === 1 && key > '\u036f' && code.startsWith('Key') ? code.slice(3).toLowerCase() : key;
function meaningOf(event: KeyboardEvent, root: HTMLElement): Meaning {
  const { repeat, altKey, metaKey, ctrlKey } = event;
  const key = latin(event);
  const target = event.target as Element;
  if (target.matches('input,textarea')) return whileTyping(event);
  if (metaKey || ctrlKey) return key === 'z' && S.pane === 'route' ? command('route-undo') : null;
  const isInside = root.contains(target);
  if (altKey || (!isInside && target !== document.body)) return null;
  if (key === 'Escape') return command('back');
  const own = isInside ? (onSlider(key, target) ?? onDrawing(key, target)) : null;
  if (own || (isInside && isPressed(key, target))) return own;
  return isShortcut(key) ? byItself(key, repeat) : null;
}
export function listenKeys(root: HTMLElement): void {
  document.addEventListener('keydown', event => {
    const does = meaningOf(event, root);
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
