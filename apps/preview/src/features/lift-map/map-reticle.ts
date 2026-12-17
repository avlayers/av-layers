import { windFromComponents, type UnitSystem } from '@av/client';
import { classifyParagliderWind, compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import type { Map } from 'maplibre-gl';
import { compactWindHeight, type WindHeight } from '../wind/wind-model';
import { swatchHtml, windSwatch } from '../point/tier-colours';
import { COARSE_MEDIA } from '../../platform/layout';
import { glyphHtml } from '../../ui/glyphs';
import { readoutHtml, type HazardLookup } from './map-readout';
import type { NumericReadout } from './lift-map-overlay';

/** How long the reticle stays after the map stops. */
const LINGER_MS = 2000;
/** Below the ring's centre to the chip's top. */
const CHIP_GAP_PX = 30;

interface ReticleOptions {
  read(lat: number, lon: number): NumericReadout | null;
  /** The wind drawn on the map at the wind column's height, or null while it is hidden or not ready for the shown hour. */
  wind(lat: number, lon: number): { u: number | null; v: number | null; surface?: true } | null;
  height(): WindHeight;
  reference?(): 'agl' | 'msl';
  units(): UnitSystem;
  hazards?: HazardLookup;
  /** False while peeking, a model is pending or the run has expired. */
  enabled(): boolean;
  /** The visible map between the chrome, in map-container pixels. */
  bounds(): { top: number; bottom: number };
}

export interface MapReticle {
  /** Repaints with the picture under the reticle, which may have changed. */
  refresh(): void;
  /** The pilot changed the hour: shows the reticle as a pan does, so its arrow follows the scrub. */
  hold(): void;
  /** A map tap at `point` (map-container pixels) that lands on the chip: hides the reticle and gives the point it reads, else null. */
  pick(point: { x: number; y: number }): { lat: number; lon: number } | null;
  destroy(): void;
}

/**
 * What the chip says, as the Windgram's inspection tile says it: the Field (`▲ TOL 2,150 m`, climb on its colour,
 * a star count), the wind (`19 km/h` on its barb colour, `SW`), its height tag, and the wind's from-direction and
 * barb colour for the arrow, which calm air hides.
 */
export function reticleParts(readout: NumericReadout | null, sample: { u: number | null; v: number | null; surface?: true } | null, height: WindHeight, units: UnitSystem, hazards?: HazardLookup, reference: 'agl' | 'msl' = 'agl') {
  const flow = sample ? windFromComponents(sample.u, sample.v) : null;
  const speed = flow?.speedMps == null ? null : displayedWindSpeed(flow.speedMps, units);
  const swatch = speed === null ? null : windSwatch(flow!.speedMps);
  const wind = speed === null ? '' : swatchHtml(`${speed} ${windSpeedUnitLabel(units)}`, swatch) + (flow!.directionDeg === null ? '' : `<span>${compassPoint(flow!.directionDeg)}</span>`);
  // Top of lift with no lift shows surface wind, tagged SFC.
  const baseTag = !wind ? '' : sample?.surface ? compactWindHeight('surface', units) : height !== 'surface' ? compactWindHeight(height, units) : '';
  const tag = baseTag && typeof height === 'number' && reference === 'msl' ? `${baseTag} MSL` : baseTag;
  return {
    field: readout ? readoutHtml(readout, units, hazards) : '', wind, tag,
    fromDeg: wind ? flow!.directionDeg : null, arrow: swatch?.bg ?? null,
    // Calm reads as no arrow, as on the Windgram's tile.
    calm: speed === null || classifyParagliderWind(flow!.speedMps!) === 'calm'
  };
}

/** The turn, in degrees, nearest `previous` that points the same way as `bearing`: the arrow swings the short way round. */
export function nearestTurn(previous: number | null, bearing: number): number {
  return previous === null ? bearing : previous + ((bearing - previous) % 360 + 540) % 360 - 180;
}

/** Where the ring sits: the middle of the visible map, raised by half the chip below it. */
function ringAt(container: HTMLElement, { top, bottom }: { top: number; bottom: number }): { x: number; y: number } {
  return { x: container.clientWidth / 2, y: Math.round((top + bottom - CHIP_GAP_PX) / 2) };
}

/** The point at the centre of the visible map (between `bounds`), where the touch reticle reads. */
export function visibleCentre(map: Map, bounds: { top: number; bottom: number }): { lat: number; lon: number } {
  const { x, y } = ringAt(map.getContainer(), bounds), lngLat = map.unproject([x, y]);
  return { lat: lngLat.lat, lon: lngLat.lng };
}

/**
 * On touch, a reticle at the centre of the visible map while it pans, zooms or scrubs the hour, and for
 * two seconds after: the Field's value there and the wind at the wind column's height, read from what the map already
 * draws, so it costs no request. North is always up; the arrow flies with the wind, like the trails.
 * Neither ring nor chip takes input, so a finger pans straight through; a map tap on the chip reads the reticle's point.
 */
export function installMapReticle(map: Map, options: ReticleOptions): MapReticle {
  const container = map.getContainer(), doc = container.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'map-reticle';
  root.setAttribute('aria-hidden', 'true');
  root.hidden = true;
  root.innerHTML = glyphHtml('reticle', { class: 'reticle-ring', width: 44, height: 44 });
  const chip = doc.createElement('div');
  chip.className = 'reticle-chip';
  const field = doc.createElement('span'), wind = doc.createElement('span'), tag = doc.createElement('span');
  field.className = 'reticle-field'; wind.className = 'reticle-wind'; tag.className = 'reticle-tag';
  chip.append(field, wind, tag);
  root.append(chip);
  container.append(root);
  const arrow = root.querySelector<SVGGElement>('.reticle-arrow')!, arrowFill = root.querySelector<SVGPathElement>('.reticle-arrow-fill')!;

  const coarse = container.ownerDocument.defaultView?.matchMedia?.(COARSE_MEDIA);
  let frame = 0, timer: ReturnType<typeof setTimeout> | 0 = 0, at: { lat: number; lon: number } | null = null, turn: number | null = null;
  const hide = () => {
    root.hidden = true; at = null;
    if (timer) clearTimeout(timer);
    timer = 0;
  };
  const paint = () => {
    frame = 0;
    if (root.hidden) return;
    if (!options.enabled()) { hide(); return; }
    const { x, y } = ringAt(container, options.bounds()), lngLat = map.unproject([x, y]);
    at = { lat: lngLat.lat, lon: lngLat.lng };
    root.style.transform = `translate(${Math.round(x)}px, ${y}px)`;
    const units = options.units(), readout = options.read(at.lat, at.lon);
    const parts = reticleParts(readout, options.wind(at.lat, at.lon), options.height(), units, options.hazards, options.reference?.() ?? 'agl');
    field.innerHTML = parts.field;
    wind.innerHTML = parts.wind;
    tag.textContent = parts.tag;
    chip.dataset.parts = [parts.field ? 'field' : '', parts.wind ? 'wind' : ''].filter(Boolean).join(' ');
    // Downwind: the arrow points where the wind goes, 180° from where it comes, in the wind's barb colour.
    // Calm fades it but keeps it turning, so it comes back already pointing the right way.
    if (parts.fromDeg !== null) {
      turn = nearestTurn(turn, parts.fromDeg + 180);
      arrow.style.display = ''; arrow.style.transform = `rotate(${turn.toFixed(1)}deg)`;
      arrow.style.opacity = parts.calm ? '0' : '';
      arrowFill.style.setProperty('--swatch-bg', parts.arrow ?? '');
    } else arrow.style.display = 'none';
  };
  const schedule = () => { frame ||= requestAnimationFrame(paint); };
  // Placed before its first paint, so it never flashes at its last spot (or the map's corner).
  const show = () => {
    if (!root.hidden) { schedule(); return; }
    root.hidden = false;
    if (frame) cancelAnimationFrame(frame);
    paint();
  };
  // Only the pilot's own pans and zooms: the card's ease, a site jump or a history restore move no finger.
  const onMove = (event?: { originalEvent?: unknown }) => {
    if (!coarse?.matches || !options.enabled() || (!event?.originalEvent && root.hidden)) return;
    if (timer) { clearTimeout(timer); timer = 0; }
    show();
  };
  const linger = () => {
    schedule();
    if (timer) clearTimeout(timer);
    timer = setTimeout(hide, LINGER_MS);
  };
  const onMoveEnd = () => { if (!root.hidden) linger(); };
  map.on('move', onMove);
  map.on('moveend', onMoveEnd);
  return {
    refresh: () => { if (!root.hidden) schedule(); },
    hold() {
      if (!coarse?.matches || !options.enabled()) return;
      show();
      linger();
    },
    pick({ x, y }) {
      if (root.hidden || !at || !chip.dataset.parts) return null;
      const box = container.getBoundingClientRect(), rect = chip.getBoundingClientRect();
      const left = rect.left - box.left, top = rect.top - box.top;
      if (x < left || x > left + rect.width || y < top || y > top + rect.height) return null;
      const point = at;
      hide();
      return point;
    },
    destroy() {
      hide();
      if (frame) cancelAnimationFrame(frame);
      map.off('move', onMove); map.off('moveend', onMoveEnd);
      root.remove();
    }
  };
}
