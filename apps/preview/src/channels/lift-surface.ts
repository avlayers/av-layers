import type { PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { MapTheme } from '../themes/registry';
import type { MapChannel } from './channel';

/**
 * What the app drives on the forecast layer channel: the lift map, the palette raster, or the
 * router that picks between them per build and layer.
 */
export interface LiftSurface extends MapChannel {
  select(build: PinnedBuild, layer: LayerId, frame: string): void;
  isPrepared(build: PinnedBuild, layer: LayerId, frame: string): boolean;
  /** Returns a way to drop an unselected Field's speculative read. */
  prepare(layer: LayerId, frame: string): void | (() => void);
  /** Frames to prepare, most urgent first; the first `near` at full detail (see `frameIntent`). */
  preferPreviewFrames(frames: readonly string[], near?: number): void;
  refresh(): void;
  setOpacity(value: number): void;
  setTheme(theme: MapTheme): void;
  setWindActive(active: boolean, numericResident?: boolean): void;
  relievePressure(requiredBytes?: number): boolean;
}
