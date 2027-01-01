import { windFromComponents, type DisplayUnits } from '@av/client';
import { classifyParagliderWind, compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import type { Map } from 'maplibre-gl';
import { metresPerPixel, METRES_PER_DEGREE } from '../map/mercator';
import { freePin } from '../navigation/url-state';
import type { VisibleBounds } from '../map/visible-bounds';
import { compactWindHeight, type WindHeight } from '../wind/wind-model';
import { swatchHtml, windSwatch } from '../point/tier-colours';
import { COARSE_MEDIA } from '../../platform/layout';
import { glyphHtml } from '../../ui/glyphs';
import { readoutHtml, type HazardLookup, type MapReading } from './map-readout';

/** How long the reticle stays after the map stops while a point, route or glide is open, and how long a tap on its chip reads its point. */
const LINGER_MS = 2000;
/** Below the ring's centre to the chip's top. */
const CHIP_GAP_PX = 30;

interface ReticleOptions {
  read(lat: number, lon: number): MapReading | null;
  /** The wind drawn on the map at the wind column's height, or null while it is hidden or not ready for the shown hour. */
  wind(lat: number, lon: number): { u: number | null; v: number | null; surface?: true } | null;
  height(): WindHeight;
  reference?(): 'agl' | 'msl';
  units(): DisplayUnits;
  hazards?: HazardLookup;
  /** False while peeking, a model is pending or the run has expired. */
  enabled(): boolean;
  /** Whether it stays after the map stops: while nothing else on the map reads a point. */
  stays(): boolean;
  /** The Clock and ring keep this ground point during a camera-only turn. */
  anchor(): { lat: number; lon: number } | null;
  /** The visible map between the chrome, in map-container pixels. */
  bounds(): VisibleBounds;
}

export interface MapReticle {
  /** The painted sample while the ring is visible, including a turn about its anchor. */
  readonly at: { lat: number; lon: number } | null;
  /** Repaints with the picture under the reticle, which may have changed. */
  refresh(): void;
  /** The pilot changed the hour: shows the reticle as a pan does, so its arrow follows the scrub. */
  hold(): void;
  /** Hides it until the next pan: something else now reads a point. */
  hide(): void;
  /** A map tap at `point` (map-container pixels) that lands on the chip: hides the reticle and gives the point it reads, else null. */
  pick(point: { x: number; y: number }): { lat: number; lon: number } | null;
  destroy(): void;
}

/**
 * What the chip says, as the Windgram's inspection tile says it: the Field (`▲ TOL 2,150 m`, climb on its colour,
 * a star count), the wind (`19 km/h` on its barb colour, `SW`), its height tag, and the wind's from-direction and
 * barb colour for the arrow, which calm air hides.
 */
export function reticleParts(readout: MapReading | null, sample: { u: number | null; v: number | null; surface?: true } | null, height: WindHeight, units: DisplayUnits, hazards?: HazardLookup, reference: 'agl' | 'msl' = 'agl') {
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

// Sample a short downwind segment at the pointer, including perspective and the local slope.
export function windArrow(map: Map, lat: number, lon: number, fromDeg: number): number {
  if (!map.getPitch?.()) return fromDeg + 180 - (map.getBearing?.() ?? 0);
  const rad = Math.PI / 180, step = Math.min(0.01, 8 * metresPerPixel(lat, map.getZoom()) / METRES_PER_DEGREE);
  const a = map.project([lon, lat]);
  const b = map.project([lon - step * Math.sin(fromDeg * rad) / Math.cos(lat * rad), lat - step * Math.cos(fromDeg * rad)]);
  return Math.atan2(b.x - a.x, a.y - b.y) / rad;
}

/** The turn, in degrees, nearest `previous` that points the same way as `bearing`: the arrow swings the short way round. */
export function nearestTurn(previous: number | null, bearing: number): number {
  return previous === null ? bearing : previous + ((bearing - previous) % 360 + 540) % 360 - 180;
}

/** Where the ring sits: the middle of the visible map, raised by half the chip below it. */
function ringAt({ top, bottom, width }: VisibleBounds): { x: number; y: number } {
  return { x: width / 2, y: Math.round((top + bottom - CHIP_GAP_PX) / 2) };
}

/** The point at the centre of the visible map (between `bounds`), where the touch reticle reads. */
export function visibleCentre(map: Map, bounds: VisibleBounds): { lat: number; lon: number } {
  const { x, y } = ringAt(bounds), lngLat = map.unproject([x, y]);
  return { lat: lngLat.lat, lon: lngLat.lng };
}

/**
 * On touch, a reticle at the centre of the visible map once it pans, zooms or scrubs the hour, staying while the map rests
 * (two seconds when a point, route or glide is open): the Field's value there and the wind at the wind column's height, read from what the map already
 * draws, so it costs no request. The arrow flies with the wind, like the trails.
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
  const north = root.querySelector<SVGPathElement>('.reticle-north')!;
  const arrow = root.querySelector<SVGGElement>('.reticle-arrow')!, arrowFill = root.querySelector<SVGPathElement>('.reticle-arrow-fill')!;

  const coarse = container.ownerDocument.defaultView?.matchMedia?.(COARSE_MEDIA);
  let frame = 0, timer: ReturnType<typeof setTimeout> | 0 = 0, at: { lat: number; lon: number } | null = null, turn: number | null = null;
  // Shown by the pilot's last pan and not hidden since: it waits out a pending model or an expired run, and comes back with the next one.
  let wanted = false, movedAt = -Infinity;
  let lastField = '', lastWind = '', lastTag = '', lastParts: string | null = null;
  const hide = () => {
    wanted = false;
    root.hidden = true; at = null;
    if (timer) clearTimeout(timer);
    timer = 0;
  };
  const paint = () => {
    frame = 0;
    if (root.hidden) return;
    if (!options.enabled()) { root.hidden = true; at = null; return; }
    const anchor = options.anchor();
    const { x, y } = anchor ? map.project([anchor.lon, anchor.lat]) : ringAt(options.bounds());
    at = freePin(anchor ?? visibleCentre(map, options.bounds()));
    root.style.transform = `translate(${Math.round(x)}px, ${y}px)`;
    const units = options.units(), readout = options.read(at.lat, at.lon);
    const parts = reticleParts(readout, options.wind(at.lat, at.lon), options.height(), units, options.hazards, options.reference?.() ?? 'agl');
    north.setAttribute('transform', `rotate(${windArrow(map, at.lat, at.lon, 180)} 22 22)`);
    if (parts.field !== lastField) { lastField = parts.field; field.innerHTML = parts.field; }
    if (parts.wind !== lastWind) { lastWind = parts.wind; wind.innerHTML = parts.wind; }
    if (parts.tag !== lastTag) { lastTag = parts.tag; tag.textContent = parts.tag; }
    chip.toggleAttribute('data-ridge', readout?.layer === 'ridge');
    const chipParts = parts.field ? (parts.wind ? 'field wind' : 'field') : parts.wind ? 'wind' : '';
    if (chipParts !== lastParts) { lastParts = chipParts; chip.dataset.parts = chipParts; }
    // Downwind: the arrow points where the wind goes, 180° from where it comes, in the wind's barb colour.
    // Calm fades it but keeps it turning, so it comes back already pointing the right way.
    if (parts.fromDeg !== null) {
      turn = nearestTurn(turn, windArrow(map, at.lat, at.lon, parts.fromDeg));
      arrow.style.display = ''; arrow.style.transform = `rotate(${turn.toFixed(1)}deg)`;
      arrow.style.opacity = parts.calm ? '0' : '';
      arrowFill.style.setProperty('--swatch-bg', parts.arrow ?? '');
    } else arrow.style.display = 'none';
  };
  const schedule = () => { frame ||= requestAnimationFrame(paint); };
  // Placed before its first paint, so it never flashes at its last spot (or the map's corner).
  const show = () => {
    wanted = true;
    if (!root.hidden) { schedule(); return; }
    root.hidden = false;
    if (frame) cancelAnimationFrame(frame);
    paint();
  };
  // Only the pilot's own pans and zooms: the card's ease, a site jump or a history restore move no finger.
  const onMove = (event?: { originalEvent?: unknown }) => {
    if (!coarse?.matches || !options.enabled() || (!event?.originalEvent && root.hidden)) return;
    if (timer) { clearTimeout(timer); timer = 0; }
    movedAt = performance.now();
    show();
  };
  const linger = () => {
    schedule();
    if (timer) clearTimeout(timer);
    timer = options.stays() ? 0 : setTimeout(hide, LINGER_MS);
  };
  const onMoveEnd = () => { movedAt = performance.now(); if (!root.hidden) linger(); };
  map.on('move', onMove);
  map.on('moveend', onMoveEnd);
  return {
    get at() { return at; },
    refresh() {
      if (!root.hidden) schedule();
      else if (wanted && options.enabled()) show();
    },
    hold() {
      if (!coarse?.matches || !options.enabled()) return;
      movedAt = performance.now();
      show();
      linger();
    },
    hide,
    // A resting reticle is a reading, not a button: only a tap soon after the map moved aims at its chip.
    pick({ x, y }) {
      if (root.hidden || !at || !chip.dataset.parts || performance.now() - movedAt > LINGER_MS) return null;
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
