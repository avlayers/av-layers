import type { Map } from 'maplibre-gl';
import {
  ApiClient,
  type FieldMapSource, type PinnedBuild, type PreparationBudget
} from '@av/client';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { themeOption, type MapTheme } from '../../themes/registry';
import type { ChannelStyles } from '../../themes/theme';
import type { LayerId } from '@av/contracts/layers';
import { liftLayerFor, skyOverField } from '../../layers/registry';
import { coverGrid, loadCloudCover, warmCloudCover, type CloudCover } from './cloud-cover';
import { CloudLayerController, CLOUD_CANVAS_W } from './cloud-layer';
import { IsobarLayerController } from './isobar-layer';
import { RainLayerController, type LiveRainRenderState } from './rain-layer';
import { hasRain } from './rain-field-source';
import { pilotHorizonFrameOrder, rawMapViewBounds, SynopticSampler, type SynopticField, type ViewportBounds } from './synoptic-sampler';
import { SelectionTrace } from '../../platform/trace';
import { constrainedNetwork, offWifi } from '../../platform/connection';
import { canRemapTiles } from './remap-support';

/** Clouds and rain keep one strength; the opacity slider and its per-theme defaults belong to Lift and Climb. */
const SKY_OPACITY = 0.72;

const MOVE_SETTLE_MS = 32;
const WARM_IDLE_MS = 120;
const CLOUD_WARM_WIFI = 6;
const CLOUD_WARM_CELLULAR = 3;

function sameView(a: ViewportBounds, b: ViewportBounds): boolean {
  return a.west === b.west && a.east === b.east && a.north === b.north && a.south === b.south;
}

type SkyChannel = 'clouds' | 'isobars' | 'rain';
const SKY_CHANNELS: readonly SkyChannel[] = ['clouds', 'isobars', 'rain'];
/** Per visible sky channel: drawing the selected build and frame, waiting for it, or without data for it. */
export type SkyStatus = Partial<Record<SkyChannel, 'ready' | 'loading' | 'unavailable'>> & { coarseClouds?: true };

/**
 * Thin coordinator delegating synoptic weather channels to independent, decoupled controllers:
 * - `SynopticSampler` (`cloud-cover-total`, `cloud-cover-low`, `mslp-hpa` multi-frame sampling & warming)
 * - `CloudLayerController` (zoom-adaptive billowy cloud/shadow decks + vector overcast contours)
 * - `RainLayerController` (`#1` Inner Vignette Cuff + Crisp Dry Halo + intensity-coupled `RainAnimator`)
 * - `IsobarLayerController` (2 / 4 hPa sea-level pressure contours & H / L centers)
 */
export class SkyComposite implements MapChannel {
  private readonly supported: boolean;
  private readonly sampler: SynopticSampler;
  private readonly clouds: CloudLayerController;
  private readonly fields: FieldMapSource;
  private cover: CloudCover | null = null;
  /** The view clouds last finished painting for. */
  private cloudView: ViewportBounds | null = null;
  private coverRequest?: { controller: AbortController; build: PinnedBuild; frame: string; raw: ViewportBounds; styles: ChannelStyles };
  private coverWarm?: AbortController;
  private preferredFrames: readonly string[] = [];
  private coarse = false;
  private readonly rain: RainLayerController;
  private readonly isobars: IsobarLayerController;

  private build: PinnedBuild | null = null;
  private frame: string | null = null;
  private theme: MapTheme;
  private styles: ChannelStyles;
  private cloudsVisible: boolean;
  private rainVisible: boolean;
  private isobarsVisible: boolean;
  private rainPaused = false;
  private peeking = false;
  private fadeKey = '1:1';
  private moveTimer: ReturnType<typeof setTimeout> | null = null;
  private warmTimer: ReturnType<typeof setTimeout> | null = null;
  /** A different hour or build is loading. The shown hour waits to warm its neighbours. */
  private ahead = false;
  private synopticSeq = 0;
  private rainSeq = 0;
  private disposed = false;
  /** `buildId:frame` each channel currently draws; a channel whose key differs from the selection stays hidden. */
  private readonly painted: Record<SkyChannel, string | null> = { clouds: null, isobars: null, rain: null };
  /** Whether each channel's painted picture covers the active viewport for the selected build and frame. */
  private readonly covered: Record<SkyChannel, boolean> = { clouds: false, isobars: false, rain: false };
  private readonly traces: Record<SkyChannel, SelectionTrace> = { clouds: new SelectionTrace(), isobars: new SelectionTrace(), rain: new SelectionTrace() };
  private readonly pending: Record<SkyChannel, 'loading' | 'unavailable' | null> = { clouds: null, isobars: null, rain: null };
  /** Channels whose last load failed (not ones the model lacks): `retry` loads only these again. */
  private readonly failed = new Set<SkyChannel>();
  private lastStatus = '';
  private readonly onStatus: (status: SkyStatus) => void;

