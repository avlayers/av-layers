import { windFromComponents, type UnitSystem } from '@av/client';
import { compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import type { Map } from 'maplibre-gl';
import { isLiftLayer } from '../../layers/registry';
import { compactWindHeight, type WindHeight } from '../wind/wind-model';
import { formatReadout } from './map-readout';
import type { NumericReadout } from './lift-map-overlay';

/** How long the reticle stays after the map stops. */
const LINGER_MS = 2000;
/** Below the ring's centre to the chip's top. */
const CHIP_GAP_PX = 30;

interface ReticleOptions {
  read(lat: number, lon: number): NumericReadout | null;
  /** The wind drawn on the map at the rail height, or null while it is hidden or not ready for the shown hour. */
  wind(lat: number, lon: number): { u: number | null; v: number | null } | null;
  height(): WindHeight;
  units(): UnitSystem;
  /** False while peeking, a model is pending or the run has expired. */
  enabled(): boolean;
  /** The chip was tapped: opens the point card at the reticle. */
  open(lat: number, lon: number): void;
  /** The visible map between the chrome, in map-container pixels. */
  bounds(): { top: number; bottom: number };
}

export interface MapReticle {
  /** Repaints with the picture under the reticle, which may have changed. */
  refresh(): void;
  destroy(): void;
}

const STAR = '<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12,2.6 15.29,8.07 21.51,9.51 17.33,14.33 17.88,20.69 12,18.2 6.12,20.69 6.67,14.33 2.49,9.51 8.71,8.07" fill="#ffc83d" stroke="#e0a106" stroke-width="2.2" stroke-linejoin="round"/></svg>';

/** What the chip says: the Field ("Lift 2,150 m", "Climb 1.8 m/s", or a star count), the wind ("SW 19 km/h"), its height tag, and the wind's from-direction for the arrow. */
export function reticleParts(readout: NumericReadout | null, sample: { u: number | null; v: number | null } | null, height: WindHeight, units: UnitSystem) {
  let field = '', stars: number | null = null;
  if (readout?.layer === 'star-rating' && readout.status === 'valid' && readout.value !== null) stars = Math.floor(readout.value * 2 + 1e-6) / 2;
  else if (readout && !isLiftLayer(readout.layer)) field = formatReadout(readout, units);
  else if (readout) field = readout.status === 'no-lift' ? 'No lift' : `Lift ${formatReadout(readout, units)}`;
  const flow = sample ? windFromComponents(sample.u, sample.v) : null;
  const speed = flow?.speedMps == null ? null : displayedWindSpeed(flow.speedMps, units);
  const wind = flow && speed !== null ? `${flow.directionDeg === null ? '' : `${compassPoint(flow.directionDeg)} `}${speed} ${windSpeedUnitLabel(units)}` : '';
  return { field, stars, wind, tag: wind && height !== 'surface' ? compactWindHeight(height, units) : '', fromDeg: wind ? flow!.directionDeg : null };
}

/**
 * On touch, a reticle at the centre of the visible map while it pans or zooms, and for two seconds
 * after: the Field's value there and the wind at the rail height, read from what the map already
 * draws, so it costs no request. North is always up; the arrow flies with the wind, like the trails.
 * Tapping its chip opens the point card there.
 */
export function installMapReticle(map: Map, options: ReticleOptions): MapReticle {
  const container = map.getContainer(), doc = container.ownerDocument;
  const root = doc.createElement('div');
  root.id = 'map-reticle';
  root.setAttribute('aria-hidden', 'true');
  root.hidden = true;
  root.innerHTML = '<svg class="reticle-ring" width="44" height="44" viewBox="0 0 44 44"><circle cx="22" cy="22" r="17"/><path class="reticle-north" d="M22 3v6"/><path class="reticle-arrow" d="M22 33V12m-5 5 5-5 5 5"/></svg>';
  const chip = doc.createElement('button');
  chip.type = 'button';
  chip.className = 'reticle-chip';
  chip.tabIndex = -1;
  const field = doc.createElement('span'), wind = doc.createElement('span'), tag = doc.createElement('span');
  field.className = 'reticle-field'; wind.className = 'reticle-wind'; tag.className = 'reticle-tag';
  chip.append(field, wind, tag);
  root.append(chip);
  container.append(root);
  const arrow = root.querySelector<SVGPathElement>('.reticle-arrow')!;

  const coarse = container.ownerDocument.defaultView?.matchMedia?.('(pointer: coarse)');
  let frame = 0, timer: ReturnType<typeof setTimeout> | 0 = 0, at: { lat: number; lon: number } | null = null;
  const hide = () => {
    root.hidden = true; at = null;
    if (timer) clearTimeout(timer);
    timer = 0;
  };
  const paint = () => {
    frame = 0;
    if (root.hidden) return;
    if (!options.enabled()) { hide(); return; }
    const { top, bottom } = options.bounds();
    const x = container.clientWidth / 2, y = Math.round((top + bottom - CHIP_GAP_PX) / 2);
    const lngLat = map.unproject([x, y]);
    at = { lat: lngLat.lat, lon: lngLat.lng };
    root.style.transform = `translate(${Math.round(x)}px, ${y}px)`;
    const units = options.units(), readout = options.read(at.lat, at.lon);
    const parts = reticleParts(readout, options.wind(at.lat, at.lon), options.height(), units);
    if (parts.stars !== null) field.innerHTML = `${STAR}<span>${parts.stars}</span>`; else field.textContent = parts.field;
    wind.textContent = parts.wind;
    tag.textContent = parts.tag;
    chip.dataset.parts = [parts.field || parts.stars !== null ? 'field' : '', parts.wind ? 'wind' : ''].filter(Boolean).join(' ');
    // Downwind: the arrow points where the wind goes, 180° from where it comes.
    if (parts.fromDeg !== null) { arrow.style.display = ''; arrow.setAttribute('transform', `rotate(${(parts.fromDeg + 180) % 360} 22 22)`); }
    else arrow.style.display = 'none';
  };
  const schedule = () => { frame ||= requestAnimationFrame(paint); };
  // Only the pilot's own pans and zooms: the card's ease, a site jump or a history restore move no finger.
  const onMove = (event?: { originalEvent?: unknown }) => {
    if (!coarse?.matches || !options.enabled() || (!event?.originalEvent && root.hidden)) return;
    if (timer) { clearTimeout(timer); timer = 0; }
    root.hidden = false;
    schedule();
  };
  const onMoveEnd = () => {
    if (root.hidden) return;
    schedule();
    if (timer) clearTimeout(timer);
    timer = setTimeout(hide, LINGER_MS);
  };
  // A button, not a map tap: it works while the map still moves.
  const onChip = (event: Event) => {
    event.stopPropagation();
    const point = at;
    hide();
    if (point) options.open(point.lat, point.lon);
  };
  chip.addEventListener('click', onChip);
  map.on('move', onMove);
  map.on('moveend', onMoveEnd);
  return {
    refresh: () => { if (!root.hidden) schedule(); },
    destroy() {
      hide();
      if (frame) cancelAnimationFrame(frame);
      chip.removeEventListener('click', onChip);
      map.off('move', onMove); map.off('moveend', onMoveEnd);
      root.remove();
    }
  };
}
