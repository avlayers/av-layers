/** The paper with the days on it, and the wing over it: under a finger, rolling on past an edge, or gliding to where the state says. */
import { clamp, mix } from '@av/sky/math';
import { markSvg } from '@av/ui';
import { bestOf, NO_BAR, type Bar, type Bars } from '../core/bar.ts';
import type { Hours } from '../core/bars.ts';
import { beat } from '../core/beat.ts';
import { shownHour, toward } from '../core/clockwork.ts';
import { animate, calm, halt } from '../core/motion.ts';
import { render } from '../core/run.ts';
import { isBeside } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, DAYS, FIRST_HOUR, firstDay, heldToDay, hourOf } from '../core/time.ts';
import type { Touch } from '../core/touch.ts';
import { dayLabel, U } from '../core/world.ts';
import { hillAt } from '../paint/hills.ts';
import { EDGE, GUTTER } from '../paint/text.ts';
import { markerArt } from './art.ts';
import { COUNT, NIGHT, placeOf, tall } from './measures.ts';
import { Pages } from './pages.ts';

/** Time of a glide to another day, with some for every day of the way, and to rest after a finger, ms. */
const PAN_MS = 300;
const EACH_DAY_MS = 60;
const REST_MS = 260;
/** A finger this near an edge, after it moved this far, rolls the days on after a moment, px and ms. */
const RIM = 9;
const MOVED = 12;
const ROLL_AFTER_MS = 260;
/** Pixels a second at which the days roll, how much faster they get, and how long that takes, s. */
const ROLL = { from: 250, more: 330, within: 1.6 };
/** Size of a mark in the bubble over the finger, px. */
const MARK = 22;

type Edge = -1 | 0 | 1;
/** Which edge of the hours a finger is at, if any. */
function edgeAt(x: number, w: number): Edge {
  if (x > w - RIM) return 1;
  return x < RIM ? -1 : 0;
}
interface Drag {
  /** Where the finger is, px from the left of the hours. */
  x: number;
  /** Where it came down on the screen. */
  readonly from: number;
  edge: Edge;
  timer: number;
}
interface Bubble {
  readonly x: number;
  readonly words: string;
  /** The mark of the hour or the day. */
  readonly mark: string;
}

export class Rail {
  /** Days the paper is pushed, and the hour under the wing; both run on between whole numbers. */
  off = 0;
  mark = 12;
  bubble: Bubble | null = null;
  readonly pages: Pages;
  private w = 0;
  private goal = 0;
  private lean = 0;
  private before = 12;
  private drag: Drag | null = null;
  private readonly pan: string;
  constructor(name: Hours) {
    this.pages = new Pages(name);
    this.pan = `pan-${name}`;
  }

  /** Number of the open page. */
  get open(): number {
    const day = dayOf(S.t);
    return day - firstDay(day);
  }
  /** The hour under the wing. */
  get bar(): Bar {
    return this.pages.bars(this.open)[Math.round(hourOf(S.t)) - FIRST_HOUR] ?? NO_BAR;
  }
  get dayW(): number {
    return this.w - GUTTER - EDGE;
  }
  get tabW(): number {
    return (this.w - 8) / DAYS;
  }
  private get hourW(): number {
    return this.dayW / COUNT;
  }
  /** Pixels of the wing from the left of the hours. */
  get x(): number {
    return this.drag ? this.drag.x : placeOf(this.mark) * this.hourW;
  }

  /** Brings everything in line with the state; called on every draw. */
  update(w: number): void {
    const isNew = w !== this.w;
    const { open } = this;
    this.w = w;
    this.pages.update(firstDay(dayOf(S.t)), open, this.dayW, this.tabW);
    if (this.drag) return;
    const hour = shownHour();
    if (isNew || calm()) {
      halt(this.pan);
      this.off = open;
      this.goal = open;
      this.before = hour;
    } else if (this.goal !== open) this.glideTo(open);
    this.mark = hour;
  }
  private glideTo(page: number): void {
    const from = this.off;
    this.goal = page;
    animate(this.pan, PAN_MS + EACH_DAY_MS * Math.min(3, Math.abs(from - page)), share => {
      this.off = mix(from, page, share);
      beat();
    });
  }
  marker(): string {
    const page = Math.round(clamp(this.off, 0, DAYS - 1));
    this.lean = mix(this.lean, clamp((this.mark - this.before) * 60, -14, 14), 0.3);
    this.before = this.mark;
    return markerArt(hourOf(S.t), {
      hill: hillAt(this.pages.shape(page), placeOf(this.mark), tall),
      lean: this.lean,
      joined: S.pane === 'launch' && S.page === 'sky' && !S.week && !isBeside()
    });
  }