  private readonly onMoveStart = (): void => {
    this.coverRequest?.controller.abort();
    if (this.moveTimer !== null) { clearTimeout(this.moveTimer); this.moveTimer = null; }
    this.cancelWarmTimer();
    this.pauseCoverWarm();
    this.sampler.pauseWarming();
    this.rain.pauseWarming();
  };

  private readonly onMoveEnd = (): void => {
    if (this.disposed || !this.build || !this.frame || this.peeking) return;
    if (!this.loadable('clouds') && !this.loadable('isobars') && !this.loadable('rain')) return;
    if (this.moveTimer !== null) clearTimeout(this.moveTimer);
    this.moveTimer = setTimeout(() => {
      this.moveTimer = null;
      if (this.disposed || !this.build || !this.frame || this.peeking) return;
      this.syncActiveFrame();
    }, MOVE_SETTLE_MS);
  };

  constructor(
    private readonly map: Map,
    api: ApiClient,
    options: {
      theme: MapTheme;
      cloudsVisible: boolean;
      rainVisible: boolean;
      isobarsVisible: boolean;
      budget?: PreparationBudget;
      fields: FieldMapSource;
      onStatus?: (status: SkyStatus) => void;
    }
  ) {
    this.onStatus = options.onStatus ?? (() => {});
    this.theme = options.theme;
    this.styles = themeOption(this.theme);
    this.cloudsVisible = options.cloudsVisible;
    this.rainVisible = options.rainVisible;
    this.isobarsVisible = options.isobarsVisible;

    this.supported = canRemapTiles();
    this.sampler = new SynopticSampler(api, options.fields);
    this.fields = options.fields;
    this.clouds = new CloudLayerController(map, this.supported, options.budget);
    this.isobars = new IsobarLayerController(map);
    this.rain = new RainLayerController(map, this.supported, {
      styles: this.styles,
      opacity: SKY_OPACITY,
      visible: this.rainVisible,
      budget: options.budget,
      fields: options.fields
    });

    map.on('movestart', this.onMoveStart);
    map.on('moveend', this.onMoveEnd);
  }

  select(build: PinnedBuild, frame: string): void {
    if (this.disposed) return;
    if (build.expiresAtMs <= Date.now()) { this.clear(); return; }
    const buildChanged = this.build !== build;
    if (buildChanged || this.frame !== frame) {
      this.pauseCoverWarm();
      this.sampler.pauseWarming(buildChanged ? undefined : frame);
      this.rain.pauseWarming();
    }
    // A selection still ahead of the displayed hour follows this call with prepare.
    this.ahead = false;
    this.build = build;
    this.frame = frame;
    this.syncActiveFrame();
  }

  /** Frame intent for synoptic horizon warming; see `SynopticSampler.preferFrames`. */
  preferFrames(frames: readonly string[]): void {
    const constrained = constrainedNetwork();
    this.preferredFrames = constrained ? [] : frames;
    if (constrained) this.pauseCoverWarm();
    this.sampler.preferFrames(this.preferredFrames);
  }

  /** The storm level of the rain drawn under a point (`RainLayerController.stormAt`); null while rain is hidden. */
  stormAt(build: PinnedBuild, frame: string, lat: number, lon: number): { level: number; coarse: boolean } | null {
    return this.rainVisible && !this.peeking ? this.rain.stormAt(build, frame, lat, lon) : null;
  }

