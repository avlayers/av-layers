/** Shortcut keys: the same letters as in the old app. `pages/words.ts` lists them for people. */
import { valueOf } from '@av/feed';
import { heldToDay, hourOf } from '../core/time.ts';
import { act, render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { feed, middle } from '../core/world.ts';
import { mapStage } from '../map/MapView.tsx';
import { isWide } from './size.ts';

const ZOOM = 1.35;
const zoom = (by: number): void => {
  mapStage()?.zoom(by);
};
const hour = (by: number): void => act(`hour:${heldToDay(Math.round(hourOf(S.t)) + by)}`);
/** Through the forecasts of the place, and back to the best one. */
const nextModel = (): void => {
  const ids: (string | null)[] = [null, ...(valueOf(feed().runs(middle())) ?? []).map(run => run.model)];
  const next = ids[(ids.indexOf(S.model) + 1) % ids.length] ?? null;
  S.model = next;
  render();
};
/** Every chart of the open launch, and back. */
const whole = (): void => {
  if (isWide()) act('big');
  else if (S.pane === 'launch') {
    S.tall = !S.tall;
    S.page ??= 'sky';
    render();
  }
};
const KEYS: Readonly<Record<string, string | (() => void)>> = {
  ArrowRight: () => hour(1),
  ArrowLeft: () => hour(-1),
  PageDown: 'day-by:1',
  PageUp: 'day-by:-1',
  n: 'now',
  '/': 'show:find',
  f: () => act(`here:${S.map.x},${S.map.y}`),
  b: 'board',
  g: 'glide',
  x: 'route',
  Enter: () => {
    if (S.pane === 'launch') act(S.page ? 'page:' : 'page:why');
  },
  c: whole,
  l: 'layers',
  v: 'last-layer',
  h: 'bare',
  p: 'bare',
  s: () => act(`layer:${S.map.layer === 'vertical' ? 'climb' : 'vertical'}`),
  z: 'over:airspace',
  w: 'over:wind',
  i: 'over:live',
  k: 'drawn:numbers',
  j: 'drawn:peaks',
  ',': 'fade:-0.1',
  '.': 'fade:0.1',
  e: () => act(`theme:${S.theme === 'sat' ? 'stone' : 'sat'}`),
  '[': 'theme:-',
  ']': 'theme:+',
  m: nextModel,
  a: 'above',
  u: 'units',
  '+': () => zoom(ZOOM),
  '=': () => zoom(ZOOM),
  '-': () => zoom(1 / ZOOM),
  '?': () => act(S.full ? 'shut' : isWide() ? 'show:keys' : 'show:guide')
};
/** One step back, whatever is open. */
function back(): void {
  if (S.naming) act('named');
  else if (S.full) act('shut');
  else if (S.relief) act('relief');
  else if (S.big) act('big');
  else if (S.tall) {
    S.tall = false;
    render();
  } else if (S.page) {
    S.page = null;
    S.week = false;
    render();
  } else if (S.pane === 'glide') act('glide-back');
  else act('close');
}
/** The map without its colours while the space bar is held. */
function peek(on: boolean): void {
  if (on === S.peek || (on && S.map.bare)) return;
  S.peek = S.map.bare = on;
  render();
}
function down(event: KeyboardEvent, root: HTMLElement): void {
  const { key } = event;
  const on = document.activeElement;
  const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
  const done = () => event.preventDefault();
  if (typing && key === 'Enter' && S.naming) {
    act('named');
    done();
    return;
  }
  if (typing && key !== 'Escape') return;
  if (event.metaKey || event.ctrlKey) {
    if (key === 'z' && S.pane === 'route') {
      act('route-undo');
      done();
    }
    return;
  }
  if (!root.contains(on) && on !== document.body) return;
  if (key === 'Escape') {
    back();
    done();
    return;
  }
  if (on !== document.body && on?.matches('button,a,[role=slider]') && (key === 'Enter' || key === ' ')) return;
  if ((S.keysOff && key.length === 1) || event.altKey) return;
  if (key === ' ') {
    if (!event.repeat) peek(true);
    done();
    return;
  }
  const does = KEYS[key] ?? KEYS[key.toLowerCase()];
  if (!does) return;
  if (typeof does === 'string') act(does);
  else does();
  done();
}
export function listenKeys(root: HTMLElement): void {
  document.addEventListener('keydown', event => down(event, root));
  document.addEventListener('keyup', event => {
    if (event.key === ' ') peek(false);
  });
  addEventListener('blur', () => peek(false));
}
