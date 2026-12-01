import type { FieldMapSource, FieldMosaic, PinnedBuild, PreparationBudget } from '@av/client';
import type { Map } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { matches, type RasterSelection } from '../raster/raster-slots';
import { drawable } from '../forecast/forecast-model';
import { ConvergenceLineLayer } from './convergence-lines';
import { LiftMapOverlay, type LiftLayerHost, type NumericReadout } from './lift-map-overlay';
import { fieldKind } from './numeric-kinds';

const LAYER = 'bl-convergence';

/** Whether `build` publishes the convergence field. */
const hasConvergence = (build: PinnedBuild | null | undefined): boolean => !!build && drawable(build, LAYER);

/** The primary map's scene on screen (`LiftRouter.scene`), for lines while convergence is itself the primary layer. */
type PrimaryScene = () => ReturnType<LiftMapOverlay['scene']>;

/** Detailed mosaics the overlay keeps: the hour on screen and the next few its horizon loads. */
const RETAINED = 4;
/** Hours ahead the overlay loads while the primary layer shows one. */
const AHEAD = 3;

/**
 * Convergence drawn over whatever primary layer shows, on its own deck slot, at the hour the
 * primary layer shows and never another: until that hour arrives it shows nothing. Its ramp is
 * mostly clear, so depth and lines read together. Hidden, it drops its data and loads nothing.
 * While convergence is itself the primary layer it loads nothing and traces lines through the
 * primary map's scene.
 */
export class ConvergenceOverlay implements MapChannel {
  private readonly map: LiftMapOverlay;
  private readonly lines: Pick<ConvergenceLineLayer, 'show' | 'destroy'>;
  private readonly primary: PrimaryScene;
  private visible = false;
  private primaryVisible = false;
  private target: RasterSelection | null = null;

  constructor(map: Map, source: FieldMapSource, options: { budget?: PreparationBudget; view: ChannelView; primary?: PrimaryScene; host?: LiftLayerHost; lines?: Pick<ConvergenceLineLayer, 'show' | 'destroy'> }) {
    this.lines = options.lines ?? new ConvergenceLineLayer(map);
    this.primary = options.primary ?? (() => null);
    this.map = new LiftMapOverlay(map, [fieldKind(source)], () => this.drawLines(), {
      onDrawn: () => this.drawLines(), budget: options.budget, host: options.host, theme: options.view.theme, opacity: options.view.opacity,
      owner: 'convergence', visibility: 'convergenceVisible', sliderOpacity: true, exactFrame: true, retained: RETAINED
    });
    this.update(options.view);
  }

  /** Follows the primary layer's selection; nothing on screen there clears this too. */
  follow(selection: RasterSelection | null): void {
    // The primary scene can change within one selection (a new view), so its lines redraw on every state.
    if (selection === this.target || matches(selection, this.target)) { if (this.primaryIsConvergence()) this.drawLines(); return; }
    this.target = selection;
    this.sync();
  }

  /** Loads the next hours of the primary layer's frame intent ahead. */
  preferFrames(frames: readonly string[]): void { this.map.preferPreviewFrames(frames.slice(0, AHEAD)); }

  update(view: ChannelView): void {
    this.map.update(view);
    const visible = view.convergenceVisible && !view.peeking, primaryVisible = view.liftVisible && !view.peeking;
    if (visible === this.visible && primaryVisible === this.primaryVisible) return;
    this.visible = visible; this.primaryVisible = primaryVisible;
    this.sync();
  }

  readAt(lat: number, lon: number): NumericReadout | null { return this.visible ? this.map.readAt(lat, lon) : null; }

  clear(): void { this.map.clear(); this.lines.show(null); }
  destroy(): void { this.map.destroy(); this.lines.destroy(); }

  private primaryIsConvergence(): boolean { return this.target?.layer === LAYER; }

  /** Vector lines through the convergence mosaic on screen: the primary map's while it shows convergence, else this overlay's. */
  private drawLines(): void {
    const scene = this.primaryIsConvergence() ? (this.primaryVisible ? this.primary() : null) : this.visible ? this.map.scene() : null;
    this.lines.show(scene?.layer === LAYER ? { ...scene, mosaic: scene.mosaic as FieldMosaic } : null);
  }

  private sync(): void {
    const target = this.target;
    if (target?.layer === LAYER) { this.map.clear(); this.drawLines(); return; }
    if (!this.visible || !target || !hasConvergence(target.build) || this.map.unavailable(target.build, LAYER)) this.clear();
    else { this.map.select(target.build, LAYER, target.frame); this.drawLines(); }
  }
}
