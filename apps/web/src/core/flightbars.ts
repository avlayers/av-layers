/**
 * The bars of glides and routes. An hour can take a noticeable time to calculate, so the work is cut into short tasks: first the open day,
 * then the others. Nothing is calculated while something is dragged.
 */
import { ready, type Reading } from '@av/feed';
import { Cache } from '@av/sky/cache';
import type { Bar, Bars } from './bar.ts';
import { hillsBefore } from './bars.ts';
import { clockNow } from './clock.ts';
import { dataVersion } from './feed.ts';
import { render } from './frames.ts';
import { S } from './state.ts';
import { dayHours, dayOf, firstHour, lastHour } from './time.ts';

interface Flights {
  /** What the flights depend on, apart from their day and the data. */
  keyOf(): string;
  /** The bar of a flight that starts at this time. */
  barAt(t: number): Bar;
  /** The state of the data without which no flight can be calculated; null if they are there. */
  awaited(): Reading<never> | null;
  isDragged(): boolean;
}
/** A day in work. */
interface Part {
  readonly day: number;
  readonly key: string;
  readonly version: number;
  /** Its hours so far. */
  readonly bars: Bar[];
}

/** A task ends after this time, ms, so a touch waits for this and one hour at most. */
const TASK_MS = 8;
const busy = new Set<object>();
/** @internal For tests. */
export const isCalculating = (): boolean => busy.size > 0;

export function flightBars({ keyOf, barAt, awaited, isDragged }: Flights) {
  const days = new Cache<string, Bars>(40);
  /** The last bars of each date with the same hours, shown until new ones are ready. */
  const shown = new Cache<string, Bars>(40);
  const dateOf = (day: number): string => [clockNow().date(day), firstHour(), lastHour()].join();
  const keyNow = (day: number): string => `${keyOf()}|${dateOf(day)}`;
  const waiting = new Set<number>();
  let part: Part | null = null;

  function nextPart(): Part | null {
    const open = dayOf(S.t);
    const [first] = waiting;
    const day = waiting.has(open) ? open : first;
    if (day === undefined) return null;
    waiting.delete(day);
    return { day, key: keyNow(day), version: dataVersion(), bars: [] };
  }
  /** Calculates one hour. A day that was begun for another flight is dropped; one with older data is still shown until the next. */
  function calculate({ day, key, version, bars }: Part): void {
    if (key !== keyNow(day)) {
      part = null;
      return;
    }
    bars.push(barAt(day * 24 + dayHours()[bars.length]!));
    if (bars.length < dayHours().length) return;
    days.put(`${key}|${version}`, bars);
    shown.put(dateOf(day), bars);
    part = null;
    render();
  }
  function work(): void {
    if (isDragged()) {
      part = null;
      waiting.clear();
      busy.delete(waiting);
      return;
    }
    const end = performance.now() + TASK_MS;
    do {
      part ??= nextPart();
      if (!part) {
        busy.delete(waiting);
        return;
      }
      calculate(part);
    } while (performance.now() < end);
    setTimeout(work, 0);
  }
  function calculateSoon(day: number): void {
    if (part?.day !== day || part.key !== keyNow(day)) waiting.add(day);
    if (busy.has(waiting)) return;
    busy.add(waiting);
    setTimeout(work, 0);
  }
  return {
    on(day: number): Reading<Bars> {
      const lack = awaited();
      if (lack) return lack.state === 'loading' ? ready(hillsBefore(day)) : lack;
      const known = days.get(`${keyNow(day)}|${dataVersion()}`);
      if (known) return ready(known);
      if (!isDragged()) calculateSoon(day);
      return ready(shown.get(dateOf(day)) ?? hillsBefore(day));
    },
    /** For a new flight, whose hours have nothing to do with the last ones. */
    forget(): void {
      shown.clear();
    }
  };
}
