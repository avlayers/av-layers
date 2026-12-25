/** Moves the one camera. One flight at a time, from where it is; a finger on the map always wins. */
import { edges, fitView, toScreen, WHOLE_WORLD, type Range, type Size, type View } from '@av/map';
import type { Pos } from '@av/pilot';
import { clamp, inOut, mix } from '@av/sky/math';
import { render } from '../core/frames.ts';
import { animate, calm, halt, isRunning } from '../core/motion.ts';
import { frame, isWide } from '../core/size.ts';
import { S, type Frame } from '../core/state.ts';
import { goal, rests } from '../parts/pane/index.ts';

interface Screen {
  readonly size: Size;
  readonly range: Range;
  redraw(): void;
}
let screen: Screen = { size: { w: frame.w, h: frame.h, below: 0 }, range: WHOLE_WORLD, redraw() {} };
export const setScreen = (is: Screen): void => {
  screen = is;
};
export const stopFlight = (): void => halt('camera');
export const isFlying = (): boolean => isRunning('camera');
/** Room between the top of the screen and the marks, under the buttons. */
const ROOF = 70;
const SIDE = 34;

/** The map as it will be once the pane has come to rest. */
const settled = (): Size => {
  const [below, beside] = rests();
  return { ...screen.size, below, beside };
};
export function inSight([x, y]: Pos): boolean {
  const size = settled();
  const [px, py] = toScreen(S.map, size, x, y);
  const [right, floor] = edges(size);
  return px > SIDE && px < right - SIDE && py > ROOF && py < floor - SIDE;
}

export function flyTo([x, y]: Pos, k = S.map.k, ms = 380): void {
  const view = S.map;
  const from = { x: view.x, y: view.y, k: view.k };
  if (calm()) {
    halt('camera');
    Object.assign(view, { x, y, k });
    screen.redraw();
    render();
    return;
  }
  /* a long way: rise a little, so it does not race past */
  const far = (Math.hypot(x - from.x, y - from.y) * Math.min(from.k, k)) / 390;
  const rise = clamp(far - 1.2, 0, 1.6) * 0.5;
  animate(
    'camera',
    ms + 160 * Math.min(2, far),
    u => {
      view.x = mix(from.x, x, u);
      view.y = mix(from.y, y, u);
      view.k = from.k * (k / from.k) ** u * Math.exp(-rise * Math.sin(Math.PI * u));
      screen.redraw();
    },
    render,
    inOut
  );
}
/** Shows all points above a pane of the height it is going to. */
function fitTo(points: readonly Pos[], { pad, most }: Pick<Frame, 'pad' | 'most'>): void {
  if (!points.length) return;
  const to: View = fitView(points, settled(), screen.range, { pad, most });
  const { x, y, k } = S.map;
  if (Math.hypot(to.x - x, to.y - y) * to.k < 2 && Math.abs(to.k / k - 1) < 0.01) return;
  flyTo([to.x, to.y], to.k, 460);
}
/** What is free of the map: the height the pane goes to, and the width of the screen. */
interface Free {
  readonly goal: number;
  readonly w: number;
}
const isSame = (a: Free, b: Free): boolean => Math.abs(a.goal - b.goal) < 2 && a.w === b.w;
/** What was in view after the last draw, and in how much room. */
let framed: (Free & { readonly frame: Frame }) | null = null;
let seen: (Free & { readonly id: string }) | null = null;
/** After every draw: what the pilot works on, and the open launch, stay in sight when the pane has a new height or the phone is turned. */
export function keepFrame(): void {
  const free: Free = { goal: goal(), w: frame.w };
  keepLaunch(free);
  const { frame: now } = S;
  if (!now) {
    framed = null;
    return;
  }
  if (framed?.frame === now && isSame(framed, free)) return;
  const points = now.points();
  if (!points) return;
  framed = { ...free, frame: now };
  fitTo(points, now);
}
function keepLaunch(free: Free): void {
  const { site, pane } = S;
  const open = site && (pane === 'launch' || isWide()) ? site : null;
  const isIn = open !== null && inSight(open.at);
  if (open && !isIn && seen?.id === open.id && !isSame(seen, free)) flyTo(open.at);
  seen = open && isIn ? { ...free, id: open.id } : null;
}
