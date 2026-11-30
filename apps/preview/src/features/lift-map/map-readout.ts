import { formatAltitude, formatClimbRate, type UnitSystem } from '@av/client';
import { LAYERS } from '@av/contracts/layers';
import type { Map, MapMouseEvent } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { layerRecord } from '../../layers/registry';
import type { NumericReadout } from './lift-map-overlay';

/** Why a point has no value, in the point card's words. */
const STATUS_TEXT = { 'no-lift': 'no usable lift', unavailable: 'unavailable', outside: 'outside coverage' } as const;
const OFFSET_PX = 14;

/** One reading in words: the layer's short name, its value in display units and why there is none; lift names its reference once, in the name. */
export function formatReadout(readout: NumericReadout, units: UnitSystem): string {
  const record = layerRecord(readout.layer), spec = LAYERS[readout.layer];
  const name = record.lift ? `Lift ${record.lift.reference.toUpperCase()}` : record.shortName ?? spec.label;
  if (readout.status !== 'valid' || readout.value === null) return `${name}: ${readout.status === 'valid' ? STATUS_TEXT.unavailable : STATUS_TEXT[readout.status]}`;
  return `${name}: ${formatValue(readout.value, spec.units, units)}${readout.coarse ? ' (coarse)' : ''}`;
}

/** A value in its descriptor units, converted for imperial display where pilots expect it. */
function formatValue(value: number, unit: string, units: UnitSystem): string {
  const base = unit.split(' ')[0];
  if (base === 'm') return formatAltitude(value, units);
  if (base === 'm/s') return formatClimbRate(value, units);
  return `${Number.isInteger(value) ? value : value.toFixed(1)} ${unit}`;
}

interface MapReadoutOptions {
  read(lat: number, lon: number): NumericReadout | null;
  units(): UnitSystem;
  enabled(): boolean;
}

/** The readout as a map channel: display changes repaint it, and `refresh` repaints it when the picture under a still pointer changes. */
export interface MapReadout extends MapChannel { refresh(): void }

/**
 * A readout that follows a hovering mouse over the map: the value the map draws there, read
 * from the data already on screen, repainted at most once per animation frame when the pointer
 * moves or the picture under it changes. Touch and pen do not hover, so they hide it; tapping a
 * point opens the full forecast instead.
 */
export function installMapReadout(map: Map, options: MapReadoutOptions): MapReadout {
  const container = map.getContainer(), element = document.createElement('div');
  element.id = 'map-readout';
  element.setAttribute('aria-hidden', 'true');
  element.hidden = true;
  container.append(element);
  // Where a hovering mouse is, or null while nothing hovers.
  let pointer: { lat: number; lon: number; x: number; y: number } | null = null, frame = 0, mouse = true;
  const hide = () => { pointer = null; element.hidden = true; };
  const paint = () => {
    frame = 0;
    if (!pointer || !options.enabled()) { element.hidden = true; return; }
    const readout = options.read(pointer.lat, pointer.lon);
    if (!readout) { element.hidden = true; return; }
    element.textContent = formatReadout(readout, options.units());
    element.hidden = false;
    // Flip to the pointer's other side near the right and bottom edges, which clip.
    const width = element.offsetWidth, height = element.offsetHeight;
    const x = pointer.x + OFFSET_PX + width > container.clientWidth ? pointer.x - OFFSET_PX - width : pointer.x + OFFSET_PX;
    const y = pointer.y + OFFSET_PX + height > container.clientHeight ? pointer.y - OFFSET_PX - height : pointer.y + OFFSET_PX;
    element.style.transform = `translate(${Math.round(Math.max(0, x))}px, ${Math.round(Math.max(0, y))}px)`;
  };
  const schedule = () => { if (pointer) frame ||= requestAnimationFrame(paint); };
  // MapLibre's mousemove carries a MouseEvent with no pointer type, and a tap emulates one; pointer events say which device moved.
  const onPointer = (event: PointerEvent) => { mouse = event.pointerType === 'mouse'; if (!mouse) hide(); };
  const onMove = (event: MapMouseEvent) => {
    if (!mouse) return;
    pointer = { lat: event.lngLat.lat, lon: event.lngLat.lng, x: event.point.x, y: event.point.y };
    schedule();
  };
  const canvas = map.getCanvasContainer();
  canvas.addEventListener('pointerdown', onPointer, { passive: true });
  canvas.addEventListener('pointermove', onPointer, { passive: true });
  canvas.addEventListener('touchstart', hide, { passive: true });
  map.on('mousemove', onMove);
  map.on('mouseout', hide);
  map.on('movestart', hide);
  return {
    update: (_view: ChannelView) => schedule(),
    refresh: schedule,
    clear: hide,
    destroy() {
      canvas.removeEventListener('pointerdown', onPointer); canvas.removeEventListener('pointermove', onPointer); canvas.removeEventListener('touchstart', hide);
      map.off('mousemove', onMove); map.off('mouseout', hide); map.off('movestart', hide);
      if (frame) cancelAnimationFrame(frame);
      element.remove();
    }
  };
}
