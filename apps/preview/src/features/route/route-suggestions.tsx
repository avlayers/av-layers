/** Route's lazy wing picker, task choices and conversion to a ground schedule. */
import { baseUnitSystem, type DisplayUnits } from '@av/client';
import { unpackSuggestedRoute } from '@av/client/route/suggestion';
import { DEFAULT_XC_POLAR, XC_ROUTE_MODES, type XcPolarId, type XcRouteMode } from '@av/contracts/layers';
import { resolveXcEstimateTime, type RouteEstimateResponse, type XcWindowMode } from '@av/contracts/xc-route';
import { Glyph } from '../../ui/glyphs';
import { dispDist, UNFLYABLE_TIP, WINDOW_CHOICES, WING_CHOICES, xcTaskCue } from '../xc/xc-choices';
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
      <div class="route-speed-head" role="group" aria-label="Wing">
        <span class="route-pop-label">Wing</span>
        <span class="route-wing-choices route-speed-mode">
          {WING_CHOICES.map(([id, label, tip]) => (
            <button key={id} type="button" aria-pressed={xcPolar === id} aria-label={label === 'HG' ? `HG: ${tip}` : tip} title={tip} onClick={() => onPolar(id)}>{label}</button>
          ))}
        </span>
      </div>
      {onStart ? (
        <div class="route-speed-head" role="group" aria-label="Start">
          <span class="route-pop-label">Start</span>
          <span class="route-wing-choices route-speed-mode">
            {WINDOW_CHOICES.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={xcStart === id} onClick={() => onStart(id)}>{label}</button>
            ))}
          </span>
        </div>
      ) : null}
    </>
  );
}

function XcSuggestBar({ estimate, suggesting, activeMode, units, onPick, onRefresh }: {
  readonly estimate: RouteEstimateResponse | null;
  readonly suggesting: boolean;
  readonly activeMode: XcRouteMode | null;
  readonly units: DisplayUnits;
  readonly onPick?: (mode: XcRouteMode) => void;
  readonly onRefresh?: () => void;
}) {
  if (!estimate && !suggesting) return null;
  const imperial = baseUnitSystem(units) === 'imperial', unit = imperial ? 'mi' : 'km';
  const emptyReason = !suggesting && estimate && !estimate.routes.length
    ? UNFLYABLE_TIP[estimate.summary.unflyableReason ?? 'unavailable']
    : null;
  const isHazard = emptyReason !== null && estimate?.summary.unflyableReason === 'hazard';
  const btnTip = suggesting ? 'Finding routes…' : emptyReason ? `${emptyReason} · Suggest route` : 'Suggest route';
  return (
    <div class="route-suggest-bar" aria-busy={suggesting ? 'true' : undefined}>
      {emptyReason ? (
        <div class="route-sens-pill route-suggest-empty" role="status" data-tone={isHazard ? 'hazard' : 'muted'}>
          {isHazard ? <Glyph id="warn" width={14} height={14} /> : null}
          <span>{emptyReason}</span>
        </div>
      ) : (
        <div class="route-suggest-modes" role="group" aria-label="Suggested tasks">
          {XC_ROUTE_MODES.map(m => {
            const [icon, label] = MODE_META[m];
            const found = estimate?.routes.find(r => r.mode === m);
            const dist = found ? `${dispDist(found.distanceKm, imperial)} ${unit}` : suggesting ? '…' : '—';
            const danger = Boolean(found?.dangerAirspace);
            const windy = Boolean(found?.windAdvisory);
            const cue = found && !danger && !windy ? xcTaskCue(found) : null;
            const tip = `${label}, ${found ? `${dist}${danger ? ', Danger' : ''}${windy ? ', Windy' : ''}${cue ? `, ${cue[1]}` : ''}` : suggesting ? 'loading' : 'unavailable'}`;
            return (
              <button key={m} type="button" class="route-suggest-pill" data-mode={m} disabled={!found}
                aria-pressed={!!found && activeMode === m} aria-label={tip} title={tip} onClick={() => onPick?.(m)}>
                <span aria-hidden="true">{icon}</span><span>{dist}</span>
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

export const routeSuggestions = { fetchRouteEstimate, resolveXcEstimateTime, routeEstimateQuery, unpackSuggestedRoute, XcSuggestBar, XcWingRow };
