import { formatZoneTime, zoneDateKey } from '@av/client';
import type { OverlayState } from '../features/raster/raster-overlay';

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

interface StatusContext {
  readonly pendingModel: string | null;
  readonly resolving: boolean;
  readonly expired: boolean;
  readonly timeZone: string;
  /** The Field is hidden, so it shows no hour. */
  readonly fieldHidden?: boolean;
}

/** The timeline status line and tile notice for the raster overlay state. */
export function overlayNotices(state: OverlayState, ctx: StatusContext): { frameStatus: string; overviewFailed: number; tileError: string } {
  const { displayed, requested, quality, viewLoading, overviewFailed, incomplete, replacementFailed } = state;
  const { pendingModel } = ctx;
  if (ctx.fieldHidden) return { frameStatus: ctx.expired ? 'Forecast expired' : pendingModel || ctx.resolving ? 'Loading forecast…' : 'Field hidden', overviewFailed: 0, tileError: pendingModel ? `Loading ${pendingModel}…` : '' };
  const pending = requested && (!displayed || displayed.build !== requested.build || displayed.layer !== requested.layer || displayed.frame !== requested.frame);
  const displayedTime = displayed?.build.manifest.frames.find(frame => frame.id === displayed.frame)?.validTime;
  const displayedLabel = displayedTime ? formatZoneTime(Date.parse(displayedTime), ctx.timeZone, 'stamp') : '';
  const frameStatus = !displayed ? requested ? replacementFailed ? 'Forecast unavailable · No forecast shown' : 'Loading selected time · No forecast shown' : ctx.expired ? 'Forecast expired' : pendingModel || ctx.resolving ? 'Loading forecast…' : 'No forecast shown'
    : pending ? `Showing ${displayedLabel} · ${replacementFailed ? 'Selected time unavailable' : 'Loading selected time…'}`
      : quality === 'overview' ? `${displayedLabel} · Overview${replacementFailed ? ' · Detail unavailable' : ' · Loading detail…'}`
        : viewLoading ? `${displayedLabel} · Loading this view…` : `${displayedLabel} · ${incomplete ? 'Detail incomplete' : 'Full detail'}`;
  const tileError = replacementFailed ? 'Couldn\'t load this time' : incomplete ? 'Some tiles failed to load' : pendingModel ? `Loading ${pendingModel}…` : '';
  return { frameStatus, overviewFailed, tileError };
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
