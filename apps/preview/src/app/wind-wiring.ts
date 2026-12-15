import type { Map as MapLibreMap } from 'maplibre-gl';
import { windFromComponents, type PinnedBuild, type PreparationBudget } from '@av/client';
import type { WindDataCache } from '@av/client/wind';
import { renderedFrames } from '@av/contracts/publication';
import type { LiftSurface } from '../channels/lift-surface';
import type { WindControls } from '../features/wind/wind-controls';
import { translateWindHeight, WIND_MSL_STOPS, type WindHeight, type WindReference, type WindStyle } from '../features/wind/wind-model';
import { WindOverlay } from '../features/wind/wind-overlay';
import { createWindSession, type WindSession } from '../features/wind/wind-session';
import type { PreviewStore } from '../stores/app-store';
import type { PointWind } from '../features/point/point-feature';
import { ALOFT_M, type LaunchWind } from '../features/sites/launch-fit';
import type { createStartup } from './startup';
import { windHorizonProtectedBytes } from './memory-budget';

type Preferences = ReturnType<typeof createStartup>['preferences'];
type Scheduler = Parameters<typeof createWindSession>[0]['scheduler'];
interface WindState { style: WindStyle; visible: boolean; paused: boolean; height: WindHeight }

interface WindWiringOptions {
  readonly root: HTMLElement;
  readonly map: MapLibreMap;
  readonly store: PreviewStore;
  readonly preferences: Preferences;
  readonly apiBaseUrl: string;
  readonly lowMemory: boolean;
  readonly scheduler: Scheduler;
  readonly cache: WindDataCache;
  readonly budget: PreparationBudget;
  readonly raster: () => LiftSurface | null;
  readonly sky?: () => { relievePressure(requiredBytes?: number): boolean } | null;
  readonly shownHour: () => { build: PinnedBuild; frame: string } | null;
  readonly selectedPending: (pending: boolean) => void;
  readonly syncChannels: () => void;
  readonly preparationChanged: () => void;
  readonly pointWindChanged: () => void;
  readonly writeUrl: () => void;
  readonly destroyed: () => boolean;
  readonly aborted: () => boolean;
}

/**
 * Wind: the GPU overlay, the data session that prepares fields for the selected frame and
 * height, the lazily loaded wind controls, and the memory the raster overlay must leave for wind.
 */
export interface WindWiring {
  readonly overlay: WindOverlay;
  readonly session: WindSession;
  /** Frames whose wind field is ready at the selected height, or null when wind is off. */
  readyFrames(): Set<string> | null;
  /** Bytes the raster overlay keeps free for the wind horizon. */
  protectedBytes(): number;
  /** Mounts the controls and installs wind once the build carries map wind data. */
  syncSupport(): void;
  syncReservation(): void;
  syncHostVisibility(): void;
  /** Applies a wind control change; `commit` also saves it and writes the URL, and `'defer'` leaves intent, channels and URL to the caller. */
  set(state: WindState, commit?: boolean | 'defer'): void;
  /** Syncs an `AGL <-> MSL` reference change (and optional translated numeric height) across wind controls and session. */
  setReference(reference: WindReference, previousReference: WindReference, nextHeight?: WindHeight): void;
  /** Applies wind state restored from history. */
  restore(state: Pick<WindState, 'style' | 'visible' | 'height'> & { previousReference?: WindReference }): void;
  /** Resident terrain elevation (m MSL) at `(lat, lon)` when already loaded by the installed wind source, else null. */
  groundAt(lat: number, lon: number): number | null;
  setUnits(units: 'metric' | 'imperial'): void;
  /** The installed wind field when it matches the displayed raster frame. */
  pointWind(): PointWind | null;
  /** The installed wind at any height it holds, while the layer is on and shows the displayed raster frame. */
  launchWind(): LaunchWind | null;
  destroyControls(): void;
}

