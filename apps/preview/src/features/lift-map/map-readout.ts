import { formatAltitude, formatClimbRate, type UnitSystem } from '@av/client';
import { LAYERS } from '@av/contracts/layers';
import type { Map, MapMouseEvent } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { canHideSink, isLiftLayer, layerRecord } from '../../layers/registry';
import { shortLayerName } from '../forecast/forecast-model';
import type { NumericReadout } from './lift-map-overlay';

/** Why a point has no value, in the point card's words. */
const STATUS_TEXT = { 'no-lift': 'no usable lift', unavailable: 'unavailable', outside: 'outside coverage' } as const;
const OFFSET_PX = 14;

/**
 * One reading as its value in display units, or why there is none; a coarse value reads `≈`. Fields
 * other than Lift lead with their name, since Climb and Convergence share m/s, and an up/down field
 * signs its rising values.
 */
export function formatReadout(readout: NumericReadout, units: UnitSystem): string {
  const name = isLiftLayer(readout.layer) ? '' : `${shortLayerName(readout.layer)} `;
  if (readout.status !== 'valid' || readout.value === null) {
    const status = readout.status === 'valid' ? 'unavailable' : readout.status;
    const scalar = layerRecord(readout.layer).scalar;
    return name + (status === 'no-lift' && scalar?.veil ? scalar.veilLabel ?? 'not evaluated' : STATUS_TEXT[status]);
  }
  // A layer scaled to its grid (convergence) can sit well under 0.1 m/s on coarse grids.
  const digits = layerRecord(readout.layer).scalar?.scale ? 2 : 1, sign = canHideSink(readout.layer) && readout.value > 0 ? '+' : '';
  return `${name}${readout.coarse ? '≈' : ''}${sign}${formatValue(readout.value, LAYERS[readout.layer].units, units, digits)}${readout.hazardNearby ? ' · hazard nearby' : ''}`;
}

/** A lift height (descriptor unit `m …`), star rating (to the half star below) or climb rate (`m/s`), converted for imperial display. */
function formatValue(value: number, unit: string, units: UnitSystem, digits: number): string {
  if (unit === 'stars') return `${Math.floor(value * 2 + 1e-6) / 2}★`;
  return unit.split(' ')[0] === 'm' ? formatAltitude(value, units) : formatClimbRate(value, units, digits);
}

interface MapReadoutOptions {
  read(lat: number, lon: number): NumericReadout | null;
  units(): UnitSystem;
  enabled(): boolean;
}

/** The readout as a map channel: display changes repaint it, and `refresh` repaints it when the picture under a still pointer changes. */
export interface MapReadout extends MapChannel { refresh(): void }

/** How long a finger rests before the readout appears, and how far it may drift meanwhile. */
const HOLD_MS = 350, HOLD_SLOP_PX = 8, DOUBLE_TAP_MS = 500;
/** A held finger covers the point, so the readout sits this far above it. */
const TOUCH_LIFT_PX = 44;

/**
 * A readout of the value the map draws under the pointer, read from the data already on screen
 * and repainted at most once per animation frame when the pointer moves or the picture under it
 * changes. A mouse shows it while hovering. A finger shows it by resting on the map: after a short
 * hold the map stops panning, the readout appears above the finger and follows it while it drags,
 * and lifting the finger hides it without opening the point a tap would open.
 */
