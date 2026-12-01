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

/** Detailed mosaics the overlay keeps: the hour on screen and the next few its horizon loads. */
const RETAINED = 4;
/** Neighbouring hours the overlay loads around the one on screen, at most; fewer when the primary layer loads fewer. */
const NEAR = 3;

/**
 * Convergence drawn over whatever primary layer shows, on its own deck slot, at the hour the
 * primary layer shows and never another: until that hour arrives it shows nothing. Its ramp is
 * mostly clear, so depth and lines read together. Hidden, it drops its data and loads nothing.
 * It is the only way convergence draws: it is never the primary Field, and turning the Field off
 * leaves it on its own.
 */
export class ConvergenceOverlay implements MapChannel {
  private readonly map: LiftMapOverlay;
  private readonly lines: Pick<ConvergenceLineLayer, 'show' | 'destroy'>;
  private visible = false;
  private target: RasterSelection | null = null;
  private intent: { frames: readonly string[]; near: number } = { frames: [], near: 0 };

  constructor(map: Map, source: FieldMapSource, options: { budget?: PreparationBudget; view: ChannelView; host?: LiftLayerHost; lines?: Pick<ConvergenceLineLayer, 'show' | 'destroy'> }) {
    this.lines = options.lines ?? new ConvergenceLineLayer(map);
    this.map = new LiftMapOverlay(map, [fieldKind(source)], () => this.drawLines(), {
      onDrawn: () => this.drawLines(), budget: options.budget, host: options.host, theme: options.view.theme, opacity: options.view.opacity,
      owner: 'convergence', visibility: 'convergenceVisible', sliderOpacity: true, exactFrame: true, retained: RETAINED, previews: false
    });
    this.update(options.view);
  }

  /** Follows the primary layer's selection; nothing on screen there clears this too. */
  follow(selection: RasterSelection | null): void {
    if (selection === this.target || matches(selection, this.target)) return;
    this.target = selection;
    this.sync();
  }

  /** Loads the hours nearest the one on screen, in the primary layer's frame intent order. */
  preferFrames(frames: readonly string[], near = frames.length): void {
    this.intent = { frames, near: Math.min(near, NEAR + 1) };
    this.map.preferPreviewFrames(frames, this.intent.near);
  }

  update(view: ChannelView): void {
    this.map.update(view);
    const visible = view.convergenceVisible && !view.peeking;
    if (visible === this.visible) return;
    this.visible = visible;
    this.sync();
  }

  readAt(lat: number, lon: number): NumericReadout | null { return this.visible ? this.map.readAt(lat, lon) : null; }

  clear(): void { this.map.clear(); this.lines.show(null); }
  destroy(): void { this.map.destroy(); this.lines.destroy(); }

  /** Vector lines through the convergence mosaic on screen. */
  private drawLines(): void {
    const scene = this.visible ? this.map.scene() : null;
    this.lines.show(scene?.layer === LAYER ? { ...scene, mosaic: scene.mosaic as FieldMosaic } : null);
  }

  private sync(): void {
    const target = this.target;
    if (!this.visible || !target || !hasConvergence(target.build) || this.map.unavailable(target.build, LAYER)) this.clear();
    else {
      // Clearing drops the frame intent; a shown overlay takes the last one back.
      this.map.select(target.build, LAYER, target.frame);
      this.map.preferPreviewFrames(this.intent.frames, this.intent.near);
      this.drawLines();
    }
  }
}
