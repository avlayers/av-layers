/** Lazy installer, Key controls, legend, and Route Planner suggestion bar for XC reach. */
import type { ComponentType } from 'preact';
import { computed, signal } from '@preact/signals';
import { baseUnitSystem, type DisplayUnits, type ForecastRequestHandle, type ForecastRequestSpec, type PinnedBuild } from '@av/client';
import type { Turnpoint } from '@av/client/route/model';
import * as xcClient from '@av/client/xc';
import { XC_ROUTE_MODES, type XcRouteMode } from '@av/contracts/layers';
import { displayedWindSpeed, KPH_PER_MPS, METRES_PER_MILE, windSpeedUnitLabel } from '@av/contracts/units';
import { XC_POLAR_SPEEDS_KMH, type XcPolarId } from '@av/contracts/xc-file';
import type { RouteEstimateResponse, SuggestedXcRoute, XcShapeMode, XcWindowMode } from '@av/contracts/xc-route';
import type { PreviewContext } from '../../app/context';
import type { PreviewCommands } from '../../app/preview-commands';
import { apiBaseUrl } from '../../app/services';
import { rgba } from '../../layers/bands';
import type { PreviewIntent } from '../../stores/app-store';
import { Glyph } from '../../ui/glyphs';
import type { LegendModel } from '../controls/legend-model';
import { installXcField } from './xc-field';
import { sampleXcRgba, XC_MIN_KM, xcStatusFor, type XcDisplay, type XcFailureState } from './xc-status';

export function requestOriginEstimate(
  baseUrl: string,
  request: ((spec: ForecastRequestSpec) => ForecastRequestHandle) | undefined,
  pinned: PinnedBuild,
  first: Turnpoint,
  queryDepMs: number | null,
  polar: XcPolarId,
  foreground: boolean,
  signal: AbortSignal
) {
  return xcClient.fetchRouteEstimate(
    { baseUrl, ...(request ? { request } : {}) },
    pinned,
    {
      lat: first.lat,
      lon: first.lon,
      ...(queryDepMs !== null ? { time: new Date(queryDepMs).toISOString() } : {}),
      polar,
      ...(first.launchAltM !== undefined ? { ground: first.launchAltM } : {}),
      priority: foreground ? 'foreground' : 'background',
      signal
    }
  );
}

const WING_CHOICES: readonly (readonly [XcPolarId, string, string])[] = [
  ['pg-club', 'Club', 'Club paraglider'],
  ['pg-sport', 'Sport', 'Sport paraglider'],
  ['pg-comp', 'Comp', 'Comp paraglider'],
  ['hang-glider', 'HG', 'Hang glider']
];
const dispDist = (km: number, imp: boolean) => Math.round(imp ? (km * 1000) / METRES_PER_MILE : km);

const HAZARD_CROSS_HATCH =
  'repeating-linear-gradient(45deg,#dc2626e0 0 1.6px,#0000 0 6px),repeating-linear-gradient(-45deg,#dc2626e0 0 1.6px,#fff4 1.6px 2.8px,#0000 0 6px)';

export function xcLegend(
  intent: Pick<PreviewIntent, 'units' | 'xcShape' | 'xcWindow' | 'xcPolar'>
): LegendModel {
  const { units, xcShape: shape = 'open', xcWindow: windowMode = 'hour', xcPolar: polar = 'pg-sport' } = intent;
  const imperial = baseUnitSystem(units) === 'imperial', unit = imperial ? 'mi' : 'km';
  const stops = [XC_MIN_KM, 35, 65, 105, 155, 220].map(km => ({
    color: rgba(sampleXcRgba(Math.max(18, km))),
    label: `${dispDist(km, imperial)}${km === 220 ? '+' : ''}`
  }));
  const speedMps = XC_POLAR_SPEEDS_KMH[polar] / KPH_PER_MPS;
  const speedTxt = `${displayedWindSpeed(speedMps, units) ?? XC_POLAR_SPEEDS_KMH[polar]} ${windSpeedUnitLabel(units)}`;
  const w = WING_CHOICES.find(c => c[0] === polar) ?? WING_CHOICES[1]!;
  return {
    title: `XC reach · ${shape === 'triangle' ? 'Triangle' : 'Open'} (${unit})`,
    stops,
    reference: `${windowMode === 'day' ? 'Day peak' : 'From hour'} · ${w[1] === 'HG' ? w[2] : `${w[1]} PG`} (${speedTxt})`,
    note: '', noLift: '',
    cutoff: imperial ? 'Clear: < 6 mi' : 'Clear: < 10 km',
    marks: [
      ...(shape === 'open' ? [{ color: 'var(--av-surface-hover)', label: '→ best course' }] : []),
      { color: HAZARD_CROSS_HATCH, label: 'hazard' }
    ]
  };
}

