/** Route's lazy wing picker, task choices and conversion to a ground schedule. */
import { UTC_DAY_MAX_LONGITUDE_DEG } from '../xc/xc-settings';
import { baseUnitSystem, localMs, zoneDateKey, type DisplayUnits, type PinnedBuild } from '@av/client';
import type { Turnpoint } from '@av/client/route/model';
import { unpackSuggestedRoute } from '@av/client/route/suggestion';
import { DEFAULT_XC_POLAR, XC_ROUTE_MODES, type XcPolarId, type XcRouteMode } from '@av/contracts/layers';
import { resolveXcEstimateTime, type RouteEstimateResponse, type XcWindowMode } from '@av/contracts/xc-route';
import { Glyph } from '../../ui/glyphs';
import { dispDist, formatUnflyable, WINDOW_CHOICES, WING_CHOICES, xcChoiceRow, xcTaskCue } from '../xc/xc-choices';
import { fetchRouteEstimate, routeEstimateQuery } from '@av/client/xc';

const MODE_META: Readonly<Record<XcRouteMode, readonly [string, string]>> = {
  fai: ['Δ', 'FAI triangle'], flat: ['▽', 'Flat triangle'], oar: ['⇄', 'Out & return'], open: ['→', 'Open distance']
};

function XcWingRow({ xcPolar = DEFAULT_XC_POLAR, xcStart = 'day', onPolar, onStart }: {
  readonly xcPolar?: XcPolarId;
  readonly xcStart?: XcWindowMode;
  readonly onPolar: (id: XcPolarId) => void;
  readonly onStart?: (mode: XcWindowMode) => void;
}) {
  return (
    <>
      {xcChoiceRow('Wing', xcPolar, WING_CHOICES, onPolar, true)}
      {onStart && xcChoiceRow('Start', xcStart, WINDOW_CHOICES, onStart, true)}
    </>
  );
}

function XcSuggestBar({ estimate, suggesting, activeMode, units, timeZone, warning, onPick, onRefresh }: {
  readonly estimate: RouteEstimateResponse | null;
  readonly suggesting: boolean;
  readonly activeMode: XcRouteMode | null;
  readonly units: DisplayUnits;
  readonly timeZone?: string;
  readonly warning?: string;
  readonly onPick?: (mode: XcRouteMode) => void;
  readonly onRefresh?: () => void;
}) {
  if (!estimate && !suggesting) return null;
  const imperial = baseUnitSystem(units) === 'imperial', unit = imperial ? 'mi' : 'km';
  const empty = !suggesting && estimate && !estimate.routes.length
    ? formatUnflyable(estimate.summary, units, timeZone)
    : null;
  const btnTip = suggesting ? 'Finding routes…' : empty ? `${empty.label} · Suggest route` : 'Suggest route';
  return (
    <div class="route-suggest-bar" aria-busy={suggesting ? 'true' : undefined}>
      {empty ? (
        <div class="route-sens-pill route-suggest-empty" role="status" data-tone={empty.tone} title={empty.text !== empty.label ? empty.text : undefined}>
          {empty.glyph ? <Glyph id={empty.glyph} width={14} height={14} /> : null}
          <span>{empty.text}</span>
        </div>
      ) : (
        <div class="route-suggest-modes" role="group" aria-label="Suggested tasks">
          {XC_ROUTE_MODES.map(m => {
            const [icon, label] = MODE_META[m];
            const found = estimate?.routes.find(r => r.mode === m);
            const dist = found ? `${dispDist(found.distanceKm, imperial)} ${unit}` : suggesting ? '…' : '—';
            const danger = found?.dangerAirspace, windy = found?.windAdvisory;
            const cue = found && (found.domainClipped || (!danger && !windy)) ? xcTaskCue(found, estimate?.summary.forecastEndsAt, timeZone) : null;
            const tip = found ? [label, dist, warning, danger && 'Danger', windy && 'Windy', cue?.[1]].filter(Boolean).join(', ')
              : `${label}, ${suggesting ? 'loading' : 'unavailable'}`;
            return (
              <button key={m} type="button" class="route-suggest-pill" data-mode={m} disabled={!found}
                aria-pressed={!!found && activeMode === m} aria-label={tip} title={tip} onClick={() => onPick?.(m)}>
                <span aria-hidden="true">{icon}</span><span>{dist}</span>
                {found && warning ? <span class="route-verdict" data-tone="warn">{warning}</span> : null}
                {danger ? <span class="route-verdict" data-tone="warn"><Glyph id="warn" width={12} height={12} />Danger</span> : null}
                {windy ? <span class="route-verdict" data-tone="warn"><Glyph id="wind" width={12} height={12} />Windy</span> : null}
                {cue ? <Glyph id={cue[0]} width={12} height={12} /> : null}
              </button>
            );
          })}
        </div>
      )}
      <button type="button" class="route-tool route-suggest-btn" aria-label={btnTip} title={btnTip}
        aria-busy={suggesting ? 'true' : undefined} disabled={suggesting} onClick={() => onRefresh?.()}>
        <Glyph id={suggesting ? 'busy' : 'xc-distance'} width={16} height={16} class={suggesting ? 'xc-spin' : undefined} />
      </button>
      {suggesting ? <span class="route-progress" data-run /> : null}
    </div>
  );
}

function buildSuggestQuery(
  pinned: PinnedBuild,
  { lat, lon, launchAltM: ground }: Turnpoint,
  ms: number | null,
  mode: XcWindowMode,
  rZone: { readonly timeZone: string; readonly fallback: boolean },
  frames: Parameters<typeof resolveXcEstimateTime>[1],
  polar: XcPolarId,
  controlled: RouteEstimateResponse['controlled']
) {
  const dk = ms !== null && mode === 'day' && (!rZone.fallback || Math.abs(lon) <= UTC_DAY_MAX_LONGITUDE_DEG) ? zoneDateKey(ms, rZone.timeZone) : '';
  const qMs = ms === null ? null : dk ? localMs(dk, 720, rZone.timeZone) : ms;
  const time = qMs === null ? undefined : resolveXcEstimateTime(qMs, frames, lat, lon, mode, Date.now());
  const params = { lat, lon, ground, polar, time, controlled };
  let key: string | null = null;
  try { key = `${pinned.manifest.buildId}|${routeEstimateQuery(params)}`; } catch {}
  return { pinned, key, timeZone: rZone.timeZone, params };
}

export const routeSuggestions = { buildSuggestQuery, fetchRouteEstimate, formatUnflyable, resolveXcEstimateTime, routeEstimateQuery, unpackSuggestedRoute, XcSuggestBar, XcWingRow };
