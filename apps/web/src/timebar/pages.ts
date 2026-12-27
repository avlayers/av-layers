/** Drawings of the days, cached until their hours change. The open day animates from its old shape to the new one. */
import { mix } from '@av/sky/math';
import { durations } from '@av/tokens';
import { barsOf, NO_BAR, noBars, type Bar, type Bars } from '../core/bar.ts';
import { dayBars, type BarId } from '../core/bars.ts';
import { nowT } from '../core/clock.ts';
import { beat } from '../core/frames.ts';
import { animate, isStill } from '../core/motion.ts';
import { dayHours, DAYS } from '../core/time.ts';
import { isHill } from '../paint/hills.ts';
import { dayArt, tabArt } from './art.ts';

/** Today is redrawn this many times an hour. */
const NOW_STEPS = 12;
interface Page {
  readonly day: number;
  readonly bars: Bars;
  /** Of the day, which are others at another place. */
  readonly all: readonly number[];
  readonly isBlank: boolean;
  /** Width of the hours, and for today the time it was drawn for. */
  readonly w: number;
  readonly now: number;
  readonly hours: string;
  readonly tab: string;
}
const sameBar = (a: Bar, b: Bar): boolean =>
  a.verdict === b.verdict &&
  a.soon === b.soon &&
  a.soft === b.soft &&
  a.sky === b.sky &&
  a.isRough === b.isRough &&
  a.sign === b.sign &&
  a.name === b.name &&
  Math.abs(a.height - b.height) < 0.005 &&
  Math.abs((a.climb ?? 0) - (b.climb ?? 0)) < 0.05;
const same = (a: Bars, b: Bars): boolean =>
  a === b || (a.length === b.length && a.every((bar, i) => sameBar(bar, b[i]!)));

export class Pages {
  private readonly bar: BarId;
  private readonly pages: Page[] = [];
  /** Index of the open page. */
  private open = 0;
  private first = 0;
  private w = 0;
  private growth: { readonly from: Bars; readonly to: Bars; share: number } | null = null;
  constructor(bar: BarId) {
    this.bar = bar;
  }

  /** Draws what changed. `first` is the day of the first page, `w` the width of a day, `tabW` that of a tab. */
  update(first: number, open: number, w: number, tabW: number): void {
    this.first = first;
    this.open = open;
    this.w = w;
    for (let i = 0; i < DAYS; i++) {
      const old = this.pages[i];
      const page = this.pageFor(i, old, tabW);
      if (page === old) continue;
      const isGrowing = i === open && old?.day === page.day && old.bars.length === page.bars.length && !isStill();
      if (isGrowing && !old.isBlank && !page.isBlank) this.grow(this.growth ? this.shape(i) : old.bars, page.bars);
      this.pages[i] = page;
    }
  }
  private pageFor(i: number, old: Page | undefined, tabW: number): Page {
    const { w } = this;
    const day = this.first + i;
    const reading = dayBars(this.bar, day);
    const bars = barsOf(reading);
    const isBlank = reading.state === 'blank';
    const now = day === 0 ? Math.floor(nowT() * NOW_STEPS) : 0;
    const all = dayHours();
    if (
      old?.w === w &&
      old.day === day &&
      old.all === all &&
      old.isBlank === isBlank &&
      old.now === now &&
      same(old.bars, bars)
    )
      return old;
    const blank = isBlank ? `hours-${this.bar}-${i}` : null;
    return { day, bars, all, isBlank, w, now, hours: dayArt(bars, w, day, blank), tab: tabArt(bars, tabW, blank) };
  }
  private grow(from: Bars, to: Bars): void {
    const growth = { from, to, share: 0 };
    this.growth = growth;
    animate(`grow-${this.bar}`, durations.page, share => {
      growth.share = share;
      if (share === 1 && this.growth === growth) this.growth = null;
      beat('page');
    });
  }

  bars(i: number): Bars {
    return this.pages[i]?.bars ?? noBars();
  }
  /** The bars of a page, also during an animation. */
  shape(i: number): Bars {
    const { growth } = this;
    if (!growth || i !== this.open) return this.bars(i);
    const { from, to, share } = growth;
    return to.map((bar, hour) => {
      const old = from[hour] ?? NO_BAR;
      /* a hill keeps its colour while it shrinks to nothing */
      return { ...(isHill(bar) ? bar : old), height: mix(old.height, bar.height, share) };
    });
  }
  hours(i: number): string {
    const isGrowing = this.growth !== null && i === this.open;
    return isGrowing ? dayArt(this.shape(i), this.w, this.first + i, null) : (this.pages[i]?.hours ?? '');
  }
  tab(i: number): string {
    return this.pages[i]?.tab ?? '';
  }
}