  /** Pre-fetches synoptic and/or rain data for an upcoming frame or hovered channel button. */
  prepare(build: PinnedBuild, frame: string, channel?: SkyChannel): void {
    if (this.disposed || build.expiresAtMs <= Date.now()) return;
    const raw = rawMapViewBounds(this.map);
    const numeric = this.supported && Boolean(coverGrid(build)) && !(this.build === build && this.coarse);
    const wantCover = numeric && (channel ? channel === 'clouds' : this.cloudsVisible);
    const wantClouds = this.supported && !numeric && (channel ? channel === 'clouds' : this.cloudsVisible);
    const wantIso = channel ? channel === 'isobars' : this.isobarsVisible;
    const wantRain = this.supported && (channel ? channel === 'rain' : this.rainVisible);

    if (!channel) {
      const wasAhead = this.ahead;
      this.ahead = build !== this.build || frame !== this.frame;
      if (this.ahead) {
        this.pauseCoverWarm();
        this.sampler.pauseWarming(build === this.build ? frame : undefined);
      } else if (wasAhead) {
        this.scheduleHorizonWarm();
      }
    }
    if (wantCover && !(build === this.build && frame === this.frame && (this.coverRequest || (this.painted.clouds === this.selection() && this.covered.clouds)))) {
      this.warmCover(build, [frame], raw);
    }
    if ((wantClouds || wantIso) && !this.sampler.findCached(build, frame, raw, { needClouds: wantClouds, needMslp: wantIso })) {
      void this.sampler.load(build, frame, raw, { needClouds: wantClouds, needMslp: wantIso });
    }
    if (wantRain && !this.rain.findCachedField(build, frame, raw)) this.rain.warmHorizon(build, frame, raw, [frame]);
  }

  update(view: ChannelView): void {
    const occluded = Boolean(view.occluded);
    if (occluded) this.setRainPaused(true);
    this.setTheme(view.theme);
    this.setFieldUnder(view.liftVisible && !view.peeking ? view.customLayer ?? liftLayerFor(view.reference) : null);
    this.setVisibility(view);
    if (!occluded) this.setRainPaused(false);
  }

  private setRainPaused(paused: boolean): void {
    if (this.rainPaused === paused || this.disposed) return;
    this.rainPaused = paused;
    this.rain.setPaused(paused);
  }

  /** Clouds and rain draw lighter over a drawn Field, so it reads through them. */
  private setFieldUnder(layer: LayerId | null): void {
    if (!this.supported || this.disposed) return;
    const sky = skyOverField(layer, this.theme), key = `${sky.cloud}:${sky.rainFill}`;
    if (key === this.fadeKey) return;
    this.fadeKey = key;
    this.clouds.setFade(sky.cloud);
    this.rain.setFill(sky.rainFill);
    this.syncShown();
  }

  setTheme(theme: MapTheme): void {
    if (this.theme === theme || this.disposed) return;
    this.theme = theme;
    this.recomputeStyles();
    if (this.coverRequest) this.syncActiveFrame();
  }

  setVisibility(state: { cloudsVisible?: boolean; rainVisible?: boolean; isobarsVisible?: boolean; peeking?: boolean }): void {
    if (this.disposed) return;
    const prevClouds = this.cloudsVisible, prevRain = this.rainVisible, prevIso = this.isobarsVisible, prevPeek = this.peeking;
    const prevLoadClouds = this.loadable('clouds'), prevLoadIso = this.loadable('isobars'), prevLoadRain = this.loadable('rain');
    if (state.cloudsVisible !== undefined) this.cloudsVisible = state.cloudsVisible;
    if (state.rainVisible !== undefined) this.rainVisible = state.rainVisible;
    if (state.isobarsVisible !== undefined) this.isobarsVisible = state.isobarsVisible;
    if (state.peeking !== undefined) this.peeking = state.peeking;

    if (prevClouds === this.cloudsVisible && prevRain === this.rainVisible && prevIso === this.isobarsVisible && prevPeek === this.peeking) {
      return;
    }

    const loadClouds = this.loadable('clouds'), loadIso = this.loadable('isobars'), loadRain = this.loadable('rain');
    const enteredPeek = !prevPeek && this.peeking;
    const hidSynoptic = (prevLoadClouds && !loadClouds) || (prevLoadIso && !loadIso);
    const hidRain = prevLoadRain && !loadRain;
    const hadWarmTimer = this.warmTimer !== null;

    if (!loadClouds) this.releaseCover();
    if (enteredPeek || hidSynoptic || hidRain) this.cancelWarmTimer();
    if (enteredPeek || hidSynoptic) this.sampler.pauseWarming();
    if (prevClouds && !this.cloudsVisible) {
      this.painted.clouds = null;
      this.covered.clouds = false;
      this.clouds.clear();
    }
    if (enteredPeek || hidRain) this.rain.pauseWarming();
    if (enteredPeek) this.ahead = false;
    if (prevRain && !this.rainVisible) {
      this.rainSeq++;
      this.painted.rain = null;
      this.covered.rain = false;
      this.rain.clear(true);
    }

    this.syncShown();

    const revealedLoadable =
      (this.supported && ((!prevClouds && this.cloudsVisible) || (!prevRain && this.rainVisible))) ||
      (!prevIso && this.isobarsVisible) ||
      (prevPeek && !this.peeking && (loadClouds || loadIso || loadRain));
    if (revealedLoadable && this.build && this.frame && !this.peeking) {
      this.syncActiveFrame();
    } else {
      this.emitStatus();
      if (hadWarmTimer && (loadClouds || loadIso || loadRain)) {
        this.scheduleHorizonWarm();
      } else if (hidSynoptic && (loadClouds || loadIso)) {
        this.scheduleHorizonWarm({ synoptic: true, rain: false });
      }
    }
  }

