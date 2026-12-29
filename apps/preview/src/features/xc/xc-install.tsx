/** Lazy XC reach Field, Key controls and legend. */
import type { ComponentType } from 'preact';
import { computed, signal } from '@preact/signals';
import { baseUnitSystem } from '@av/client';
import { displayedWindSpeed, KPH_PER_MPS, windSpeedUnitLabel } from '@av/contracts/units';
import { XC_POLAR_SPEEDS_KMH } from '@av/contracts/xc-file';
import type { PreviewContext } from '../../app/context';
import type { PreviewCommands } from '../../app/preview-commands';
import { apiBaseUrl } from '../../app/services';
import { bandSwatches, rgba } from '../../layers/bands';
import type { PreviewIntent } from '../../stores/app-store';
import { DEFAULT_THEME } from '../../themes/registry';
import { effectiveMapTheme } from '../map/basemap';
import type { LegendModel } from '../controls/legend-model';
import { dispDist, WING_CHOICES } from './xc-choices';
import { resolveXcSettings } from './xc-settings';
import { installXcField } from './xc-field';
import { sampleXcRgba, XC_MIN_KM, xcStatusFor, type XcDisplay, type XcFailureState } from './xc-status';

const mapThemeFor = (i: Partial<Pick<PreviewIntent, 'theme' | 'satelliteActive'>>) =>
  effectiveMapTheme(i.theme ?? DEFAULT_THEME, !!i.satelliteActive);

export function xcLegend(
  intent: Pick<PreviewIntent, 'units' | 'xcShape' | 'xcWindow' | 'xcPolar' | 'xcHatches'> & Partial<Pick<PreviewIntent, 'theme' | 'satelliteActive'>>
): LegendModel {
  const { units } = intent;
  const { xcShape: shape, xcWindow: windowMode, xcPolar: polar, xcHatches: hatches } = resolveXcSettings(intent);
  const mapTheme = mapThemeFor(intent);
  const imperial = baseUnitSystem(units) === 'imperial', unit = imperial ? 'mi' : 'km';
  const stops = [XC_MIN_KM, 35, 65, 105, 155, 220].map(km => ({
    color: rgba(sampleXcRgba(Math.max(18, km))),
    label: `${dispDist(km, imperial)}${km === 220 ? '+' : ''}`
  }));
  const speedTxt = `${displayedWindSpeed(XC_POLAR_SPEEDS_KMH[polar] / KPH_PER_MPS, units) ?? XC_POLAR_SPEEDS_KMH[polar]} ${windSpeedUnitLabel(units)}`;
  const w = WING_CHOICES.find(c => c[0] === polar) ?? WING_CHOICES[1]!;
  const marks = [
    ...(shape === 'open' ? [{ color: 'var(--av-surface-hover)', label: '→ best course' }] : []),
    ...(hatches ? [{ color: bandSwatches(mapTheme).hatch!, label: 'hazard' }] : [])
  ];
  return {
    title: `XC reach · ${shape === 'triangle' ? 'Triangle' : 'Open'} (${unit})`,
    stops,
    reference: `${windowMode === 'day' ? 'Day peak' : 'From hour'} · ${w[1] === 'HG' ? w[2] : `${w[1]} PG`} (${speedTxt})`,
    note: '', noLift: '',
    cutoff: imperial ? 'Clear: < 6 mi' : 'Clear: < 10 km',
    ...(marks.length ? { marks } : {})
  };
}

function XcKeyControls({ intent, commands }: { readonly intent: PreviewIntent; readonly commands: PreviewCommands }) {
  const xc = resolveXcSettings(intent);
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
      {row('Task', xc.xcShape, [
        ['open', 'Open', 'Open distance', '→'],
        ['triangle', 'Triangle', 'Closed triangle', 'Δ']
      ], commands.setXcShape)}
      {row('Wing', xc.xcPolar, WING_CHOICES, commands.setXcPolar)}
      {row('Window', xc.xcWindow, [
        ['hour', 'From hour'],
        ['day', 'Day peak']
      ], commands.setXcWindow)}
    </>
  );
}

export function xcKey(intent: Parameters<typeof xcLegend>[0], xcFailed?: XcFailureState): {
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
  const intent = () => view.intent.value;
  const xc = computed(() => resolveXcSettings(intent()));
  const stop = installXcField({
    map: live.map!,
    baseUrl: apiBaseUrl,
    request: services.mapSource.request,
    budget: services.preparationBudget,
    relieve: bytes => {
      const before = services.preparationBudget.used;
      services.windCache.evictUnreferenced();
      services.mapCache.evictUnreferenced();
      services.gustCache.evictUnreferenced();
      let left = bytes - (before - services.preparationBudget.used);
      if (left > 0) {
        live.sky?.relievePressure(left);
        left = bytes - (before - services.preparationBudget.used);
      }
      if (left > 0) live.overlay?.relievePressure(left);
    },
    build: computed(() => view.forecast.value.expired ? null : view.forecast.value.build),
    frame,
    timeZone: computed(() => view.forecast.value.timeZone),
    active,
    shape: computed(() => xc.value.xcShape),
    windowMode: computed(() => xc.value.xcWindow),
    polar: computed(() => xc.value.xcPolar),
    hatches: computed(() => xc.value.xcHatches),
    theme: computed(() => mapThemeFor(intent())),
    opacity: computed(() => intent().opacity),
    onDisplay,
    onFailed: xcFailed => writer.notices({ xcFailed }),
    onVisible: visible
  });
  const update = () => {
    const cur = view.intent.peek();
    frame.value = view.forecast.peek().selectedFrame;
    active.value = !!cur.xcDistance && cur.liftVisible && !cur.peeking && !live.glide?.active.peek();
  };
  update();
  return { update, clear() { active.value = false; }, destroy: stop };
}
