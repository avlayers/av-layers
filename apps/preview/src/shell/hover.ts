import { baseUnitSystem, type DisplayUnits } from '@av/client';
import type { Map } from 'maplibre-gl';
import { windArrow, type reticleParts } from '../features/lift-map/map-reticle';

/**
 * The value under a hovering mouse: the wind the map draws at the column's height, then the Field. The wind's parts
 * keep fixed slots so the chip holds still as the mouse moves: an arrow flying with the wind in its barb colour (calm
 * keeps the slot empty), the speed, where it blows from, and the height in full (`1,500 m`, `5,000 ft MSL`, `TOL`;
 * the surface has none).
 */
export function hoverHtml({ field, wind, tag, fromDeg, arrow, calm }: ReturnType<typeof reticleParts>, units: DisplayUnits, view?: { map: Map; lat: number; lon: number }): string {
  if (!wind) return field;
  const angle = view && fromDeg !== null ? windArrow(view.map, view.lat, view.lon, fromDeg) : (fromDeg ?? 0) + 180;
  const fly = `<svg class="sh-hover-arrow" viewBox="0 0 16 16" width="16" height="16" style="rotate:${Math.round(angle)}deg;--swatch-bg:${arrow ?? ''}" aria-hidden="true">${fromDeg === null || calm ? '' : '<path d="M8 14V2.5m-4 4 4-4 4 4"/>'}</svg>`;
  const height = tag.replace(/^([\d.]+)(k?)/, (_, number: string, kilo: string) => `${(Number(number) * (kilo ? 1000 : 1)).toLocaleString('en-US')} ${baseUnitSystem(units) === 'imperial' ? 'ft' : 'm'}`);
  return `<span class="sh-hover-wind">${fly}${wind}${height ? `<span class="reticle-tag">${height}</span>` : ''}</span>${field ? `<span class="sh-hover-field">${field}</span>` : ''}`;
}
