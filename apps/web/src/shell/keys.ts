/** Shortcut keys: the same letters as in the old app. `pages/more/Keys.tsx` lists them for people. */
import { act, define, render } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { heldToDay, hourOf } from '../core/time.ts';
import { mapStage } from '../map/MapView.tsx';

const ZOOM = 1.35;
const hourBy = (by: number): string => `hour:${heldToDay(Math.round(hourOf(S.t)) + by)}`;
/** What a key does: a command, or what makes one out of the state. */
const KEYS: Readonly<Record<string, string | (() => string)>> = {
  ArrowRight: () => hourBy(1),
  ArrowLeft: () => hourBy(-1),
  PageDown: 'day-by:1',
  PageUp: 'day-by:-1',
  n: 'now',
  '/': 'show:find',
  f: () => `here:${S.map.x},${S.map.y}`,
  b: 'board',
  g: 'glide',
  x: 'route',
  Enter: 'charts',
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
const isField = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
function whileTyping(key: string): Meaning {
  if (key === 'Escape') return command('back');
  return key === 'Enter' && S.naming ? command('named') : null;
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
/** Buttons, links and sliders answer to these themselves. */
const isPress = (key: string, focus: Element | null): boolean =>
  (key === 'Enter' || key === ' ') && !!focus?.matches('button,a,[role=slider]');
const focused = (): Element | null => {
  const focus = document.activeElement;
  return focus === document.body ? null : focus;
};
function meaningOf({ key, target, repeat, altKey, metaKey, ctrlKey }: KeyboardEvent, root: HTMLElement): Meaning {
  if (isField(target)) return whileTyping(key);
  if (metaKey || ctrlKey) return key === 'z' && S.pane === 'route' ? command('route-undo') : null;
  const focus = focused();
  if (focus && !root.contains(focus)) return null;
  if (key === 'Escape') return command('back');
  const isLeft = altKey || isPress(key, focus) || (S.keysOff && key.length === 1);
  return isLeft ? null : byItself(key, repeat);
}
export function listenKeys(root: HTMLElement): void {
  document.addEventListener('keydown', event => {
    const does = meaningOf(event, root);
    if (!does) return;
    does();
    event.preventDefault();
  });
  document.addEventListener('keyup', ({ key }) => {
    if (key === ' ') peek(false);
  });
  addEventListener('blur', () => peek(false));
}
