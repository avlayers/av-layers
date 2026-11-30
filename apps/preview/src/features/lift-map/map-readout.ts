import type { UnitSystem } from '@av/client';
import { LAYERS } from '@av/contracts/layers';
import type { Map, MapMouseEvent } from 'maplibre-gl';
import { layerRecord } from '../../layers/registry';
import type { NumericReadout } from './lift-map-overlay';

const FEET_PER_METRE = 1 / 0.3048, FEET_PER_MINUTE_PER_MPS = 1 / 0.00508;

/** One reading in words: the layer's short name, its value in display units and why there is none; lift names its reference once, in the name. */
export function formatReadout(readout: NumericReadout, units: UnitSystem): string {
  const record = layerRecord(readout.layer), spec = LAYERS[readout.layer];
  const name = record.lift ? `Lift ${record.lift.reference.toUpperCase()}` : record.shortName ?? spec.label;
  const status = readout.status === 'no-lift' ? 'no usable lift' : readout.status === 'unavailable' ? 'no data' : readout.status === 'outside' ? 'outside forecast area' : null;
  if (status !== null || readout.value === null) return `${name}: ${status ?? 'no data'}`;
  return `${name}: ${formatValue(readout.value, record.lift ? spec.units.split(' ')[0]! : spec.units, units)}${readout.coarse ? ' (coarse)' : ''}`;
}

/** A value in its descriptor units, converted for imperial display where pilots expect it. */
function formatValue(value: number, unit: string, units: UnitSystem): string {
  const [base, ...rest] = unit.split(' '), suffix = rest.length ? ` ${rest.join(' ')}` : '';
  if (base === 'm') return units === 'imperial' ? `${Math.round(value * FEET_PER_METRE).toLocaleString('en-US')} ft${suffix}` : `${Math.round(value).toLocaleString('en-US')} m${suffix}`;
  if (base === 'm/s') return units === 'imperial' ? `${Math.round(value * FEET_PER_MINUTE_PER_MPS)} ft/min${suffix}` : `${value.toFixed(1)} m/s${suffix}`;
  return `${Number.isInteger(value) ? value : value.toFixed(1)} ${unit}`;
}

/**
 * A readout that follows a hovering pointer over the map: the value the map draws there, read
 * from the data already on screen, updated at most once per animation frame. Touch input does
 * not hover, so it leaves the readout hidden; tapping a point opens the full forecast instead.
 */
export function installMapReadout(map: Map, options: { read(lat: number, lon: number): NumericReadout | null; units(): UnitSystem; enabled(): boolean }): () => void {
  const element = document.createElement('div');
  element.id = 'map-readout';
  element.setAttribute('aria-hidden', 'true');
  element.hidden = true;
  map.getContainer().append(element);
  let pending: MapMouseEvent | null = null, frame = 0;
  const hide = () => { pending = null; element.hidden = true; };
  const paint = () => {
    frame = 0;
    const event = pending;
    pending = null;
    if (!event || !options.enabled()) { element.hidden = true; return; }
    const readout = options.read(event.lngLat.lat, event.lngLat.lng);
    if (!readout) { element.hidden = true; return; }
    element.textContent = formatReadout(readout, options.units());
    element.style.transform = `translate(${Math.round(event.point.x + 14)}px, ${Math.round(event.point.y + 14)}px)`;
    element.hidden = false;
  };
  const onMove = (event: MapMouseEvent) => {
    if ((event.originalEvent as PointerEvent | undefined)?.pointerType === 'touch') return;
    pending = event;
    frame ||= requestAnimationFrame(paint);
  };
  map.on('mousemove', onMove);
  map.on('mouseout', hide);
  map.on('movestart', hide);
  return () => {
    map.off('mousemove', onMove); map.off('mouseout', hide); map.off('movestart', hide);
    if (frame) cancelAnimationFrame(frame);
    element.remove();
  };
}
