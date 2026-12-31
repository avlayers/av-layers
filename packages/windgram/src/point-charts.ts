// The Windgram and the Sounding of a point, drawn from one view of its forecast with one cursor. Both hosts use it: the card and the launch page.

import { outlookDayName, type DisplayUnits, type GeoPoint, type PinnedBuild, type PointFrame } from '@av/client';
import { clamp } from '@av/air/math';
import type { Relief } from '@av/pilot';
import type { ChartAirspace } from './airspace-limit.ts';
import { mountChart, type Cursor, type MountedChart } from './charts.tsx';
import type { PointData } from './point-data.ts';
import { launchRelief, type GroundAlong } from './launch-relief.ts';
import { formatShortDayLabel } from './point-view-mode.ts';
import { createPointView, type ChartLaunch, type PointView } from './view.ts';
import type { WindgramTheme } from './windgram-theme.ts';

/** What the hosts know of the point beside its forecast. */
export interface PointGround {
  /** The launch, if the point is one. */
  readonly launch?: ChartLaunch | null;
  /** Loads the ground around the launch. Without it the launch stands on a plain slope. */
  readonly groundAlong?: GroundAlong;
  readonly airspace?: readonly ChartAirspace[];
}

interface PointChartsInput extends PointGround {
  readonly data: PointData;
  readonly loading: boolean;
  readonly units: DisplayUnits;
  readonly theme: WindgramTheme;
  /** The days side by side, `YYYY-MM-DD`: up to three. */
  readonly days: readonly string[];
  /** Valid time of the selected hour. */
  readonly selected: string | null;
  /** Heights count from the launch. A host that sets it owns the switch; else the charts keep their own. */
  readonly above?: boolean;
}

interface PointChartsActions {
  onFrame(id: string): void;
  step(delta: -1 | 1): void;
  openDay(dateKey: string): void;
  showDays(): void;
  /** The scale was tapped. */
  onAbove?(above: boolean): void;
}

interface PointCharts {
  /** Takes over a forecast, the days and the selected hour. Draws nothing. */
  update(input: PointChartsInput): void;
  /** Draws a chart `w` by `h` px large, with its values line. */
  windgram(w: number, h: number): void;
  sounding(w: number, h: number): void;
  /** Whether the Windgram has the selected hour. */
  isSelectedDrawn(): boolean;
  dispose(): void;
}

/** Ground that did not load is asked for again after this time. */
const RELIEF_RETRY_MS = 30_000;
const TALLEST = 560, LOWEST = 260;
/** Height of a Windgram `w` px wide, with its values line and hours, in a host at most `cap` px high: a square on a phone, as the card reserves (point-card.css). */
export const windgramHeight = (w: number, cap = TALLEST): number => Math.floor(Math.min(cap, clamp(w, LOWEST, TALLEST)));

export function createPointCharts(
  hosts: { readonly windgram: HTMLElement; readonly sounding: HTMLElement; readonly status: HTMLElement | null },
  build: PinnedBuild, point: GeoPoint, timeZone: string, isSettled: (frame: PointFrame) => boolean, actions: PointChartsActions,
): PointCharts {
  const cursor: Cursor = { z: null, above: false };
  const viewOf = createPointView(build, point, timeZone);
  const sizes: { windgram?: readonly [w: number, h: number]; sounding?: readonly [w: number, h: number] } = {};
  let input: PointChartsInput | null = null, view: PointView | null = null;
  let windgram: MountedChart | null = null, sounding: MountedChart | null = null;
  let relief: Relief | null = null, reliefAskedAt = -Infinity;
  const disposed = new AbortController();

  const renew = () => {
    if (!input) return;
    const { data, loading, units, launch = null, airspace = [], days } = input;
    view = viewOf({
      loaded: data.loaded, isSettled, loading, hours: data.forecast.hours, units, launch, relief, airspace,
      above: cursor.above, bestDay: data.bestDayKey, changes: new Map([...data.outlookChanges].map(([day, { figures }]) => [day, figures])), shown: [days[0]!, days.at(-1)!],
    });
  };
  const dayLabel = (day: number) => {
    const key = view!.dateKey(day), { outlookDays, outlookChanges, bestDayKey } = input!.data, outlook = outlookDays.get(key);
    if (outlook === undefined) return `${formatShortDayLabel(key)}${key === bestDayKey ? ', best day' : ''}`;
    const change = outlookChanges.get(key);
    return `${outlookDayName(key, outlook)}${change ? `, ${change.was}` : ''}`;
  };
  const frameOf = ([w, h]: readonly [number, number]) => {
    const { days, selected, theme } = input!;
    const from = view!.dayNumber(days[0]!);
    return {
      view: view!, t: selected === null ? null : view!.timeOf(selected), w, h, dark: theme !== 'paper', dayLabel,
      shown: { from, span: clamp(view!.dayNumber(days.at(-1)!) - from + 1, 1, 3) as 1 | 2 | 3 },
    };
  };
  const drawWindgram = () => { if (input && sizes.windgram) windgram?.draw(frameOf(sizes.windgram)); };
  const drawSounding = () => { if (input && sizes.sounding) sounding?.draw(frameOf(sizes.sounding)); };
  const redraw = () => { renew(); drawWindgram(); drawSounding(); };
  const chartActions = {
    pick(t: number) {
      const id = view?.frameAt(t);
      if (id) actions.onFrame(id);
    },
    step: actions.step,
    openDay: (day: number) => { if (view) actions.openDay(view.dateKey(day)); },
    showDays: actions.showDays,
    moved: redraw,
    above: actions.onAbove,
  };
  const loadRelief = () => {
    if (relief || !input?.launch || !input.groundAlong || performance.now() - reliefAskedAt < RELIEF_RETRY_MS) return;
    reliefAskedAt = performance.now();
    launchRelief(point, input.groundAlong, disposed.signal).then(found => {
      if (!found || disposed.signal.aborted) return;
      relief = found;
      redraw();
    }, () => { /* The plain slope stays until a later drawing asks again. */ });
  };

  return {
    update(next) {
      input = next;
      if (next.above !== undefined) cursor.above = next.above;
      renew();
    },
    windgram(w, h) {
      sizes.windgram = [w, h];
      windgram ??= mountChart('windgram', hosts.windgram, () => hosts.windgram.inert ? null : hosts.status, cursor, chartActions);
      drawWindgram();
      loadRelief();
    },
    sounding(w, h) {
      sizes.sounding = [w, h];
      sounding ??= mountChart('sounding', hosts.sounding, () => hosts.windgram.inert ? hosts.status : null, cursor, chartActions);
      drawSounding();
    },
    isSelectedDrawn() {
      if (!view || !input || input.selected === null) return false;
      const t = view.timeOf(input.selected), day = Math.floor(t / 24), key = view.dateKey(day);
      return input.days[0]! <= key && key <= input.days.at(-1)! && view.hours.includes(t - day * 24);
    },
    dispose() {
      disposed.abort();
      windgram?.dispose();
      sounding?.dispose();
      windgram = sounding = null;
      input = view = null;
    },
  };
}
