/** The land from MapLibre. Loaded after the first render, so the forecast does not wait for it. */
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { HEIGHT_TILES } from '@av/feed';
import type { Ground } from '@av/map';
import { createLand } from '@av/map/maplibre';
import type { LandName } from '@av/tokens';
import { photoTiles } from './photo.ts';

export const land = (look: LandName): Ground =>
  createLand({ workerUrl, look, heights: HEIGHT_TILES, photo: photoTiles });
