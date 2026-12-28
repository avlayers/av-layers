/** Lazy XC reach Field, Key controls and legend. */
import type { ComponentType } from 'preact';
import { computed, signal } from '@preact/signals';
import { baseUnitSystem } from '@av/client';
import { displayedWindSpeed, KPH_PER_MPS, windSpeedUnitLabel } from '@av/contracts/units';
import { XC_POLAR_SPEEDS_KMH } from '@av/contracts/xc-file';
import type { PreviewContext } from '../../app/context';
import type { PreviewCommands } from '../../app/preview-commands';
import { apiBaseUrl } from '../../app/services';
import { rgba } from '../../layers/bands';
import type { PreviewIntent } from '../../stores/app-store';
import type { LegendModel } from '../controls/legend-model';
import { dispDist, WING_CHOICES } from './xc-choices';
import { resolveXcSettings, XC_DEFAULTS } from './xc-settings';
import { installXcField } from './xc-field';
import { sampleXcRgba, XC_MIN_KM, xcStatusFor, type XcDisplay, type XcFailureState } from './xc-status';

const HATCH_RED = '#dc2626e0 0 1.6px';
const HAZARD_CROSS_HATCH = `repeating-linear-gradient(45deg,${HATCH_RED},#0000 0 6px),repeating-linear-gradient(-45deg,${HATCH_RED},#fff4 1.6px 2.8px,#0000 0 6px)`;

export function xcLegend(
  intent: Pick<PreviewIntent, 'units' | 'xcShape' | 'xcWindow' | 'xcPolar'>
): LegendModel {
  const { units } = intent;
  const { xcShape: shape, xcWindow: windowMode, xcPolar: polar } = resolveXcSettings(intent);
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
      ], v => commands.setXcShape(v))}
      {row('Wing', xc.xcPolar, WING_CHOICES, v => commands.setXcPolar(v))}
      {row('Window', xc.xcWindow, [
        ['hour', 'From hour'],
        ['day', 'Day peak']
      ], v => commands.setXcWindow(v))}
    </>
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
  const shape = signal(XC_DEFAULTS.xcShape), windowMode = signal(XC_DEFAULTS.xcWindow), polar = signal(XC_DEFAULTS.xcPolar);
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
    const xc = resolveXcSettings(intent);
    shape.value = xc.xcShape;
    windowMode.value = xc.xcWindow;
    polar.value = xc.xcPolar;
    active.value = !!intent.xcDistance && intent.liftVisible && !intent.peeking && !live.glide?.active.peek();
  };
  update();
  return { update, clear() { active.value = false; }, destroy: stop };
}
