import { formatZoneTime, type PinnedBuild } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { solarPosition } from '@av/solar';
import type { PreviewStore } from '../../stores/app-store';
import type { OverlayState } from '../../channels/overlay-state';
import { xcStatusFor } from '../xc/xc-status';

type View = PreviewStore['view'];

export function xcSolarNight(forecast: {
  readonly build: PinnedBuild | null;
  readonly selectedFrame: string | null;
  readonly mapCenter?: { readonly lat: number; readonly lng: number } | null;
}): boolean {
  const { build, selectedFrame, mapCenter } = forecast;
  if (!build || !selectedFrame || !mapCenter) return false;
  const f = renderedFrames(build.manifest).find(item => item.id === selectedFrame);
  return !!f && !solarPosition(mapCenter.lat, mapCenter.lng, Date.parse(f.validTime)).isDaylight;
}

/** One toast; hidden while `text` is empty. */
interface ToastItem {
  readonly id?: string;
  readonly tone: 'info' | 'warn' | 'error' | 'busy';
  readonly text: string;
  readonly title?: string;
  /** The toast offers Update, which adopts the newer run. */
  readonly update?: true;
  /** The toast offers Reload, which reloads the page after a GPU context loss. */
  readonly reload?: true;
  /** Optional navigation link rendered alongside the toast text. */
  readonly link?: { readonly href: string; readonly label: string };
}

interface StatusContext {
  readonly pendingModel: string | null;
  readonly resolving: boolean;
  readonly expired: boolean;
  readonly timeZone: string;
  /** What shows in place of the Field when it is hidden or Ridge draws: then it shows no hour. */
  readonly fieldHidden?: string;
}

/** The timeline status line and tile notice for the raster overlay state. */
export function overlayNotices(state: OverlayState, ctx: StatusContext): { frameStatus: string; tileError: string } {
  const { displayed, requested, quality, viewLoading, incomplete, replacementFailed } = state;
  const { pendingModel } = ctx;
  if (ctx.fieldHidden) return { frameStatus: ctx.expired ? 'Forecast expired' : pendingModel || ctx.resolving ? 'Loading forecast…' : ctx.fieldHidden, tileError: pendingModel ? `Loading ${pendingModel}…` : '' };
  const pending = requested && (!displayed || displayed.build !== requested.build || displayed.layer !== requested.layer || displayed.frame !== requested.frame);
  const displayedTime = displayed?.build.manifest.frames.find(frame => frame.id === displayed.frame)?.validTime;
  const displayedLabel = displayedTime ? formatZoneTime(Date.parse(displayedTime), ctx.timeZone, 'stamp') : '';
  const frameStatus = !displayed ? requested ? replacementFailed ? 'Forecast unavailable · No forecast shown' : 'Loading selected time · No forecast shown' : ctx.expired ? 'Forecast expired' : pendingModel || ctx.resolving ? 'Loading forecast…' : 'No forecast shown'
    : pending ? `Showing ${displayedLabel} · ${replacementFailed ? 'Selected time unavailable' : 'Loading selected time…'}`
      : quality === 'overview' ? `${displayedLabel} · Overview${replacementFailed ? ' · Detail unavailable' : ' · Loading detail…'}`
        : viewLoading ? `${displayedLabel} · Loading this view…` : `${displayedLabel} · ${incomplete ? 'Detail incomplete' : 'Full detail'}`;
  const tileError = replacementFailed ? 'Couldn\'t load this time' : incomplete ? 'Some tiles failed to load' : pendingModel ? `Loading ${pendingModel}…` : '';
  return { frameStatus, tileError };
}

/** The overlay's status line and tile notice, derived from the store on each read. */
export function overlayStatus(view: View): { frameStatus: string; tileError: string } {
  const { pendingModel, resolving, expired, timeZone } = view.forecast.value, intent = view.intent.value;
  const xcFail = intent.xcDistance ? xcStatusFor(true, view.notices.value.xcFailed) : null;
  const xcLabel = xcFail ?? (intent.xcWindow !== 'hour' ? 'XC reach · Day peak' : xcSolarNight(view.forecast.value) ? 'XC reach · Night' : 'XC reach');
  const base = overlayNotices(view.overlay.value, {
    pendingModel, resolving, expired, timeZone,
    fieldHidden: !intent.liftVisible ? 'Field hidden' : intent.ridge ? 'Ridge' : intent.xcDistance ? xcLabel : undefined
  });
  if (intent.liftVisible && !intent.ridge && intent.xcDistance && !pendingModel) {
    const xf = view.notices.value.xcFailed;
    if (xf && xf !== 'coarse') return { frameStatus: base.frameStatus, tileError: xcStatusFor(true, xf) ?? '' };
  }
  return base;
}

/** The tile notice alone, without formatting `frameStatus` on every scrub. */
export function overlayTileError(view: View): string {
  if (view.notices.value.gpuLost) return '';
  const pendingModel = view.forecast.value.pendingModel, intent = view.intent.value;
  if (!intent.liftVisible || intent.ridge) return pendingModel ? `Loading ${pendingModel}…` : '';
  if (intent.xcDistance) {
    if (pendingModel) return `Loading ${pendingModel}…`;
    const xf = view.notices.value.xcFailed;
    return xf && xf !== 'coarse' ? (xcStatusFor(true, xf) ?? '') : '';
  }
  const { replacementFailed, incomplete } = view.overlay.value;
  return replacementFailed ? 'Couldn\'t load this time' : incomplete ? 'Some tiles failed to load' : pendingModel ? `Loading ${pendingModel}…` : '';
}

/** The toast stack under the top bar, in order; `offline` adds the synthetic-data notice first. */
export function toastList(notices: Pick<View['notices']['value'], 'horizon' | 'hint' | 'hintTone' | 'places' | 'newRun' | 'newRunState' | 'basemapDown' | 'satelliteFailed' | 'gpuLost' | 'error' | 'errorLink'>, tileError: string, location: View['location']['value'], offline: boolean, networkOnline = true): readonly ToastItem[] {
  return [
    ...offline ? [{ tone: 'warn', text: 'Synthetic fixture data' } as const] : [],
    { id: 'horizon-notice', tone: 'info', text: notices.horizon },
    { id: 'shortcut-hint', tone: notices.hintTone ?? 'info', text: notices.hint },
    { id: 'places-status', tone: 'warn', text: notices.places ?? '' },
    { id: 'location-status', tone: location.busy ? 'busy' : 'info', text: location.message, title: location.detail },
    notices.newRunState === 'loading' ? { id: 'new-run', tone: 'busy', text: notices.newRun } : { id: 'new-run', tone: notices.newRunState === 'retry' ? 'warn' : 'info', text: notices.newRun, update: true },
    { id: 'gpu-lost', tone: 'warn', text: notices.gpuLost ? 'Map display reset' : '', reload: true },
    { id: 'tile-error', tone: 'error', text: tileError },
    // A forecast-tile failure, or the model chip's offline glyph, already says why the map is short.
    { id: 'basemap-down', tone: 'warn', text: !tileError && networkOnline ? (notices.basemapDown ? 'Map tiles unavailable' : notices.satelliteFailed ? 'Satellite tiles unavailable' : '') : '' },
    { id: 'error', tone: 'error', text: notices.error, ...(notices.error && notices.errorLink ? { link: notices.errorLink } : {}) }
  ];
}
