import type { Map as MapLibreMap } from 'maplibre-gl';
import { windFromComponents, type PinnedBuild, type PreparationBudget } from '@av/client';
import type { WindDataCache } from '@av/client/wind';
import { renderedFrames } from '@av/contracts/publication';
import type { LiftSurface } from '../channels/lift-surface';
import { WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import { translateWindHeight, type WindHeight, type WindReference, type WindStyle } from '../features/wind/wind-model';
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
 * height, and the memory the raster overlay must leave for wind.
 */
export interface WindWiring {
  readonly overlay: WindOverlay;
  readonly session: WindSession;
  /** Frames whose wind field is ready at the selected height, or null when wind is off. */
  readyFrames(): Set<string> | null;
  /** Bytes the raster overlay keeps free for the wind horizon. */
  protectedBytes(): number;
  /** Installs wind once the build carries map wind data. */
  syncSupport(): void;
  syncReservation(): void;
  /**
   * Applies a wind control change; it is saved, and `'defer'` leaves intent, channels and URL to the caller. `'live'` is a drag in
   * progress: the wind follows, and the saved state and the URL wait for the commit that ends it.
   */
  set(state: WindState, commit?: true | 'defer' | 'live'): void;
  /** Syncs an `AGL <-> MSL` reference change (and optional translated numeric height) across the wind session. */
  setReference(reference: WindReference, previousReference: WindReference, nextHeight?: WindHeight): void;
  /** Applies wind state restored from history. */
  restore(state: Pick<WindState, 'style' | 'visible' | 'height'> & { previousReference?: WindReference }): void;
  /** Resident terrain elevation (m MSL) at `(lat, lon)` when already loaded by the installed wind source, else null. */
  groundAt(lat: number, lon: number): number | null;
  /** The installed wind field when it matches the displayed raster frame. */
  pointWind(): PointWind | null;
  /** The installed wind at any height it holds, while the layer is on and shows the displayed raster frame. */
  launchWind(): LaunchWind | null;
}

export function createWindWiring(options: WindWiringOptions): WindWiring {
  const { store: { writer, view }, cache, preferences } = options;
  const intent = () => view.intent.value;
  const build = () => view.forecast.value.build;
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
    field: overlay,
    publish: {
      status: status => writer.wind({ status }),
      quality: overview => writer.wind({ overview }),
      displayed: displayed => writer.wind({ displayed }),
      reservation: syncReservation,
      groundM: groundM => writer.wind({ groundM }),
      autoStep: next => {
        const { reference, windHeight } = intent();
        if (reference !== 'msl' || windHeight === next) return;
        writer.intent({ windHeight: next, fixedMslWindHeight: next });
        session.heightChanged(windHeight, 'msl');
        options.pointWindChanged();
      },
      pointWind: () => {
        const cur = intent();
        if (cur.reference === 'msl' && typeof cur.windHeight !== 'number' && typeof options.map.getCenter === 'function') {
          const center = options.map.getCenter(), ground = shownInstalled()?.source.groundAt?.(center.lat, center.lng) ?? null;
          if (ground !== null && Number.isFinite(ground) && (cur.fixedMslWindHeight === undefined || cur.fixedMslWindHeight <= ground)) {
            const nextFixed = translateWindHeight(cur.fixedWindHeight, 'agl', 'msl', ground) as number;
            writer.intent({ fixedMslWindHeight: nextFixed });
          }
        }
        options.pointWindChanged();
      }
    },
    state: () => {
      const forecast = view.forecast.value, cur = intent(), ref = cur.reference;
      const fixedHeight = ref === 'msl' ? (cur.fixedMslWindHeight ?? WIND_MSL_HEIGHTS[0]) : cur.fixedWindHeight;
      return {
        build: forecast.build, selectedFrame: forecast.selectedFrame, height: cur.windHeight, reference: ref, visible: cur.windVisible, fixedHeight,
        mapReady: forecast.mapReady, expired: forecast.expired, mapFailed: forecast.mapFailed, aborted: options.aborted()
      };
    },
    shownHour: options.shownHour,
    replacementFailed: () => view.overlay.value.replacementFailed
  });

  const set = (state: WindState, commit: true | 'defer' | 'live' = true): void => {
    const cur = intent(), previousHeight = cur.windHeight, ref = cur.reference;
    const fixedWindHeight = ref === 'agl' && typeof state.height === 'number' ? state.height : cur.fixedWindHeight;
    const fixedMslWindHeight = ref === 'msl' && typeof state.height === 'number' ? state.height : cur.fixedMslWindHeight;
    if (commit !== 'defer') {
      writer.intent({
        windStyle: state.style, windVisible: state.visible, windPaused: state.paused, windHeight: state.height, fixedWindHeight,
        ...(fixedMslWindHeight !== undefined ? { fixedMslWindHeight } : {}),
        ...(state.visible ? { peeking: false } : {})
      });
    }
    if (commit !== 'live') preferences.setWind(state, fixedWindHeight, fixedMslWindHeight, ref);
    if (commit !== 'defer') options.syncChannels();
    syncReservation();
    session.heightChanged(previousHeight, ref);
    session.update();
    options.pointWindChanged();
    if (commit === true) options.writeUrl();
  };

  /** The installed wind when it shows the hour the map shows. */
  const shownInstalled = () => {
    const installed = session.installed, displayed = options.shownHour();
    return installed && installed.build === build() && displayed?.build === installed.build && displayed.frame === installed.frame ? installed : null;
  };

  return {
    overlay, session, protectedBytes, syncReservation, set,
    readyFrames: () => wanted() ? readyAtHeight() : null,
    syncSupport() {
      const supported = Boolean(build()?.manifest.mapData);
      writer.wind({ supported });
      if (!supported) session.clear();
      syncReservation();
    },
    setReference(reference, previousReference, nextHeight) {
      const cur = intent(), previousHeight = cur.windHeight, resolvedHeight = nextHeight ?? cur.windHeight;
      const nextFixedMsl = reference === 'msl' && typeof resolvedHeight === 'number' ? resolvedHeight : cur.fixedMslWindHeight;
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
      options.syncChannels();
      syncReservation();
      session.heightChanged(previousHeight, previousReference);
      session.update();
      options.pointWindChanged();
    },
    groundAt(lat, lon) {
      return shownInstalled()?.source.groundAt?.(lat, lon) ?? null;
    },
    pointWind() {
      const installed = shownInstalled();
      if (!installed) return null;
      const { source } = installed;
      return {
        build: installed.build, frame: installed.frame, height: installed.height, reference: installed.reference, overview: installed.isOverview,
        sample: (lat, lon) => source.sample(lat, lon, installed.height, installed.reference),
        ...(intent().windVisible && !installed.isOverview && source.hasHeight(ALOFT_M, 'agl') ? {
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
        key: source, overview: installed.isOverview, buildId: installed.build.manifest.buildId, frame: installed.frame, validMs: Date.parse(installed.build.manifest.frames.find(frame => frame.id === installed.frame)?.validTime ?? ''),
        sample(lat, lon, height) {
          // Launch surface & 750 m lee-rotor fit are strictly pinned to AGL regardless of `intent.reference`.
          if (!source.hasHeight(height, 'agl')) return null;
          const wind = source.sample(lat, lon, height, 'agl'), flow = windFromComponents(wind.u, wind.v);
          return wind.status === 'valid' && flow.speedMps !== null ? { mps: flow.speedMps, fromDeg: flow.directionDeg ?? 0 } : null;
        }
      };
    }
  };
}
