/** The scrolling row of days in the time bar, and the marker on it: dragged, scrolling on at an edge, or animated to the current time. */
import { TAP_PX } from '@av/map';
import { clamp, mix } from '@av/sky/math';
import { durations } from '@av/tokens';
import { markSvg } from '@av/ui';
import { bestOf, type Bar, type Bars } from '../core/bar.ts';
import { barsName, openBar } from '../core/bars.ts';
import { dayLabel, dayText } from '../core/clock.ts';
import { firstBarDay, scrubTo, shownHour } from '../core/clockwork.ts';
import { format } from '../core/format.ts';
import { beat, nextFrame } from '../core/frames.ts';
import { animate, isStill, stopAnimation } from '../core/motion.ts';
import { inPane, isPaneBeside } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayHours, dayOf, DAYS, firstHour, heldToDay, hourAtOffset, hourOf, offsetOf } from '../core/time.ts';
import type { Touch } from '../core/touch.ts';
import { hillAt } from '../paint/hills.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { markerArt } from './art.ts';
import { FLOOR, NIGHT, tall } from './measures.ts';
import { Pages } from './pages.ts';
import { hourWords } from './words.ts';

/** A drag that ends this close to an edge scrolls the days after this time, px and ms. */
const RIM = 9;
const ROLL_AFTER_MS = 260;
/** Speed of that scroll, px/s, the most it gains, and the time to gain it, s. */
const ROLL = { from: 250, more: 330, within: 1.6 };

type Edge = -1 | 0 | 1;
/** The edge of the hours at a position: left, right or none. */
function edgeAt(x: number, w: number): Edge {
  if (x > w - RIM) return 1;
  return x < RIM ? -1 : 0;
}
interface Drag {
  /** Px from the left edge of the hours. */
  x: number;
  /** Position on the screen at touch down, px. */
  readonly from: number;
  edge: Edge;
  timer: number;
}
interface Bubble {
  readonly x: number;
  /** Whose hours the bar has. */
  readonly name: string;
  readonly words: string;
  /** The verdict of the hour or the day. */
  readonly mark: string;
}

export class Rail {
  /** Scroll position in days, and the hour at the marker. Both are fractional during animations. */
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
  /** `name` is that of the time bar. */
  constructor(name: string) {
    this.pages = new Pages(name);
    this.pan = `pan-${name}`;
  }

  /** Index of the open page. */
  get open(): number {
    return dayOf(S.t) - firstBarDay();
  }
  /** The bar of the hour at the marker. */
  get bar(): Bar {
    return openBar(this.pages.bars(this.open));
  }
  get dayW(): number {
    return this.w - GUTTER - EDGE;
  }
  get tabW(): number {
    return (this.w - 8) / DAYS;
  }
  private get hourW(): number {
    return this.dayW / dayHours().length;
  }
  /** Position of an hour, and of the marker, px from the left edge of the hours. */
  xAt(hour: number): number {
    return offsetOf(hour) * this.hourW;
  }
  get x(): number {
    return this.drag ? this.drag.x : this.xAt(this.mark);
  }

  /** Runs in every render. */
  update(w: number): void {
    const isNew = w !== this.w;
    const { open } = this;
    this.w = w;
    this.pages.update(firstBarDay(), open, { w: this.dayW, tabW: this.tabW });
    if (this.drag) return;
    const hour = shownHour();
    if (isNew || isStill()) {
      stopAnimation(this.pan);
      this.off = open;
      this.goal = open;
      this.before = hour;
    } else if (this.goal !== open) this.glideTo(open);
    this.mark = hour;
  }
  private glideTo(page: number): void {
    const from = this.off;
    this.goal = page;
    animate(this.pan, durations.day + durations.perDay * Math.min(3, Math.abs(from - page)), share => {
      this.off = mix(from, page, share);
      beat('page');
    });
  }
  marker(): string {
    const page = Math.round(clamp(this.off, 0, DAYS - 1));
    this.lean = mix(this.lean, clamp((this.mark - this.before) * 60, -14, 14), 0.3);
    this.before = this.mark;
    return markerArt(hourOf(S.t), {
      hill: hillAt(this.pages.shape(page), offsetOf(this.mark), tall),
      floor: FLOOR,
      lean: this.lean,
      apart: this.hourW,
      joined: inPane() === 'launch' && S.page === 'windgram' && S.span === 1 && !isPaneBeside()
    });
  }

