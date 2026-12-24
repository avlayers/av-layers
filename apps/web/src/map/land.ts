/** The real land with its map library. Comes after the first draw, so the forecast never waits for it. */
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Ground, GroundLook } from '@av/map';
import { createLand } from '@av/map/maplibre';
import { photoTiles } from './photo.ts';

export const land = (look: GroundLook): Ground => createLand({ workerUrl, look, photo: photoTiles });
