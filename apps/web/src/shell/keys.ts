/** Shortcut keys: the same letters as in the old app. `pages/more/Keys.tsx` lists them for people. */
import { act, define, drawNow, render } from '../core/run.ts';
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
function onSlider(key: string, el: HTMLElement): Meaning {
  const by = TURNS[key];
  const [slider, arg] = sliderOf(el) ?? [];
  if (!by || !slider?.step) return null;
  return () => {
    slider.step!(by, arg!);
    render();
  };
}
/** What has the focus comes first: a slider turns, a button in a drawing is pressed. */
function onFocus(key: string, focus: Element): Meaning {
  const slider = focus.closest<HTMLElement>('[role=slider]');
  if (slider) return onSlider(key, slider);
  const button = focus.closest<SVGElement>('g[data-act]');
  return button && isPress(key) ? command(button.dataset['act']!) : null;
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
/** Buttons and links answer to these themselves, and a slider has nothing to press. */
const isPressed = (key: string, focus: Element): boolean =>
  isPress(key) && focus.matches('button,a,[role=slider],[role=button]');
/** Letters are for the map: not on a page that covers it, except for the one that opens and closes the list of them, and not once turned off. */
const isShortcut = (key: string): boolean => key.length > 1 || (!S.keysOff && (!S.full || key === '?'));
function meaningOf(event: KeyboardEvent, root: HTMLElement): Meaning {
  const { key, repeat, altKey, metaKey, ctrlKey } = event;
  const target = event.target as Element;
  if (target.matches('input,textarea')) return whileTyping(event);
  if (metaKey || ctrlKey) return key === 'z' && S.pane === 'route' ? command('route-undo') : null;
  const isInside = root.contains(target);
  if (altKey || (!isInside && target !== document.body)) return null;
  if (key === 'Escape') return command('back');
  const own = isInside ? onFocus(key, target) : null;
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
