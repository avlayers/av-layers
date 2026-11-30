import type { FieldMapSource, FieldMosaic, PinnedBuild, PreparationBudget } from '@av/client';
import type { Map } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import type { RasterSelection } from '../raster/raster-slots';
import { drawable } from '../forecast/forecast-model';
import { ConvergenceLineLayer } from './convergence-lines';
import { LiftMapOverlay, type LiftLayerHost, type NumericReadout } from './lift-map-overlay';
import { fieldKind } from './numeric-kinds';

const LAYER = 'bl-convergence';

/** Whether `build` publishes the convergence field. */
const hasConvergence = (build: PinnedBuild | null | undefined): boolean => !!build && drawable(build, LAYER);

/**
 * Convergence drawn over whatever primary layer shows, on its own deck slot, at the hour the
 * primary layer shows. Its ramp is mostly clear, so depth and lines read together. It loads
 * nothing while hidden, and stands aside while convergence is itself the primary layer.
 */
export class ConvergenceOverlay implements MapChannel {
  private readonly map: LiftMapOverlay;
  private readonly lines: Pick<ConvergenceLineLayer, 'show' | 'destroy'>;
  private visible = false;
  private target: RasterSelection | null = null;

  constructor(map: Map, source: FieldMapSource, options: { budget?: PreparationBudget; view: ChannelView; host?: LiftLayerHost; lines?: Pick<ConvergenceLineLayer, 'show' | 'destroy'> }) {
    this.lines = options.lines ?? new ConvergenceLineLayer(map);
    this.map = new LiftMapOverlay(map, [fieldKind(source)], () => this.drawLines(), {
      budget: options.budget, host: options.host, theme: options.view.theme, opacity: options.view.opacity, owner: 'convergence', visibility: 'convergenceVisible'
    });
    this.update(options.view);
  }

  /** Follows the primary layer's selection. */
  follow(selection: RasterSelection | null): void {
    this.target = selection;
    this.sync();
  }

  update(view: ChannelView): void {
    this.map.update(view);
    this.visible = view.convergenceVisible && !view.peeking;
    this.sync();
    this.drawLines();
  }

  readAt(lat: number, lon: number): NumericReadout | null { return this.visible ? this.map.readAt(lat, lon) : null; }

  clear(): void { this.map.clear(); this.lines.show(null); }
  destroy(): void { this.map.destroy(); this.lines.destroy(); }

  /** Vector lines through the mosaic on screen. */
  private drawLines(): void {
    const scene = this.visible ? this.map.scene() : null;
    this.lines.show(scene ? { ...scene, mosaic: scene.mosaic as FieldMosaic } : null);
  }

  private sync(): void {
    const target = this.target;
    if (!this.visible || !target) return;
    if (target.layer === LAYER || !hasConvergence(target.build) || this.map.unavailable(target.build, LAYER)) { this.map.clear(); return; }
    this.map.select(target.build, LAYER, target.frame);
  }
}