  /* ---- drag ---- */
  pull(touch: Touch): void {
    this.drag ??= { x: 0, from: touch.clientX, edge: 0, timer: 0 };
    stopAnimation(this.pan);
    const { drag, dayW } = this;
    drag.x = clamp(touch.x * dayW, 0, dayW);
    const edge = edgeAt(drag.x, dayW);
    if (edge !== drag.edge) {
      drag.edge = edge;
      clearTimeout(drag.timer);
      if (edge && Math.abs(touch.clientX - drag.from) > TAP_PX)
        drag.timer = window.setTimeout(() => this.roll(performance.now(), 0), ROLL_AFTER_MS);
    }
    this.read(drag);
  }
  /** Up to the first or the last day. `held`: seconds at the edge. */
  private roll(before: number, held: number): void {
    nextFrame(now => {
      const { drag } = this;
      if (!drag?.edge) return;
      /* the time of a frame can be earlier than that of the timer before it */
      const seconds = clamp(now - before, 0, 50) / 1000;
      const speed = ROLL.from + ROLL.more * clamp((held + seconds) / ROLL.within);
      this.off = clamp(this.off + (drag.edge * speed * seconds) / (this.dayW + NIGHT), 0, DAYS - 1);
      this.read(drag);
      if (this.off !== (drag.edge > 0 ? DAYS - 1 : 0)) this.roll(now, held + seconds);
    });
  }
  /** Page and hour at a position on the bar. A position in the gap belongs to the nearer day. */
  private timeAt(x: number): readonly [page: number, hour: number] {
    const step = this.dayW + NIGHT;
    const way = this.off * step + x;
    const page = clamp(Math.floor(way / step), 0, DAYS - 1);
    const rest = way - page * step;
    if (rest > this.dayW + NIGHT / 2 && page < DAYS - 1) return [page + 1, firstHour()];
    return [page, heldToDay(hourAtOffset(rest / this.hourW))];
  }
  private read({ x }: Drag): void {
    const [page, hour] = this.timeAt(x);
    this.mark = hour;
    scrubTo(firstBarDay() + page, hour);
    const { verdict, soft } = this.bar;
    this.bubble = {
      x: GUTTER + x,
      name: barsName(),
      words: `${dayLabel(dayOf(S.t)).short} ${format().clock(S.t)}`,
      mark: verdict === 'unknown' ? '' : markSvg(verdict, 'md', { soft })
    };
    beat();
  }
  /** An hour on the bar in words. `share` is its position, 0 to 1. */
  wordsAt(share: number): string {
    const [page, hour] = this.timeAt(clamp(share) * this.dayW);
    return hourWords(hour, this.pages.bars(page));
  }
  /** The end of a drag. If the row is between two days, it scrolls to the open one, and the marker moves with it. */
  drop(): void {
    const { drag, open, off, mark } = this;
    this.bubble = null;
    if (!drag) return;
    clearTimeout(drag.timer);
    const hour = hourOf(S.t);
    const goal = offsetOf(hour) * this.hourW;
    const from = drag.x;
    const last = { ...drag, edge: 0 as const };
    this.drag = last;
    this.goal = open;
    animate(
      this.pan,
      durations.move,
      share => {
        this.off = mix(off, open, share);
        this.mark = mix(mark, hour, share);
        last.x = mix(from, goal, share);
        beat('page');
      },
      () => {
        this.drag = null;
        this.mark = hour;
        beat('page');
      }
    );
  }
  /** A summary of the open day above its tab. */
  sayDay(): void {
    const { open } = this;
    const [span, mark] = markOf(this.pages.bars(open));
    const x = (open + 0.5) * this.tabW + 4;
    this.bubble = { x, name: barsName(), words: `${dayText(dayOf(S.t))}${span}`, mark };
    beat('page');
  }
}
/** The best hours of a day, and their verdict. */
function markOf(bars: Bars): readonly [span: string, mark: string] {
  const best = bestOf(bars);
  if (best) {
    const { from, to, verdict, soft } = best;
    return [`  ${from === to ? from : `${from}–${to}`}`, markSvg(verdict, 'md', { soft })];
  }
  const isNo = bars.some(({ verdict }) => verdict === 'no');
  return ['', isNo ? markSvg('no') : ''];
}
