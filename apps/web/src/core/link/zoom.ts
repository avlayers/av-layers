/** Zoom levels, as links and the phone's memory keep them, and the pixels per unit of the map. */
import { scaleOf } from '@av/map';
import { clamp } from '@av/sky/math';

const LEAST = 3;
const MOST = 17;
export const scaleOfZoom = (zoom: number): number => scaleOf(clamp(zoom, LEAST, MOST));
