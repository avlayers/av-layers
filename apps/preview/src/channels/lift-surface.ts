import type { PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { PreviewDraw } from '../features/raster/raster-overview';
import type { MapTheme } from '../themes/registry';
import type { MapChannel } from './channel';

/**
 * What the app drives on the forecast layer channel: the lift map, the palette raster, or the
 * router that picks between them per build and layer.
 */
export interface LiftSurface extends MapChannel {
  select(build: PinnedBuild, layer: LayerId, frame: string): void;
  isPrepared(build: PinnedBuild, layer: LayerId, frame: string): boolean;
  prepare(layer: LayerId, frame: string): void;
  /** Frames to prepare, most urgent first; the first `near` at full detail (see `frameIntent`). */
  preferPreviewFrames(frames: readonly string[], near?: number): void;
  drawPreview(build: PinnedBuild, layer: LayerId, frame: string, target: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, width: number, height: number): PreviewDraw;
  /** Names the picture `drawPreview` would draw now; null when it cannot say. */
  previewKey?(build: PinnedBuild, layer: LayerId, frame: string): string | null;
  refresh(): void;
  setOpacity(value: number): void;
  setTheme(theme: MapTheme): void;
  setWindActive(active: boolean, numericResident?: boolean): void;
  relievePressure(requiredBytes?: number): boolean;
}
