import { LngLat, type Map, type RasterDEMTileSource } from 'maplibre-gl';
import { TERRAIN_SOURCE_ID } from './basemap';

/** Display only. Forecast levels and Glide heights stay in physical metres. */
export const TERRAIN_EXAGGERATION = 1.25;
const MESH = 'terrain-mesh';
const CAMERA = { terrainCamera: true };
const PITCH = 48;
const failures = new WeakMap<Map, () => void>();

/** Includes exaggeration and any drawn parent. queryTerrainElevation also returns zero for missing data. */
export function drawnHeight(map: Map, lng: number, lat: number): number | undefined {
  return map.terrain?.getDrawnElevationForLngLat(new LngLat(lng, lat));
}

/** A renderer unable to follow the terrain must leave the whole picture flat. */
export function exitTerrain(map: Map): void {
  failures.get(map)?.();
}

/** One finger rotates and tilts around the current centre. A tap steps the tilt. */
function installOrbit(map: Map, button: HTMLElement, pad: HTMLElement, signal: AbortSignal, holdCentre: () => void): void {
  const listen = { signal };
  const move = (bearing: number, pitch: number, direct = false) => {
    if (!map.getTerrain()) return;
    holdCentre();
    // Follow the finger on the next frame. Keep one gesture open across samples, even with reduced motion.
    const motion = direct ? { duration: 100, easing: () => 1, essential: true } : { duration: 180 };
    map.easeTo({ bearing, pitch: Math.max(0, Math.min(map.getMaxPitch(), pitch)), ...motion, easeId: MESH }, { terrainCamera: 'orbit' });
  };
  let drag: { id: number; x: number; y: number; bearing: number; pitch: number } | null = null, moved = false;
  pad.addEventListener('pointerdown', event => {
    if (event.button || !event.isPrimary || drag) return;
    moved = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, bearing: map.getBearing(), pitch: map.getPitch() };
    pad.setPointerCapture(event.pointerId);
  }, listen);
  pad.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    move(drag.bearing - dx, drag.pitch - dy / 2, true);
  }, listen);
  const release = (event: PointerEvent) => { if (drag?.id === event.pointerId) drag = null; };
  pad.addEventListener('lostpointercapture', release, listen);
  pad.addEventListener('pointercancel', release, listen);
  pad.addEventListener('click', event => {
    if (!event.detail || !moved) move(map.getBearing(), map.getPitch() >= 55 ? 20 : map.getPitch() + 15);
  }, listen);
  const key = (event: KeyboardEvent) => {
    if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented ||
        !event.key.startsWith('Arrow') || !map.getTerrain()) return;
    event.preventDefault();
    const turn = event.key === 'ArrowRight' ? 15 : event.key === 'ArrowLeft' ? -15 : 0;
    move(map.getBearing() + turn, map.getPitch() + (turn ? 0 : event.key === 'ArrowUp' ? 10 : -10));
  };
  button.addEventListener('keydown', key, listen);
  pad.addEventListener('keydown', key, listen);
}

/** The map owns the camera and the mesh. Renderers follow its synchronous terrain event. */
export function installTerrainView(map: Map, button: HTMLButtonElement, pad: HTMLButtonElement, signal: AbortSignal, hint: (text: string) => void,
  holdCentre: () => void, prepare?: (signal: AbortSignal) => Promise<void>) {
  let active = false, recovering = false, timeout: ReturnType<typeof setTimeout> | undefined;
  const paint = (on: boolean) => {
    active = on;
    button.setAttribute('aria-pressed', String(on));
    button.title = on ? 'Return to 2D' : 'View terrain in 3D';
    button.setAttribute('aria-label', on ? `Return to 2D, ${TERRAIN_EXAGGERATION}× relief` : button.title);
    button.textContent = on ? '2D' : '3D';
    if (on) {
      const scale = document.createElement('small');
      scale.textContent = `${TERRAIN_EXAGGERATION}×`;
      button.append(scale);
    } else if (pad.matches(':focus-visible')) button.focus({ preventScroll: true });
  };
  let pending: AbortController | undefined;
  const finish = () => {
    pending = undefined;
    clearTimeout(timeout);
    map.off('movestart', cancel);
    map.off('webglcontextlost', cancel);
    button.removeAttribute('aria-busy');
    paint(false);
  };
  const cancel = () => {
    const request = pending;
    if (!request) return;
    finish();
    request.abort();
  };
  const flat = (north = false) => {
    cancel();
    if (!active || (recovering && !signal.aborted)) return;
    paint(false);
    clearTimeout(timeout);
    map.off('idle', check);
    map.off('moveend', arm);
    map.off('style.load', restored);
    map.off('webglcontextlost', lost);
    if (recovering) return;
    map.stop();
    if (!signal.aborted) holdCentre();
    if (map.getTerrain()) {
      map.setTerrain(null);
      // MapLibre deletes its bound terrain framebuffer. Reset deck's cached binding too before wind resumes.
      const gl = map.getCanvas().getContext('webgl2');
      gl?.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    if (map.getSource(MESH)) map.removeSource(MESH);
    if (!signal.aborted) map.jumpTo({ pitch: 0, ...(north && { bearing: 0 }) }, CAMERA);
  };
  // MapLibre destroys the style before reporting a lost context. Only the rebuilt style can drop the mesh.
  function lost() {
    recovering = true;
    clearTimeout(timeout);
  }
  function restored() {
    recovering = false;
    failed();
  }
  function failed() {
    if ((!active && !pending) || recovering) return;
    flat();
    hint('3D unavailable');
  }
  function check() {
    if (!active || map.isMoving()) return;
    if (map.terrain?.getDrawnElevationForLngLat(map.getCenter()) === undefined) failed();
    else clearTimeout(timeout);
  }
  function arm() {
    clearTimeout(timeout);
    timeout = setTimeout(check, 10000);
  }
  const raise = () => {
    const source = map.getSource<RasterDEMTileSource>(TERRAIN_SOURCE_ID)?.serialize();
    if (!source) { hint('3D unavailable'); return; }
    paint(true);
    try {
      map.stop();
      holdCentre();
      map.addSource(MESH, source);
      map.setTerrain({ source: MESH, exaggeration: TERRAIN_EXAGGERATION });
      if (!active) return;
      if (!map.getTerrain()) { failed(); return; }
      map.on('idle', check);
      map.on('moveend', arm);
      map.on('style.load', restored);
      map.on('webglcontextlost', lost);
      map.easeTo({ pitch: map.getPitch() || PITCH, duration: 240 }, CAMERA);
    } catch { failed(); }
  };
  const toggle = () => {
    if (active || pending) { flat(); return; }
    if (!prepare) { raise(); return; }
    // The drape module can be cached while the first image still needs several tasks.
    const request = pending = new AbortController();
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-label', 'Cancel 3D');
    button.title = 'Cancel 3D';
    button.textContent = '…';
    map.on('movestart', cancel);
    map.on('webglcontextlost', cancel);
    const fail = () => { if (pending === request) failed(); };
    timeout = setTimeout(fail, 5000);
    void prepare(request.signal).then(() => {
      if (pending !== request) return;
      finish();
      raise();
      if (!active) request.abort();
    }, fail);
  };
  installOrbit(map, button, pad, signal, holdCentre);
  button.addEventListener('click', toggle, { signal });
  failures.set(map, failed);
  signal.addEventListener('abort', () => { failures.delete(map); flat(); }, { once: true });
  return flat;
}