function XcKeyControls({ intent, commands }: { readonly intent: PreviewIntent; readonly commands: PreviewCommands }) {
  const row = <T extends string>(
    label: string,
    cur: T,
    items: readonly (readonly [id: T, text: string, tip?: string, sym?: string])[],
    pick: (v: T) => void
  ) => (
    <div class="more-row" role="group" aria-label={label}>
      <span class="more-row-label">{label}</span>
      <span class="more-choices">
        {items.map(([id, text, tip, sym]) => (
          <button key={id} id={`xc-${id}`} type="button" aria-pressed={cur === id} aria-label={tip ?? text} title={tip} onClick={() => pick(id)}>
            {sym ? <><span aria-hidden="true">{`${sym} `}</span>{text}</> : text}
          </button>
        ))}
      </span>
    </div>
  );
  return (
    <>
      {row('Task', intent.xcShape ?? 'open', [
        ['open', 'Open', 'Open distance', '→'],
        ['triangle', 'Triangle', 'Closed triangle', 'Δ']
      ], v => commands.setXcShape(v))}
      {row('Wing', intent.xcPolar ?? 'pg-sport', WING_CHOICES, v => commands.setXcPolar(v))}
      {row('Window', intent.xcWindow ?? 'hour', [
        ['hour', 'From hour'],
        ['day', 'Day peak']
      ], v => commands.setXcWindow(v))}
    </>
  );
}

const MODE_META: Readonly<Record<XcRouteMode, readonly [string, string]>> = {
  fai: ['Δ', 'FAI triangle'], flat: ['▽', 'Flat triangle'], oar: ['⇄', 'Out & return'], open: ['→', 'Open distance']
};

export function XcWingRow({ xcPolar, onPolar }: {
  readonly xcPolar?: XcPolarId;
  readonly onPolar: (id: XcPolarId) => void;
}) {
  return (
    <div class="route-speed-head" role="group" aria-label="Wing">
      <span class="route-pop-label">Wing</span>
      <span class="route-wing-choices route-speed-mode">
        {WING_CHOICES.map(([id, label, tip]) => (
          <button key={id} type="button" aria-pressed={(xcPolar ?? 'pg-sport') === id} aria-label={tip} title={tip} onClick={() => onPolar(id)}>{label}</button>
        ))}
      </span>
    </div>
  );
}

export function unpackSuggestedRoute(route: SuggestedXcRoute, startOrigin: Turnpoint) {
  const last = route.turnpoints.length - 1;
  const points: Turnpoint[] = route.turnpoints.map((tp, idx) => {
    if (idx === 0 || (route.closed && idx === last)) {
      const name = tp.name ?? startOrigin.name;
      return {
        lat: startOrigin.lat, lon: startOrigin.lon,
        ...(name ? { name } : {}),
        ...(startOrigin.launchAltM !== undefined ? { launchAltM: startOrigin.launchAltM } : {})
      };
    }
    return { lat: tp.lat, lon: tp.lon, ...(tp.name ? { name: tp.name } : {}) };
  });
  return {
    points,
    taskSpeed: Math.max(5, Math.min(80, Math.round(route.averageSpeedKmh))),
    legSpeeds: route.legSpeedsKmh?.length === points.length - 1 ? route.legSpeedsKmh.map(v => Math.max(0.5, v / 3.6)) : null,
    dwellS: route.launchDwellSeconds && route.launchDwellSeconds > 0 ? Math.round(route.launchDwellSeconds) : 0,
    startMs: Date.parse(route.startTime)
  };
}

