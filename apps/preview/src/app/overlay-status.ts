import { formatZoneTime, zoneDateKey } from '@av/client';
import type { OverlayState } from '../channels/overlay-state';

export function sameSelection(a: OverlayState['displayed'], b: OverlayState['displayed']): boolean {
  return a === b || (!!a && !!b && a.build === b.build && a.layer === b.layer && a.frame === b.frame);
}

function sameList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  const la = a?.length ?? 0, lb = b?.length ?? 0;
  if (la !== lb) return false;
  for (let i = 0; i < la; i++) if (a![i] !== b![i]) return false;
  return true;
}

/** True when a raster state change alters anything the UI shows. */
export function overlayUiChanged(prev: OverlayState, next: OverlayState): boolean {
  return !(
    sameSelection(prev.displayed, next.displayed)
    && sameSelection(prev.requested, next.requested)
    && prev.starMarks === next.starMarks
    && prev.quality === next.quality
    && prev.viewLoading === next.viewLoading
    && prev.overviewReady === next.overviewReady
    && prev.overviewTotal === next.overviewTotal
    && prev.overviewFailed === next.overviewFailed
    && prev.incomplete === next.incomplete
    && prev.replacementFailed === next.replacementFailed
    && Boolean(prev.limited) === Boolean(next.limited)
    && sameList(prev.previewReadyFrames, next.previewReadyFrames)
    && sameList(prev.detailReadyFrames, next.detailReadyFrames)
    && sameList(prev.detailDrawableFrames, next.detailDrawableFrames)
  );
}

/**
 * Short visible note for the timeline readout while the map still shows another hour than the one
 * selected: `Showing 13:00 · loading`, with the weekday when that hour is on another local day. Empty
 * when the map shows the selection.
 */
export function shownTimeNote(state: Pick<OverlayState, 'displayed' | 'requested' | 'replacementFailed'>, timeZone: string): string {
  const { displayed, requested } = state;
  if (!displayed || !requested || (displayed.build === requested.build && displayed.frame === requested.frame)) return '';
  const time = (selection: NonNullable<OverlayState['displayed']>) => {
    const valid = selection.build.manifest.frames.find(frame => frame.id === selection.frame)?.validTime;
    return valid ? Date.parse(valid) : Number.NaN;
  };
  const shownMs = time(displayed), wantedMs = time(requested);
  if (!Number.isFinite(shownMs)) return '';
  const otherDay = Number.isFinite(wantedMs) && zoneDateKey(shownMs, timeZone) !== zoneDateKey(wantedMs, timeZone);
  return `Showing ${zoneClock(shownMs, timeZone, otherDay)} · ${state.replacementFailed ? 'unavailable' : 'loading'}`;
}

/** "14:00" at `ms` in `timeZone`, or "Sun 14:00" with `weekday`. */
export function zoneClock(ms: number, timeZone: string, weekday = false): string {
  const clock = formatZoneTime(ms, timeZone, 'clock').split(' (')[0]!;
  return weekday ? `${new Date(`${zoneDateKey(ms, timeZone)}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short' })} ${clock}` : clock;
}
