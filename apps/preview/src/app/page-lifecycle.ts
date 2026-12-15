import { maplibregl } from '../features/map/map-controller';
import { appendLaunchParams, launchSpotUrl } from '../features/launches/launch-link';
import type { ModelId } from '@av/contracts/publication';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';

function mapFailureLink(ctx: PreviewContext): { readonly href: string; readonly label: string } {
  const { query } = ctx.startup, intent = ctx.intent();
  const display = { theme: intent.theme, wgTheme: intent.windgramTheme, units: intent.units };
  const point = query.site ?? (query.camera && Math.abs(query.camera.center[1]) <= 85
    ? { lat: query.camera.center[1], lon: query.camera.center[0] }
    : null);
  if (point) {
    return {
      href: launchSpotUrl(point, {
        ...display,
        model: intent.model,
        run: intent.requestedRun,
        reference: intent.reference,
        validTime: query.validTime
      }),
      label: 'Open forecast'
    };
  }
  const params = new URLSearchParams();
  appendLaunchParams(params, display);
  const search = params.toString();
  return { href: search ? `/launches?${search}` : '/launches', label: 'Launches' };
}

function cleanup(releases: readonly (() => void)[]): void {
  for (const release of releases) {
    try { release(); } catch (error) { console.error('Preview cleanup failed', error); }
  }
}

/** Back/forward-cache suspension, map failure and permanent disposal, each releasing in reverse build order. */
export function createPageLifecycle(ctx: PreviewContext, ops: PreviewOps) {
  const { writer } = ctx.store, { live, state, services } = ctx;
  let resumeModel: ModelId | null = null;

  function disposePermanently(): void {
    if (state.destroyed) return;
    state.destroyed = true;
    live.point?.cancelEase();
    cleanup([
      () => ctx.forecastSession.dispose(), () => ctx.lifecycle.abort(),
      () => live.timeline?.destroy(), () => live.locationController?.dispose(),
      () => live.point?.marker.dispose(), () => live.point?.feature.dispose(), () => services.pointSeries.dispose(),
      () => live.wind?.destroyControls(), () => live.wind?.session.destroy(), services.clearCaches,
      ...[...live.channels].reverse().map(channel => () => channel.destroy()),
      () => services.forecastScheduler.dispose(), () => live.map?.remove()
    ]);
    live.timeline = live.locationController = live.point = live.wind = null;
    live.sky = live.overlay = null; live.channels = []; live.map = null;
  }

  return {
    disposePermanently,

    pageHide(event: PageTransitionEvent): void {
      if (!event.persisted) { disposePermanently(); return; }
      const pointInterrupted = live.point?.feature.pending;
      cleanup([
        () => { resumeModel = ctx.forecastSession.suspend(); }, () => live.clock?.cancel(),
        () => live.wind?.session.clear(), services.clearCaches, () => live.locationController?.reset(),
        () => {
          live.point?.marker.clear();
          if (!pointInterrupted) return;
          try { live.point?.feature.suspend(); }
          finally { writer.point({ open: true, busy: false, status: 'Point failed: click again', card: null, failed: true }); }
        },
        ...[...live.channels].reverse().map(channel => () => channel.clear(true))
      ]);
    },

    pageShow(event: PageTransitionEvent): void {
      if (!event.persisted) return;
      if (resumeModel !== null) { const model = resumeModel; resumeModel = null; ctx.forecastSession.resume(model); return; }
      if (ctx.build() && ctx.forecastSession.ensureLive()) { ops.updateTimeUi(); ops.updateOverlay(); ops.refreshSeam(); ops.updateFreshness(); }
    },

    showMapFailure(error: unknown): void {
      writer.forecast({ mapFailed: true, pendingModel: null });
      writer.notices({
        error: error instanceof maplibregl.GPUInitializationError
          ? 'Map needs WebGL2'
          : `Map failed: ${error instanceof Error ? error.message : String(error)}`,
        errorLink: mapFailureLink(ctx),
        freshness: '', runAge: ''
      });
      live.point?.marker.clear();
      writer.point({ open: false });
      disposePermanently();
    }
  };
}