export function XcSuggestBar({ estimate, suggesting, activeMode, units, onPick, onRefresh }: {
  readonly estimate: RouteEstimateResponse | null;
  readonly suggesting: boolean;
  readonly activeMode: XcRouteMode | null;
  readonly units: DisplayUnits;
  readonly onPick?: (mode: XcRouteMode) => void;
  readonly onRefresh?: () => void;
}) {
  const imperial = baseUnitSystem(units) === 'imperial', unit = imperial ? 'mi' : 'km';
  return (
    <div class="route-suggest-bar" aria-busy={suggesting ? 'true' : undefined}>
      <div class="route-suggest-modes" role="group" aria-label="Suggested tasks">
        {XC_ROUTE_MODES.map(m => {
          const [icon, label] = MODE_META[m];
          const found = estimate?.routes.find(r => r.mode === m);
          const dist = found ? `${dispDist(found.distanceKm, imperial)} ${unit}` : '—';
          return (
            <button
              key={m}
              type="button"
              class="route-suggest-pill"
              data-mode={m}
              disabled={!found}
              aria-pressed={!!found && activeMode === m}
              aria-label={found ? `${label}, ${dist}` : `${label}, unavailable`}
              title={found ? `${label} · ${dist}` : label}
              onClick={() => onPick?.(m)}
            >
              <span aria-hidden="true">{icon}</span>
              <span>{dist}</span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        class="route-tool route-suggest-btn"
        aria-label="Suggest route"
        title="Suggest route"
        disabled={suggesting}
        onClick={() => onRefresh?.()}
      >
        <Glyph id="xc-distance" width={16} height={16} />
      </button>
    </div>
  );
}

export function xcKey(intent: PreviewIntent, xcFailed?: XcFailureState): {
  model: LegendModel;
  Ctrl: ComponentType<{ readonly intent: PreviewIntent; readonly commands: PreviewCommands }>;
  note: string;
} {
  return { model: xcLegend(intent), Ctrl: XcKeyControls, note: xcStatusFor(true, xcFailed) ?? '' };
}

export function installXcDistance(
  { live, services, store: { view, writer } }: PreviewContext,
  visible: () => void,
  onDisplay: (display: XcDisplay | null) => void
) {
  const active = signal(false), frame = signal<string | null>(null);
  const shape = signal<XcShapeMode>('open'), windowMode = signal<XcWindowMode>('hour'), polar = signal<XcPolarId>('pg-sport');
  const stop = installXcField({
    map: live.map!,
    baseUrl: apiBaseUrl,
    request: services.mapSource.request,
    budget: services.preparationBudget,
    build: computed(() => view.forecast.value.expired ? null : view.forecast.value.build),
    frame,
    timeZone: computed(() => view.forecast.value.timeZone),
    active, shape, windowMode, polar,
    opacity: computed(() => view.intent.value.opacity),
    onDisplay,
    onFailed: xcFailed => writer.notices({ xcFailed }),
    onVisible: visible
  });
  const update = () => {
    const intent = view.intent.peek();
    frame.value = view.forecast.peek().selectedFrame;
    shape.value = intent.xcShape ?? 'open';
    windowMode.value = intent.xcWindow ?? 'hour';
    polar.value = intent.xcPolar ?? 'pg-sport';
    active.value = !!intent.xcDistance && intent.liftVisible && !intent.peeking && !live.glide?.active.peek();
  };
  update();
  return { update, clear() { active.value = false; }, destroy: stop };
}
