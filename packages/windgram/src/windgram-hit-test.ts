// Maps chart coordinates and event targets onto an inspectable hour and height.

import { cloudsAtHeight } from './windgram-inspector.ts';
import { clamp } from './windgram-format.ts';
import { panelContainingX } from './windgram-panels.ts';
import { heightToY, yToHeight } from './windgram-vertical.ts';
import type { WindgramView } from './windgram-view.ts';

export const TOL_SNAP_PX = 16;

/** Lowest inspectable height: 10 m above site or model ground, inside the scale. */
export function minInspectHeightM(view: WindgramView, hourIndex: number): number {
  const source = view.sourceHours[hourIndex];
  const groundM = source?.fineTerrainM ?? source?.modelTerrainM ?? view.floorM;
  const modelFloor10M = source?.modelTerrainM !== null && source?.modelTerrainM !== undefined
    ? source.modelTerrainM + 10
    : -Infinity;
  return Math.min(view.topM, Math.max(view.floorM, groundM + 10, modelFloor10M));
}

/** The hour's Top of Lift when it lies inside the scale. */
export function visibleTolM(view: WindgramView, hourIndex: number): number | null {
  const tol = view.hours[hourIndex]?.usableLiftTopM ?? null;
  return tol !== null && tol >= view.floorM && tol <= view.topM ? tol : null;
}

export function dayBannerKey(target: EventTarget | null): string | null {
  if (!target || typeof (target as Element).closest !== 'function') return null;
  const banner = (target as Element).closest('[data-windgram-day]');
  return banner?.getAttribute('data-windgram-day') ?? null;
}

/** The x stretches where a click lands on an hour, as `resolveChartPointer` reads them: the time track. */
export function hourSpans(view: WindgramView, visibleHours: readonly number[]): { left: number; right: number }[] {
  if (!view.dayPanels?.length) {
    return view.hours.length ? [{ left: view.hours[0]!.x - view.columnWidth / 2, right: view.hours.at(-1)!.x + view.columnWidth / 2 }] : [];
  }
  return view.dayPanels.flatMap(panel => {
    const hours = visibleHours.filter(idx => idx >= panel.startHourIndex && idx <= panel.endHourIndex);
    if (panel.endHourIndex < panel.startHourIndex || !hours.length) return [];
    let spans = [{ left: view.hours[hours[0]!]!.x - panel.columnWidth / 2, right: view.hours[hours.at(-1)!]!.x + panel.columnWidth / 2 }];
    for (const gap of panel.uncoveredSpans) {
      spans = spans.flatMap(span => [{ left: span.left, right: Math.min(span.right, gap.x) }, { left: Math.max(span.left, gap.x + gap.width), right: span.right }])
        .filter(span => span.right > span.left);
    }
    return spans;
  });
}

export function resolveChartPointer(
  view: WindgramView,
  visibleHours: readonly number[],
  position: { readonly x: number; readonly y: number },
): { hourIndex: number; heightM?: number; snapTol: boolean } | null {
  if (position.x < view.left || position.x > view.left + view.plotWidth) return null;
  let candidateHours = visibleHours;
  if (view.dayPanels?.length) {
    const panel = panelContainingX(view.dayPanels, position.x);
    if (!panel || panel.endHourIndex < panel.startHourIndex) return null;
    if (panel.uncoveredSpans.some(span => position.x >= span.x && position.x <= span.x + span.width)) {
      return null;
    }
    candidateHours = visibleHours.filter(idx => idx >= panel.startHourIndex && idx <= panel.endHourIndex);
    if (!candidateHours.length) return null;
    const dataLeft = view.hours[candidateHours[0]!].x - panel.columnWidth / 2;
    const dataRight = view.hours[candidateHours.at(-1)!].x + panel.columnWidth / 2;
    if (position.x < dataLeft || position.x > dataRight) return null;
  } else {
    const dataLeft = view.hours[0].x - view.columnWidth / 2;
    const dataRight = view.hours.at(-1)!.x + view.columnWidth / 2;
    if (position.x < dataLeft || position.x > dataRight) return null;
  }
  const hourIndex = candidateHours.reduce((best, index) =>
    Math.abs(view.hours[index].x - position.x) < Math.abs(view.hours[best].x - position.x) ? index : best);
  if (position.y < view.top || position.y > view.bottom) {
    return position.y >= 0 && position.y <= view.height ? { hourIndex, snapTol: true } : null;
  }
  const tolM = visibleTolM(view, hourIndex);
  const rawM = yToHeight(view, position.y);
  const minFloorM = minInspectHeightM(view, hourIndex);
  const heightM = rawM <= minFloorM ? minFloorM : clamp(Math.round(rawM / 2) * 2, minFloorM, view.topM);
  if (tolM !== null && Math.abs(position.y - heightToY(view, tolM)) <= TOL_SNAP_PX) {
    // The deck takes priority inside overlapping cloud. Compare the actual readings at both heights.
    const { cloudGap, activeCloudLayer } = cloudsAtHeight(view, hourIndex, heightM);
    const lift = cloudsAtHeight(view, hourIndex, tolM);
    const sameSpan = cloudGap ? cloudGap.baseM === lift.cloudGap?.baseM
      : !activeCloudLayer || activeCloudLayer === lift.activeCloudLayer;
    if (sameSpan || Math.abs(rawM - tolM) <= 1) return { hourIndex, heightM: tolM, snapTol: true };
  }
  return { hourIndex, heightM, snapTol: false };
}