  /** Evicts offscreen cached cloud and rain cuff bitmaps, then the cloud texel tables, to free at least `requiredBytes`. */
  relievePressure(requiredBytes = 1): boolean {
    const freedClouds = this.clouds.relievePressure(requiredBytes);
    const remaining = Math.max(0, requiredBytes - freedClouds);
    const freedRain = remaining > 0 ? this.rain.relievePressure(remaining) : 0;
    return freedClouds + freedRain > 0;
  }

  /** Hides every sky channel; `release` also drops retained rain fields (page suspension). */
  clear(release = false): void {
    if (this.moveTimer !== null) { clearTimeout(this.moveTimer); this.moveTimer = null; }
    this.cancelWarmTimer();
    this.sampler.resetActive();
    this.build = null;
    this.frame = null;
    this.synopticSeq++;
    for (const channel of SKY_CHANNELS) { this.painted[channel] = null; this.covered[channel] = false; this.pending[channel] = null; this.traces[channel].clear(); }
    this.releaseCover();
    this.cloudView = null;
    this.clouds.clear();
    this.isobars.clear();
    this.rain.clear(release);
    this.emitStatus();
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.moveTimer !== null) { clearTimeout(this.moveTimer); this.moveTimer = null; }
    this.cancelWarmTimer();
    this.map.off('movestart', this.onMoveStart);
    this.map.off('moveend', this.onMoveEnd);
    this.clear();
    this.rain.dispose();
    this.sampler.dispose();
  }

  /**
   * Loads again a wanted channel whose load failed (the network is back). One the model lacks is left alone, so its
   * status doesn't flicker on each return to the page.
   */
  retry(): void {
    if (!SKY_CHANNELS.some(channel => this.failed.has(channel) && this.loadable(channel) && this.pending[channel] === 'unavailable')) return;
    for (const channel of this.failed) if (this.pending[channel] === 'unavailable') this.pending[channel] = null;
    this.failed.clear();
    this.syncActiveFrame();
  }

  private selection(): string | null {
    return this.build && this.frame ? `${this.build.manifest.buildId}:${this.frame}` : null;
  }

  private channelSupported(channel: SkyChannel): boolean {
    return channel === 'isobars' || this.supported;
  }

  private wanted(channel: SkyChannel): boolean {
    if (this.peeking) return false;
    return channel === 'clouds' ? this.cloudsVisible : channel === 'isobars' ? this.isobarsVisible : this.rainVisible;
  }

  private loadable(channel: SkyChannel): boolean {
    return this.wanted(channel) && this.channelSupported(channel);
  }

  /**
   * Visible and drawing the selected build and frame.
   */
  private shown(channel: SkyChannel): boolean {
    const selected = this.selection(), painted = this.painted[channel];
    if (!this.loadable(channel) || selected === null || painted === null) return false;
    return painted === selected;
  }

  private syncShown(): void {
    this.clouds.syncVisibilityAndStyle(this.styles, SKY_OPACITY, this.shown('clouds'));
    this.isobars.syncStyleAndVisibility(this.styles.isobar, this.shown('isobars'));
    this.rain.syncStyleAndVisibility(this.styles, SKY_OPACITY, this.shown('rain'));
  }

  /** Marks a channel waiting on the active viewport, hiding another hour while keeping same-hour overlap visible. */
  private awaitChannel(channel: SkyChannel): void {
    this.covered[channel] = false;
    this.traces[channel].clear();
    if (this.painted[channel] !== this.selection()) {
      this.failed.delete(channel);
      this.pending[channel] = 'loading';
      this.painted[channel] = null;
    } else if (this.pending[channel] !== 'unavailable') {
      this.failed.delete(channel);
      this.pending[channel] = 'loading';
    }
  }

  /** Marks a channel still waiting on the selection as unavailable once its load settles. */
  private settleChannel(channel: SkyChannel, selected: string): void {
    if (this.selection() === selected && this.wanted(channel) && (this.painted[channel] !== selected || !this.covered[channel]) && this.pending[channel] === 'loading') {
      this.pending[channel] = 'unavailable';
    }
  }

  /**
   * Marks a channel unavailable after its load for `selected` failed, also where it still draws that hour from before a
   * pan: the old picture stays, but it doesn't cover the view, so the channel isn't reported ready.
   */
  private failChannel(channel: SkyChannel, selected: string): void {
    if (this.selection() === selected && this.wanted(channel)) { this.covered[channel] = false; this.pending[channel] = 'unavailable'; this.failed.add(channel); }
  }

  private emitStatus(): void {
    const status: SkyStatus = {};
    const selected = this.selection();
    for (const channel of SKY_CHANNELS) {
      if (!this.wanted(channel) || !selected) continue;
      if (!this.channelSupported(channel)) { status[channel] = 'unavailable'; continue; }
      const pending = this.pending[channel];
      status[channel] = pending !== 'unavailable' && this.painted[channel] === selected && this.covered[channel] ? 'ready' : pending ?? 'loading';
      if (status[channel] === 'ready' && this.build && this.frame) this.traces[channel].mark('av:uploaded', { build: this.build, layer: channel, frame: this.frame });
    }
    if (status.clouds === 'ready' && this.coarse) status.coarseClouds = true;
    const key = JSON.stringify(status);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    this.onStatus(status);
  }

  private cancelWarmTimer(): void {
    if (this.warmTimer !== null) {
      clearTimeout(this.warmTimer);
      this.warmTimer = null;
    }
  }

  private scheduleHorizonWarm(target: { synoptic?: boolean; rain?: boolean; clouds?: boolean } = {}): void {
    this.cancelWarmTimer();
    // A constrained network loads the hour shown and no other, as the wind and lift do.
    if (this.disposed || this.peeking || !this.build || !this.frame || constrainedNetwork()) return;
    const wantSynoptic = (target.synoptic ?? true) && (this.loadable('clouds') || this.loadable('isobars'));
    const wantClouds = (target.clouds ?? true) && this.loadable('clouds') && Boolean(coverGrid(this.build)) && !this.coarse;
    const wantRain = (target.rain ?? true) && this.loadable('rain');
    if (!wantSynoptic && !wantClouds && !wantRain) return;
    const build = this.build, frame = this.frame;
    this.warmTimer = setTimeout(() => {
      this.warmTimer = null;
      if (this.disposed || this.peeking || this.build !== build || this.frame !== frame) return;
      if (this.map.isMoving() || this.ahead || constrainedNetwork()) return;
      const raw = rawMapViewBounds(this.map);
      if (wantSynoptic) {
        const warmClouds = this.loadable('clouds') && (this.coarse || !coverGrid(build)), warmIso = this.loadable('isobars');
        if (warmClouds || warmIso) {
          this.sampler.warmHorizon(build, frame, raw, {
            needClouds: warmClouds,
            needMslp: warmIso
          });
        }
      }
      if (wantClouds && this.loadable('clouds') && !this.coarse && this.painted.clouds === this.selection() && this.covered.clouds) {
        this.warmCover(build, this.coverWarmFrames(build, frame), raw);
      }
      // Rain restarts its walk, aborting what is in flight, so it waits until the selected hour has drawn and no other hour is warming ahead of it.
      if (wantRain && this.loadable('rain') && this.painted.rain === this.selection() && this.covered.rain) {
        this.rain.warmHorizon(build, frame, raw);
      }
    }, WARM_IDLE_MS);
  }

  /** Paints the channels `field` has data for; a channel the field evaluated without valid cells stays empty. */
  private paintSynopticField(field: SynopticField): void {
    const key = `${field.buildId}:${field.frame}`;
    const published = this.build?.manifest.layers ?? [];
    if (this.loadable('clouds') && this.build && (!coverGrid(this.build) || this.coarse && field.cloudsEvaluated)) {
      this.coarse = true;
      if (field.hasClouds) { this.clouds.paint(field, this.styles, SKY_OPACITY, true); this.painted.clouds = key; this.covered.clouds = true; this.pending.clouds = null; }
      else if (field.cloudsEvaluated || !published.includes('cloud-cover-total')) { this.painted.clouds = null; this.covered.clouds = false; this.pending.clouds = 'unavailable'; }
    }
    if (this.loadable('isobars')) {
      if (field.hasMslp) { this.isobars.paint(field, this.styles.isobar, true); this.painted.isobars = key; this.covered.isobars = true; this.pending.isobars = null; }
      else if (field.mslpEvaluated || !published.includes('mslp-hpa')) { this.painted.isobars = null; this.covered.isobars = false; this.pending.isobars = 'unavailable'; }
    }
    this.syncShown();
  }

  /** Draws `channel` alone from a cached field of its own that covers `raw`; false where there is none with data. */
  private paintCovered(channel: 'clouds' | 'isobars', build: PinnedBuild, frame: string, raw: ReturnType<typeof rawMapViewBounds>): boolean {
    const cover = this.sampler.findCached(build, frame, raw, { needClouds: channel === 'clouds', needMslp: channel === 'isobars' });
    if (channel === 'clouds' && cover?.hasClouds) {
      this.coarse = true;
      this.clouds.paint(cover, this.styles, SKY_OPACITY, true);
    }
    else if (channel === 'isobars' && cover?.hasMslp) this.isobars.paint(cover, this.styles.isobar, true);
    else return false;
    this.painted[channel] = `${build.manifest.buildId}:${frame}`; this.covered[channel] = true; this.pending[channel] = null;
    return true;
  }

  private pauseCoverWarm(): void {
    this.coverWarm?.abort();
    this.coverWarm = undefined;
  }

  private coverWarmFrames(build: PinnedBuild, anchor: string): string[] {
    const limit = offWifi() ? CLOUD_WARM_CELLULAR : CLOUD_WARM_WIFI;
    const source = this.preferredFrames.includes(anchor)
      ? this.preferredFrames
      : build.manifest.frames?.length ? pilotHorizonFrameOrder(build, anchor) : [];
    return source.filter(frame => frame !== anchor).slice(0, limit);
  }

  /** Fetches the next hours' numeric cloud chunks into the shared cache, one hour at a time. */
  private warmCover(build: PinnedBuild, frames: readonly string[], raw: ReturnType<typeof rawMapViewBounds>): void {
    this.pauseCoverWarm();
    if (!frames.length || this.disposed || build.expiresAtMs <= Date.now()) return;
    const controller = this.coverWarm = new AbortController(), { signal } = controller;
    void (async () => {
      try {
        for (const frame of frames) {
          if (signal.aborted || this.disposed || build.expiresAtMs <= Date.now()) return;
          await warmCloudCover(this.fields, build, frame, raw, CLOUD_CANVAS_W, signal);
        }
      } catch { controller.abort(); /* The hour's own load reports its failure. */ }
      finally { if (this.coverWarm === controller) this.coverWarm = undefined; }
    })();
  }

  private releaseCover(): void {
    this.pauseCoverWarm();
    this.coverRequest?.controller.abort();
    this.coverRequest = undefined;
    this.cover?.release();
    this.cover = null;
    this.coarse = false;
  }

  private async refreshCover(build: PinnedBuild, frame: string, raw: ReturnType<typeof rawMapViewBounds>, newView: boolean): Promise<void> {
    const grid = coverGrid(build);
    if (!grid) return;
    const selected = this.selection()!;
    const controller = new AbortController();
    this.coverRequest = { controller, build, frame, raw, styles: this.styles };
    this.awaitChannel('clouds');
    let cover: CloudCover | null = null;
    try {
      cover = await loadCloudCover(this.fields, grid, build, frame, raw, CLOUD_CANVAS_W, controller.signal);
      if (controller.signal.aborted) return;
      const field = cover ?? await this.sampler.load(build, frame, raw, { needClouds: true, needMslp: false });
      if (controller.signal.aborted) return;
      if (field?.hasClouds) {
        await this.clouds.paint(field, this.styles, SKY_OPACITY, true, { signal: controller.signal, expiresAtMs: build.expiresAtMs, newView });
        if (controller.signal.aborted) return;
        this.coarse = !cover;
        this.cover = cover;
        cover = null;
        this.painted.clouds = selected;
        this.cloudView = raw;
        this.covered.clouds = true;
        this.pending.clouds = null;
        if (this.coarse) this.scheduleHorizonWarm({ synoptic: true, rain: false, clouds: false });
        else if (this.warmTimer === null) this.scheduleHorizonWarm({ synoptic: false, rain: false, clouds: true });
      } else if (field) {
        this.painted.clouds = null;
        this.pending.clouds = 'unavailable';
      } else this.failChannel('clouds', selected);
    } catch {
      if (controller.signal.aborted) return;
      this.releaseCover();
      this.failChannel('clouds', selected);
    } finally {
      cover?.release();
      if (this.coverRequest?.controller === controller) this.coverRequest = undefined;
    }
    this.syncShown();
    this.emitStatus();
  }

  private syncActiveFrame(): void {
    const build = this.build, frame = this.frame;
    if (!build || !frame) return;

    const numeric = coverGrid(build);
    const showClouds = this.loadable('clouds') && !numeric;
    const showIso = this.loadable('isobars');
    const raw = rawMapViewBounds(this.map);

    const cover = this.cover, loading = this.coverRequest;
    const ready = cover && this.painted.clouds === this.selection() && this.covered.clouds && sameView(cover, raw);
    // The Clock and the move-end timer can request the same view during one paint.
    const pending = loading && !loading.controller.signal.aborted && loading.build === build && loading.frame === frame
      && loading.styles === this.styles && sameView(loading.raw, raw);
    if (!ready && !pending) {
      // An hour step on a view clouds already showed draws at once. A new view (a pan, Auto's reselect, a first paint)
      // slices, also while a Clock step lands during a pan's settle.
      const newView = !(this.cloudView && sameView(this.cloudView, raw));
      this.releaseCover();
      if (this.loadable('clouds') && numeric) void this.refreshCover(build, frame, raw, newView);
    }
    if (this.wanted('clouds') && !this.loadable('clouds')) {
      this.painted.clouds = null;
      this.covered.clouds = false;
      this.pending.clouds = 'unavailable';
    }

    if (showClouds || showIso) {
      const seq = ++this.synopticSeq;
      const cached = this.sampler.findCached(build, frame, raw, {
        needClouds: showClouds,
        needMslp: showIso
      });
      if (cached) this.paintSynopticField(cached);
      else {
        if (showClouds && !(showIso && this.paintCovered('clouds', build, frame, raw))) this.awaitChannel('clouds');
        if (showIso && !(showClouds && this.paintCovered('isobars', build, frame, raw))) this.awaitChannel('isobars');
        void this.refreshSynoptic(build, frame, raw, seq);
      }
    } else {
      this.synopticSeq++;
    }

    if (this.wanted('rain')) {
      // A refresh still in flight is for an older view: it must not mark this one failed.
      this.rainSeq++;
      if (!this.supported || !hasRain(build)) {
        this.rain.clear();
        this.painted.rain = null;
        this.covered.rain = false;
        this.pending.rain = 'unavailable';
      } else {
        const rainReady = this.rain.tryPaintCached(build, frame, raw, {
          styles: this.styles,
          opacity: SKY_OPACITY,
          visible: true
        });
        if (rainReady) {
          this.painted.rain = this.selection();
          this.covered.rain = true;
          this.pending.rain = null;
        } else {
          this.awaitChannel('rain');
          void this.refreshRain(build, frame, raw);
        }
      }
    }

    this.syncShown();
    this.emitStatus();
    // Warm the next hours now, not after this one lands: a cold hour of sky takes over a second to read.
    this.scheduleHorizonWarm();
  }

  private recomputeStyles(): void {
    this.styles = themeOption(this.theme);
    if (!this.build || !this.frame) { this.syncShown(); this.rain.repaintCurrent(this.styles, SKY_OPACITY, this.shown('rain')); return; }
    const build = this.build, frame = this.frame, raw = rawMapViewBounds(this.map), selected = this.selection();
    // A restyle redraws what is on screen in the new colours and changes no channel's state.
    const painted = { ...this.painted }, covered = { ...this.covered }, pending = { ...this.pending };
    if (this.cover) this.clouds.paint(this.cover, this.styles, SKY_OPACITY, this.shown('clouds'));
    const covering = this.sampler.findCached(build, frame, raw, { needClouds: this.loadable('clouds') && !this.cover, needMslp: this.loadable('isobars') });
    const current = covering ?? this.sampler.current;
    if (current && current.buildId === build.manifest.buildId && current.frame === frame) this.paintSynopticField(current);
    // A channel a failed load left drawing from its own cached field keeps that field, not the last loaded view's.
    if (!covering) for (const channel of ['clouds', 'isobars'] as const) if (!(this.cover && channel === 'clouds') && this.loadable(channel) && painted[channel] === selected) this.paintCovered(channel, build, frame, raw);
    Object.assign(this.painted, painted); Object.assign(this.covered, covered); Object.assign(this.pending, pending);
    this.syncShown();
    this.rain.repaintCurrent(this.styles, SKY_OPACITY, this.shown('rain'));
  }

  private async refreshSynoptic(
    build: PinnedBuild,
    frame: string,
    raw: ReturnType<typeof rawMapViewBounds>,
    seq = ++this.synopticSeq
  ): Promise<void> {
    const needClouds = this.loadable('clouds') && !coverGrid(build), needMslp = this.loadable('isobars');
    if (!needClouds && !needMslp) return;
    const selected = `${build.manifest.buildId}:${frame}`;
    const field = await this.sampler.load(build, frame, raw, {
      needClouds,
      needMslp
    });
    if (seq !== this.synopticSeq || this.disposed || this.build !== build || this.frame !== frame) return;
    // Evicted by a newer prefetch: the selection still needs this hour, so ask again.
    if (field === undefined) { void this.refreshSynoptic(build, frame, rawMapViewBounds(this.map)); return; }
    if (field) this.paintSynopticField(field);
    else {
      // A channel a cached field still covers draws from it (pressure stays when newly shown clouds fail); the rest fail.
      const raw = rawMapViewBounds(this.map);
      for (const channel of ['clouds', 'isobars'] as const) {
        if ((channel === 'clouds' ? needClouds : needMslp) && !this.paintCovered(channel, build, frame, raw)) this.failChannel(channel, selected);
      }
    }
    if (needClouds) this.settleChannel('clouds', selected);
    this.settleChannel('isobars', selected);
    this.syncShown();
    this.emitStatus();
    if (field) this.scheduleHorizonWarm();
  }

  private async refreshRain(build: PinnedBuild, frame: string, raw: ReturnType<typeof rawMapViewBounds>): Promise<void> {
    if (!this.loadable('rain')) return;
    const selected = `${build.manifest.buildId}:${frame}`, seq = ++this.rainSeq;
    const readLive = (): LiveRainRenderState | null => {
      if (this.disposed || seq !== this.rainSeq || !this.loadable('rain') || this.build !== build || this.frame !== frame) return null;
      return {
        styles: this.styles,
        opacity: SKY_OPACITY,
        visible: this.wanted('rain')
      };
    };
    const painted = await this.rain.refresh(build, frame, raw, {
      styles: this.styles,
      opacity: SKY_OPACITY,
      visible: this.wanted('rain')
    }, readLive);
    if (seq !== this.rainSeq || this.disposed || this.build !== build || this.frame !== frame) return;
    if (painted) { this.painted.rain = selected; this.covered.rain = true; this.pending.rain = null; }
    else this.failChannel('rain', selected);
    this.syncShown();
    this.emitStatus();
    if (painted) this.scheduleHorizonWarm();
  }
}
