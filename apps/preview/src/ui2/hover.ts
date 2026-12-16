import type { UnitSystem } from '@av/client';
import type { reticleParts } from '../features/lift-map/map-reticle';

/**
 * The value under a hovering mouse: the Field, then the wind the map draws at the column's height, as the touch
 * reticle says it: an arrow flying with the wind in its barb colour (calm has none), the speed, where it blows from,
 * and the height with its unit (`250 m`, `1k ft MSL`, `TOL`; the surface has none).
 */
export function hoverHtml({ field, wind, tag, fromDeg, arrow, calm }: ReturnType<typeof reticleParts>, units: UnitSystem): string {
  if (!wind) return field;
  const fly = fromDeg === null || calm ? '' : `<svg class="u2-hover-arrow" viewBox="0 0 16 16" width="16" height="16" style="rotate:${Math.round(fromDeg + 180)}deg;--swatch-bg:${arrow ?? ''}" aria-hidden="true"><path d="M8 14V2.5m-4 4 4-4 4 4"/></svg>`;
  const height = tag.replace(/^[\d.]+k?/, number => `${number} ${units === 'imperial' ? 'ft' : 'm'}`);
  return `${field}<span class="u2-hover-wind">${fly}${wind}${height ? `<span class="reticle-tag">${height}</span>` : ''}</span>`;
}