  /* ---- fingers. Near an edge the days keep rolling, night and all, so a drag never hits a wall ---- */
  pull(touch: Touch): void {
    this.drag ??= { x: 0, from: touch.clientX, edge: 0, timer: 0 };
    halt(this.pan);
    const { drag, dayW } = this;
    drag.x = clamp(touch.x * dayW, 0, dayW);
    const edge = edgeAt(drag.x, dayW);
    if (edge !== drag.edge) {
      drag.edge = edge;
      clearTimeout(drag.timer);
      if (edge && Math.abs(touch.clientX - drag.from) > MOVED)
        drag.timer = window.setTimeout(() => this.roll(performance.now(), 0), ROLL_AFTER_MS);
    }
    this.read(drag);
  }
  /** `held` counts the seconds at the edge. */
  private roll(before: number, held: number): void {
    requestAnimationFrame(now => {
      const { drag, off } = this;
      if (!drag?.edge) return;
      const seconds = clamp(now - before, 0, 50) / 1000;
      const speed = ROLL.from + ROLL.more * clamp((held + seconds) / ROLL.within);
      this.off = clamp(off + (drag.edge * speed * seconds) / (this.dayW + NIGHT), 0, DAYS - 1);
      this.read(drag);
      if (this.off !== off) this.roll(now, held + seconds);
    });
  }
  /** Page and hour under a place on the bar. The night belongs to the day it is nearer to. */
  private timeAt(x: number): readonly [page: number, hour: number] {
    const step = this.dayW + NIGHT;
    const way = this.off * step + x;
    const page = clamp(Math.floor(way / step), 0, DAYS - 1);
    const rest = way - page * step;
    if (rest > this.dayW + NIGHT / 2 && page < DAYS - 1) return [page + 1, FIRST_HOUR];
    return [page, heldToDay(rest / this.hourW + FIRST_HOUR - 0.5)];
  }
  private read({ x }: Drag): void {
    const [page, hour] = this.timeAt(x);
    const midnight = (firstDay(dayOf(S.t)) + page) * 24;
    /* a route starts at any quarter of an hour */
    const steps = S.pane === 'route' ? 4 : 1;
    const t = midnight + heldToDay(Math.round(hour * steps) / steps);
    this.mark = hour;
    toward(midnight + hour);
    if (t !== S.t) {
      S.t = t;
      render();
    }
    const { verdict, soft } = this.bar;
    this.bubble = {
      x: GUTTER + x,
      words: `${dayLabel(dayOf(S.t)).short} ${U().clock(S.t)}`,
      mark: verdict === 'unknown' ? '' : markSvg(verdict, MARK, soft)
    };
    beat();
  }
  /** The finger left. The paper may lie between two days: the finger's place moves with it onto the open one. */
  drop(): void {
    const { drag, open, off, mark } = this;
    this.bubble = null;
    if (!drag) return;
    clearTimeout(drag.timer);
    const hour = hourOf(S.t);
    const goal = placeOf(hour) * this.hourW;
    const from = drag.x;
    const last = { ...drag, edge: 0 as const };
    this.drag = last;
    this.goal = open;
    animate(
      this.pan,
      REST_MS,
      share => {
        this.off = mix(off, open, share);
        this.mark = mix(mark, hour, share);
        last.x = mix(from, goal, share);
        beat();
      },
      () => {
        this.drag = null;
        this.mark = hour;
        beat();
      }
    );
  }
  /** What the open day is like, over its tab. */
  sayDay(): void {
    const { open } = this;
    const { short, number } = dayLabel(dayOf(S.t));
    const [span, mark] = markOf(this.pages.bars(open));
    this.bubble = { x: (open + 0.5) * this.tabW + 4, words: `${short} ${number}${span}`, mark };
    beat();
  }
}
/** The best hours of a day, and their mark. */
function markOf(bars: Bars): readonly [span: string, mark: string] {
  const best = bestOf(bars);
  if (best) {
    const { from, to, bar } = best;
    return [`  ${from === to ? from : `${from}–${to}`}`, markSvg(bar.verdict, MARK, bar.soft)];
  }
  const isNo = bars.some(({ verdict }) => verdict === 'no');
  return ['', isNo ? markSvg('no', MARK, bars[0]!.soft) : ''];
}
