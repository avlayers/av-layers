/** From zoom levels in links and stored views to the scale of the map, px per unit. */
import { scaleOf } from '@av/map';
import { clamp } from '@av/sky/math';

const LEAST = 3;
const MOST = 17;
export const scaleOfZoom = (zoom: number): number => scaleOf(clamp(zoom, LEAST, MOST));