export function installMapReadout(map: Map, options: MapReadoutOptions): MapReadout {
  const container = map.getContainer(), element = document.createElement('div');
  element.id = 'map-readout';
  element.setAttribute('aria-hidden', 'true');
  element.hidden = true;
  container.append(element);
  // Where the mouse hovers or the held finger rests, or null while neither.
  let pointer: { lat: number; lon: number; x: number; y: number; touch: boolean } | null = null, frame = 0, mouse = true;
  // A finger on the map: where it went down, the timer that turns it into a hold, and whether it is held.
  let finger: { x: number; y: number; timer: ReturnType<typeof setTimeout> | 0; held: boolean } | null = null;
  // A hold just ended: the click the browser may send for it opens nothing.
  let swallowClick = false;
  // When the last finger lifted: a touch soon after it may be a double-tap zoom, which a hold must not fight.
  let lastTouchEnd = 0;
  const hide = () => { pointer = null; element.hidden = true; };
  const paint = () => {
    frame = 0;
    if (!pointer || !options.enabled()) { element.hidden = true; return; }
    const readout = options.read(pointer.lat, pointer.lon);
    if (!readout) { element.hidden = true; return; }
    element.textContent = formatReadout(readout, options.units());
    element.hidden = false;
    const width = element.offsetWidth, height = element.offsetHeight;
    let x: number, y: number;
    if (pointer.touch) {
      // Centred above the finger, kept inside the map.
      x = Math.min(container.clientWidth - width, pointer.x - width / 2);
      y = pointer.y - TOUCH_LIFT_PX - height;
    } else {
      // Flip to the pointer's other side near the right and bottom edges, which clip.
      x = pointer.x + OFFSET_PX + width > container.clientWidth ? pointer.x - OFFSET_PX - width : pointer.x + OFFSET_PX;
      y = pointer.y + OFFSET_PX + height > container.clientHeight ? pointer.y - OFFSET_PX - height : pointer.y + OFFSET_PX;
    }
    element.style.transform = `translate(${Math.round(Math.max(0, x))}px, ${Math.round(Math.max(0, y))}px)`;
  };
  const schedule = () => { if (pointer) frame ||= requestAnimationFrame(paint); };
  const at = (x: number, y: number, touch: boolean) => {
    const lngLat = map.unproject([x, y]);
    pointer = { lat: lngLat.lat, lon: lngLat.lng, x, y, touch };
    schedule();
  };
  // MapLibre's mousemove carries a MouseEvent with no pointer type, and a tap emulates one; pointer events say which device moved.
  const onPointer = (event: PointerEvent) => { mouse = event.pointerType === 'mouse'; if (!mouse && !finger?.held) hide(); };
  const onMove = (event: MapMouseEvent) => {
    if (!mouse) return;
    pointer = { lat: event.lngLat.lat, lon: event.lngLat.lng, x: event.point.x, y: event.point.y, touch: false };
    schedule();
  };
  const local = (touch: Touch) => {
    const box = container.getBoundingClientRect();
    return { x: touch.clientX - box.left, y: touch.clientY - box.top };
  };
  const release = () => {
    if (!finger) return;
    if (finger.timer) clearTimeout(finger.timer);
    if (finger.held) {
      map.dragPan.enable();
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 400);
      hide();
    }
    finger = null;
  };
  const onTouchStart = (event: TouchEvent) => {
    release();
    // A click for an earlier hold arrives before the next touch, so this touch's tap is a real one.
    swallowClick = false;
    hide();
    if (event.touches.length !== 1 || !options.enabled() || performance.now() - lastTouchEnd < DOUBLE_TAP_MS) return;
    const start = local(event.touches[0]!);
    const held = { ...start, timer: 0 as ReturnType<typeof setTimeout> | 0, held: false };
    held.timer = setTimeout(() => {
      if (finger !== held) return;
      held.timer = 0;
      if (!options.enabled() || map.isMoving()) { finger = null; return; }
      held.held = true;
      map.dragPan.disable();
      at(held.x, held.y, true);
    }, HOLD_MS);
    finger = held;
  };
  const onTouchMove = (event: TouchEvent) => {
    if (!finger) return;
    if (event.touches.length !== 1) { release(); return; }
    const next = local(event.touches[0]!);
    if (finger.held) {
      // The finger drags the readout, not the map.
      if (event.cancelable) event.preventDefault();
      at(next.x, next.y, true);
    } else if (Math.hypot(next.x - finger.x, next.y - finger.y) > HOLD_SLOP_PX) release();
  };
  const onTouchEnd = (event: TouchEvent) => {
    if (event.touches.length === 0) lastTouchEnd = performance.now();
    release();
  };
  const onClick = (event: MouseEvent) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.stopPropagation();
  };
  const onContextMenu = (event: Event) => { if (finger?.held) event.preventDefault(); };
  const canvas = map.getCanvasContainer();
  canvas.addEventListener('pointerdown', onPointer, { passive: true });
  canvas.addEventListener('pointermove', onPointer, { passive: true });
  canvas.addEventListener('touchstart', onTouchStart, { passive: true });
  canvas.addEventListener('touchmove', onTouchMove, { passive: false });
  canvas.addEventListener('touchend', onTouchEnd, { passive: true });
  canvas.addEventListener('touchcancel', release, { passive: true });
  canvas.addEventListener('contextmenu', onContextMenu);
  // Capturing on the map container stops the click before MapLibre turns it into a point tap.
  container.addEventListener('click', onClick, { capture: true });
  map.on('mousemove', onMove);
  map.on('mouseout', hide);
  const onMoveStart = () => { if (!finger?.held) hide(); };
  map.on('movestart', onMoveStart);
  return {
    update: (_view: ChannelView) => schedule(),
    refresh: schedule,
    clear: hide,
    destroy() {
      release();
      canvas.removeEventListener('pointerdown', onPointer); canvas.removeEventListener('pointermove', onPointer);
      canvas.removeEventListener('touchstart', onTouchStart); canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd); canvas.removeEventListener('touchcancel', release);
      canvas.removeEventListener('contextmenu', onContextMenu);
      container.removeEventListener('click', onClick, { capture: true });
      map.off('mousemove', onMove); map.off('mouseout', hide); map.off('movestart', onMoveStart);
      if (frame) cancelAnimationFrame(frame);
      element.remove();
    }
  };
}
