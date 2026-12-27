/** The land from MapLibre. Loaded after the first render, so the forecast does not wait for it. */
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { HEIGHT_TILES } from '@av/feed';
import type { Ground } from '@av/map';
import { createLand } from '@av/map/maplibre';
import type { LandTheme } from '@av/tokens';

export const land = (look: LandTheme): Ground => createLand({ workerUrl, look, heights: HEIGHT_TILES });
