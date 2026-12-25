/** The days as pictures: drawn once, kept until their hours change. The open one grows from its old shape into the new one. */
import { mix } from '@av/sky/math';
import { barsOf, NO_BAR, NO_BARS, type Bar, type Bars } from '../core/bar.ts';
import { hoursOf, type Hours } from '../core/bars.ts';
import { beat } from '../core/frames.ts';
import { animate, calm } from '../core/motion.ts';
import { DAYS } from '../core/time.ts';
import { nowT } from '../core/world.ts';
import { isHill } from '../paint/hills.ts';
import { dayArt, tabArt } from './art.ts';

const GROW_MS = 340;
/** The part of today that is over is drawn anew this many times an hour. */
const NOW_STEPS = 12;
interface Page {
  readonly day: number;
  readonly bars: Bars;
  readonly isBlank: boolean;
  /** Width of the hours, and the moment today was drawn for. */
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
  a.sign === b.sign &&
  Math.abs(a.height - b.height) < 0.005;
const same = (a: Bars, b: Bars): boolean => a === b || a.every((bar, i) => sameBar(bar, b[i]!));

export class Pages {
  private readonly name: Hours;
  private readonly pages: Page[] = [];
  /** Number of the open page. */
  private open = 0;
  private first = 0;
  private w = 0;
  private growth: { readonly from: Bars; readonly to: Bars; share: number } | null = null;
  constructor(name: Hours) {
    this.name = name;
  }

  /** Draws what changed. `first` is the day of the first page, `w` the width of a day and `tabW` that of its tab. */
  update(first: number, open: number, w: number, tabW: number): void {
    this.first = first;
    this.open = open;
    this.w = w;
    for (let i = 0; i < DAYS; i++) {
      const old = this.pages[i];
      const page = this.pageFor(i, old, tabW);
      if (page === old) continue;
      if (i === open && old?.day === page.day && !old.isBlank && !page.isBlank && !calm())
        this.grow(this.growth ? this.shape(i) : old.bars, page.bars);
      this.pages[i] = page;
    }
  }
  private pageFor(i: number, old: Page | undefined, tabW: number): Page {
    const { w } = this;
    const day = this.first + i;
    const answer = hoursOf(this.name, day);
    const bars = barsOf(answer);
    const isBlank = answer.state === 'blank';
    const now = day === 0 ? Math.floor(nowT() * NOW_STEPS) : 0;
    if (old?.w === w && old.day === day && old.isBlank === isBlank && old.now === now && same(old.bars, bars))
      return old;
    const blank = isBlank ? `hours-${this.name}-${i}` : null;
    return { day, bars, isBlank, w, now, hours: dayArt(bars, w, day, blank), tab: tabArt(bars, tabW, blank) };
  }
  private grow(from: Bars, to: Bars): void {
    const growth = { from, to, share: 0 };
    this.growth = growth;
    animate(`grow-${this.name}`, GROW_MS, share => {
      growth.share = share;
      if (share === 1 && this.growth === growth) this.growth = null;
      beat();
    });
  }

  bars(i: number): Bars {
    return this.pages[i]?.bars ?? NO_BARS;
  }
  /** The hills of a page as they stand right now. */
  shape(i: number): Bars {
    const { growth } = this;
    if (!growth || i !== this.open) return this.bars(i);
    const { from, to, share } = growth;
    return to.map((bar, hour) => {
      const old = from[hour] ?? NO_BAR;
      /* a hill that goes keeps its colour until it is gone */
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