export function createWindWiring(options: WindWiringOptions): WindWiring {
  const { root, store: { writer, view }, cache, preferences } = options;
  const intent = () => view.intent.value;
  const build = () => view.forecast.value.build;
  let controls: WindControls | null = null;
  let horizonPrepared = false;

  const relieve = (bytes: number): boolean => {
    const before = options.budget.used;
    const sky = Boolean(options.sky?.()?.relievePressure(bytes));
    const freed = before - options.budget.used;
    if (sky && freed >= bytes) return true;
    return Boolean(options.raster()?.relievePressure(Math.max(1, bytes - freed))) || sky;
  };
  const overlay = new WindOverlay(options.map, { budget: options.budget, relieve: bytes => { relieve(bytes); } });
  const readyAtHeight = (): Set<string> => new Set([...session.ready].filter(([, heights]) => heights.has(intent().windHeight)).map(([frame]) => frame));
  const wanted = () => Boolean(build()?.manifest.mapData) && intent().windVisible;
  const targetFrames = (current: PinnedBuild): readonly string[] => session.horizonFrames ?? renderedFrames(current.manifest).map(frame => frame.id);
  const allReady = (): boolean => {
    const current = build();
    if (!current?.manifest.mapData || !intent().windVisible) return true;
    const ready = readyAtHeight();
    return targetFrames(current).every(frame => ready.has(frame));
  };
  const protectedBytes = (): number => {
    const current = build();
    if (!current?.manifest.mapData || !intent().windVisible || view.forecast.value.expired) return 0;
    const frames = targetFrames(current), ready = readyAtHeight();
    return windHorizonProtectedBytes({
      totalFrames: frames.length,
      readyFrames: frames.filter(frame => ready.has(frame)).length,
      numericAllocatedBytes: cache.allocatedBytes,
      horizonNumericRemainingBytes: session.staged ? session.horizonNumericRemaining : null
    });
  };
  const syncHostVisibility = (): void => {
    const host = root.querySelector<HTMLElement>('#wind-controls');
    // With wind off or peeking the slider stays in its popover, dimmed, so the chip never opens onto nothing.
    if (host) host.hidden = !build()?.manifest.mapData;
  };
  const syncReservation = (): void => {
    const raster = options.raster();
    if (!raster) return;
    const active = wanted();
    raster.setWindActive(active, active || Boolean(session.resident) || cache.allocatedBytes > 0);
    const prepared = allReady(), changed = prepared !== horizonPrepared;
    horizonPrepared = prepared;
    options.preparationChanged();
    if (changed) queueMicrotask(() => { if (!options.destroyed()) options.raster()?.refresh(); });
  };

  const session = createWindSession({
    apiBaseUrl: options.apiBaseUrl, map: options.map, lowMemory: options.lowMemory, scheduler: options.scheduler, cache, budget: options.budget,
    selectedPending: options.selectedPending,
    relieveDisplay: () => relieve(Math.max(1, protectedBytes())) || overlay.relievePressure(),
    overlay: { setWindActive: (active, resident) => options.raster()?.setWindActive(active, resident) },
    field: {
      install: (field, prepared, mode, frame) => overlay.install(field, prepared, mode, frame),
      setField: (field, mode, frame) => overlay.setField(field, mode, frame),
      setPrepared: (prepared, frame) => overlay.setPrepared(prepared, frame),
      clear: () => overlay.clear()
    },
    publish: {
      status: status => { writer.wind({ status }); controls?.setStatus(status); },
      quality: overview => { writer.wind({ overview }); controls?.setQuality?.(overview); },
      displayed: displayed => writer.wind({ displayed }),
      reservation: syncReservation,
      pointWind: () => {
        const cur = intent();
        if (cur.reference === 'msl' && typeof cur.windHeight !== 'number' && typeof options.map.getCenter === 'function') {
          const center = options.map.getCenter(), ground = shownInstalled()?.source.groundAt?.(center.lat, center.lng) ?? null;
          if (ground !== null && Number.isFinite(ground) && (cur.fixedMslWindHeight === undefined || cur.fixedMslWindHeight <= ground)) {
            const nextFixed = translateWindHeight(cur.fixedWindHeight, 'agl', 'msl', ground) as number;
            writer.intent({ fixedMslWindHeight: nextFixed });
            controls?.setState?.({ fixedMslHeight: nextFixed });
          }
        }
        options.pointWindChanged();
      }
    },
    state: () => {
      const forecast = view.forecast.value, cur = intent(), ref = cur.reference;
      const fixedHeight = ref === 'msl' ? (cur.fixedMslWindHeight ?? WIND_MSL_STOPS[0]!) : cur.fixedWindHeight;
      return {
        build: forecast.build, selectedFrame: forecast.selectedFrame, height: cur.windHeight, reference: ref, visible: cur.windVisible, fixedHeight,
        mapReady: forecast.mapReady, expired: forecast.expired, mapFailed: forecast.mapFailed, aborted: options.aborted()
      };
    },
    shownHour: options.shownHour,
    replacementFailed: () => view.overlay.value.replacementFailed
  });

  const set = (state: WindState, commit: boolean | 'defer' = true): void => {
    const cur = intent(), previousHeight = cur.windHeight, ref = cur.reference;
    const fixedWindHeight = ref === 'agl' && typeof state.height === 'number' ? state.height : cur.fixedWindHeight;
    const fixedMslWindHeight = ref === 'msl' && typeof state.height === 'number' ? state.height : cur.fixedMslWindHeight;
    if (commit !== 'defer') {
      writer.intent({
        windStyle: state.style, windVisible: state.visible, windPaused: state.paused, windHeight: state.height, fixedWindHeight,
        ...(fixedMslWindHeight !== undefined ? { fixedMslWindHeight } : {}),
        ...(commit && state.visible ? { peeking: false } : {})
      });
    }
    if (commit) { controls?.setState?.({ ...state, reference: ref, fixedHeight: fixedWindHeight, ...(fixedMslWindHeight !== undefined ? { fixedMslHeight: fixedMslWindHeight } : {}) }); preferences.setWind(state, fixedWindHeight, fixedMslWindHeight, ref); }
    if (commit !== 'defer') options.syncChannels();
    syncHostVisibility();
    syncReservation();
    session.heightChanged(previousHeight, ref);
    session.update();
    options.pointWindChanged();
    if (commit === true) options.writeUrl();
  };

  const mount = (factory: typeof import('../features/lazy')['createWindControls']): void => {
    const host = root.querySelector<HTMLElement>('#wind-controls');
    if (!host || options.destroyed()) return;
    controls?.destroy();
    const cur = intent();
    controls = factory(host, {
      initial: {
        style: cur.windStyle, visible: cur.windVisible, paused: cur.windPaused, height: cur.windHeight,
        reference: cur.reference, fixedHeight: cur.fixedWindHeight, fixedMslHeight: cur.fixedMslWindHeight
      },
      onChange: state => set(state, false),
      onCommit: options.writeUrl
    });
    controls.setUnits(cur.units);
    controls.setStatus(view.wind.value.status);
    controls.setQuality?.(view.wind.value.overview);
    syncHostVisibility();
    syncReservation();
  };
  const mounted = (): boolean => {
    const host = root.querySelector<HTMLElement>('#wind-controls');
    return Boolean(controls && host && (!('childElementCount' in host) || host.childElementCount > 0));
  };
  const startControls = async (): Promise<void> => {
    if (mounted() || options.destroyed()) return;
    const { createWindControls } = await import('../features/lazy');
    if (!mounted() && !options.destroyed()) mount(createWindControls);
  };
  if (import.meta.hot) {
    import.meta.hot.accept('../features/lazy', mod => {
      if (mod && 'createWindControls' in mod && build()?.manifest.mapData) mount((mod as unknown as typeof import('../features/lazy')).createWindControls);
    });
  }

  /** The installed wind when it shows the hour the map shows. */
  const shownInstalled = () => {
    const installed = session.installed, displayed = options.shownHour();
    return installed && installed.build === build() && displayed?.build === installed.build && displayed.frame === installed.frame ? installed : null;
  };

  return {
    overlay, session, protectedBytes, syncReservation, syncHostVisibility, set,
    readyFrames: () => wanted() ? readyAtHeight() : null,
    syncSupport() {
      const supported = Boolean(build()?.manifest.mapData);
      syncHostVisibility();
      writer.wind({ supported });
      if (supported) void startControls();
      else session.clear();
      syncReservation();
    },
    setReference(reference, previousReference, nextHeight) {
      const cur = intent(), previousHeight = cur.windHeight, resolvedHeight = nextHeight ?? cur.windHeight;
      const nextFixedMsl = reference === 'msl' && typeof resolvedHeight === 'number' ? resolvedHeight : cur.fixedMslWindHeight;
      const fixed = reference === 'msl'
        ? nextFixedMsl
        : (typeof resolvedHeight === 'number' ? resolvedHeight : cur.fixedWindHeight);
      controls?.setReference?.(reference, resolvedHeight, fixed);
      preferences.setWind(
        { style: cur.windStyle, visible: cur.windVisible, paused: cur.windPaused, height: resolvedHeight },
        reference === 'agl' && typeof resolvedHeight === 'number' ? resolvedHeight : cur.fixedWindHeight,
        nextFixedMsl,
        reference
      );
      syncReservation();
      session.heightChanged(previousHeight, previousReference);
      session.update();
      options.pointWindChanged();
    },
    restore(state) {
      const cur = intent(), previousHeight = cur.windHeight, previousReference = state.previousReference ?? cur.reference;
      const fixedWindHeight = cur.reference === 'agl' && typeof state.height === 'number' ? state.height : cur.fixedWindHeight;
      const fixedMslWindHeight = cur.reference === 'msl' && typeof state.height === 'number' ? state.height : cur.fixedMslWindHeight;
      writer.intent({
        windVisible: state.visible, windStyle: state.style, windHeight: state.height, fixedWindHeight,
        ...(fixedMslWindHeight !== undefined ? { fixedMslWindHeight } : {})
      });
      controls?.setState?.({ ...state, reference: cur.reference, fixedHeight: fixedWindHeight, fixedMslHeight: fixedMslWindHeight });
      options.syncChannels();
      syncHostVisibility();
      syncReservation();
      session.heightChanged(previousHeight, previousReference);
      session.update();
      options.pointWindChanged();
    },
    groundAt(lat, lon) {
      return shownInstalled()?.source.groundAt?.(lat, lon) ?? null;
    },
    setUnits(units) { controls?.setUnits(units); },
    pointWind() {
      const installed = shownInstalled();
      if (!installed) return null;
      const { source } = installed;
      return {
        build: installed.build, frame: installed.frame, height: installed.height, overview: installed.isOverview,
        sample: (lat, lon) => source.sample(lat, lon, installed.height, installed.reference),
        ...(intent().windVisible ? {
          aloft(lat: number, lon: number) {
            // Lee-rotor detection is strictly pinned to 750 m AGL regardless of `intent.reference`.
            if (!source.hasHeight(ALOFT_M, 'agl')) return null;
            const wind = source.sample(lat, lon, ALOFT_M, 'agl'), flow = windFromComponents(wind.u, wind.v);
            return wind.status === 'valid' && flow.speedMps !== null ? { mps: flow.speedMps, fromDeg: flow.directionDeg ?? 0 } : null;
          }
        } : {})
      };
    },
    launchWind() {
      const installed = shownInstalled();
      if (!intent().windVisible || !installed) return null;
      const { source } = installed;
      return {
        key: source, buildId: installed.build.manifest.buildId, frame: installed.frame, validMs: Date.parse(installed.build.manifest.frames.find(frame => frame.id === installed.frame)?.validTime ?? ''),
        sample(lat, lon, height) {
          // Launch surface & 750 m lee-rotor fit are strictly pinned to AGL regardless of `intent.reference`.
          if (!source.hasHeight(height, 'agl')) return null;
          const wind = source.sample(lat, lon, height, 'agl'), flow = windFromComponents(wind.u, wind.v);
          return wind.status === 'valid' && flow.speedMps !== null ? { mps: flow.speedMps, fromDeg: flow.directionDeg ?? 0 } : null;
        }
      };
    },
    destroyControls() { controls?.destroy(); controls = null; }
  };
}
