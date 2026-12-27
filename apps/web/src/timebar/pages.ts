/** Drawings of the days, cached until their hours change. The open day animates from its old shape to the new one. */
import { mix } from '@av/sky/math';
import { durations } from '@av/tokens';
import { barsOf, dayVerdictText, NO_BAR, noBars, type Bar, type Bars } from '../core/bar.ts';
import { dayBars } from '../core/bars.ts';
import { beat } from '../core/frames.ts';
import { whyMissing } from '../core/lack.ts';
import { animate, isStill } from '../core/motion.ts';
import { dayHours, DAYS } from '../core/time.ts';
import { isHill } from '../paint/hills.ts';
import { dayArt, nowStep, tabArt } from './art.ts';

interface Page {
  readonly day: number;
  readonly bars: Bars;
  /** Of the day, which are others at another place. */
  readonly all: readonly number[];
  /** Why it has no data; null if it has. */
  readonly why: string | null;
  /** Width of the hours, and of the name over them, and for today the time it was drawn for. */
  readonly w: number;
  readonly label: number;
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
  private readonly name: string;
  private readonly pages: Page[] = [];
  /** Index of the open page. */
  private open = 0;
  private first = 0;
  private w = 0;
  private label = 0;
  private growth: { readonly from: Bars; readonly to: Bars; share: number } | null = null;
  /** `name` is that of the time bar. */
  constructor(name: string) {
    this.name = name;
  }

  /** Draws what changed. `first` is the day of the first page, `w` the width of a day, `tabW` that of a tab, `label` that of the name over a day. */
  update(first: number, open: number, { w, tabW, label }: Readonly<Record<'w' | 'tabW' | 'label', number>>): void {
    this.first = first;
    this.open = open;
    this.w = w;
    this.label = label;
    for (let i = 0; i < DAYS; i++) {
      const old = this.pages[i];
      const page = this.pageFor(i, old, tabW);
      if (page === old) continue;
      const isGrowing = i === open && old?.day === page.day && old.bars.length === page.bars.length && !isStill();
      if (isGrowing && old.why === null && page.why === null)
        this.grow(this.growth ? this.shape(i) : old.bars, page.bars);
      this.pages[i] = page;
    }
  }
  private pageFor(i: number, old: Page | undefined, tabW: number): Page {
    const { w, label } = this;
    const day = this.first + i;
    const reading = dayBars(day);
    const bars = barsOf(reading);
    const why = whyMissing(reading);
    const now = day === 0 ? nowStep() : 0;
    const all = dayHours();
    if (
      old?.w === w &&
      old.label === label &&
      old.day === day &&
      old.all === all &&
      old.why === why &&
      old.now === now &&
      same(old.bars, bars)
    )
      return old;
    const missing = why === null ? null : { id: `hours-${this.name}-${i}`, why };
    const hours = dayArt(bars, w, day, label, missing);
    return { day, bars, all, why, w, label, now, hours, tab: tabArt(bars, tabW, missing) };
  }
  private grow(from: Bars, to: Bars): void {
    const growth = { from, to, share: 0 };
    this.growth = growth;
    animate(`grow-${this.name}`, durations.page, share => {
      growth.share = share;
      if (share === 1 && this.growth === growth) this.growth = null;
      beat('page');
    });
  }

  bars(i: number): Bars {
    return this.pages[i]?.bars ?? noBars();
  }
  words(i: number): string {
    return this.pages[i]?.why ?? dayVerdictText(this.bars(i));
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
    if (!isGrowing) return this.pages[i]?.hours ?? '';
    return dayArt(this.shape(i), this.w, this.first + i, this.label, null);
  }
  tab(i: number): string {
    return this.pages[i]?.tab ?? '';
  }
}
