/** Route's lazy wing picker, task choices and conversion to a ground schedule. */
import { baseUnitSystem, type DisplayUnits } from '@av/client';
import type { Turnpoint } from '@av/client/route/model';
import { DEFAULT_XC_POLAR, XC_ROUTE_MODES, type XcPolarId, type XcRouteMode } from '@av/contracts/layers';
import type { RouteEstimateResponse, SuggestedXcRoute } from '@av/contracts/xc-route';
import { Glyph } from '../../ui/glyphs';
import { dispDist, WING_CHOICES } from '../xc/xc-choices';
import { fetchRouteEstimate, routeEstimateQuery } from '@av/client/xc';

const MODE_META: Readonly<Record<XcRouteMode, readonly [string, string]>> = {
  fai: ['Δ', 'FAI triangle'], flat: ['▽', 'Flat triangle'], oar: ['⇄', 'Out & return'], open: ['→', 'Open distance']
};

function XcWingRow({ xcPolar = DEFAULT_XC_POLAR, onPolar }: {
  readonly xcPolar?: XcPolarId;
  readonly onPolar: (id: XcPolarId) => void;
}) {
  return (
    <div class="route-speed-head" role="group" aria-label="Wing">
      <span class="route-pop-label">Wing</span>
      <span class="route-wing-choices route-speed-mode">
        {WING_CHOICES.map(([id, label, tip]) => (
          <button key={id} type="button" aria-pressed={xcPolar === id} aria-label={tip} title={tip} onClick={() => onPolar(id)}>{label}</button>
        ))}
      </span>
    </div>
  );
}

function unpackSuggestedRoute(route: SuggestedXcRoute, o: Turnpoint) {
  const points: Turnpoint[] = route.turnpoints.map((tp, i, all) => {
    if (i === 0 || (route.closed && i === all.length - 1)) return tp.name ? { ...o, name: tp.name } : o;
    return { lat: tp.lat, lon: tp.lon, ...(tp.name ? { name: tp.name } : {}) };
  });
  return {
    points,
    taskSpeed: Math.max(5, Math.min(80, Math.round(route.averageSpeedKmh))),
    legSpeeds: route.legSpeedsKmh?.length === points.length - 1 ? route.legSpeedsKmh.map(v => Math.max(0.5, v / 3.6)) : null,
    dwellS: Math.round(route.launchDwellSeconds ?? 0),
    startMs: Date.parse(route.startTime)
  };
}

function XcSuggestBar({ estimate, suggesting, activeMode, units, onPick, onRefresh }: {
  readonly estimate: RouteEstimateResponse | null;
  readonly suggesting: boolean;
  readonly activeMode: XcRouteMode | null;
  readonly units: DisplayUnits;
  readonly onPick?: (mode: XcRouteMode) => void;
  readonly onRefresh?: () => void;
}) {
  const imperial = baseUnitSystem(units) === 'imperial', unit = imperial ? 'mi' : 'km';
  const btnTip = suggesting ? 'Finding routes…' : 'Suggest route';
  return (
    <div class="route-suggest-bar" aria-busy={suggesting ? 'true' : undefined}>
      <div class="route-suggest-modes" role="group" aria-label="Suggested tasks">
        {XC_ROUTE_MODES.map(m => {
          const [icon, label] = MODE_META[m];
          const found = estimate?.routes.find(r => r.mode === m);
          const dist = found ? `${dispDist(found.distanceKm, imperial)} ${unit}` : suggesting ? '…' : '—';
          const tip = `${label}, ${found ? dist : suggesting ? 'loading' : 'unavailable'}`;
          return (
            <button key={m} type="button" class="route-suggest-pill" data-mode={m} disabled={!found}
              aria-pressed={!!found && activeMode === m} aria-label={tip} title={tip} onClick={() => onPick?.(m)}>
              <span aria-hidden="true">{icon}</span><span>{dist}</span>
            </button>
          );
        })}
      </div>
      <button type="button" class="route-tool route-suggest-btn" aria-label={btnTip} title={btnTip}
        aria-busy={suggesting ? 'true' : undefined} disabled={suggesting} onClick={() => onRefresh?.()}>
        <Glyph id={suggesting ? 'busy' : 'xc-distance'} width={16} height={16} class={suggesting ? 'xc-spin' : undefined} />
      </button>
      {suggesting ? <span class="route-progress" data-run /> : null}
    </div>
  );
}

export const routeSuggestions = { fetchRouteEstimate, routeEstimateQuery, unpackSuggestedRoute, XcSuggestBar, XcWingRow };
