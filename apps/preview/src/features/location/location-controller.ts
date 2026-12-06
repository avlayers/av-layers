import type { Map } from 'maplibre-gl';
import { lonNear } from '../map/mercator';

/** A fix this young jumps at once on the next tap. */
const FIX_TTL_MS = 120_000;
const COARSE: PositionOptions = { enableHighAccuracy: false, maximumAge: FIX_TTL_MS, timeout: 5_000 };
const PRECISE: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 };
/** A coarse fix within this lands on screen at the jump zoom; a wider one (a desktop IP fix) waits up to `COARSE_WAIT_MS` for the precise one. */
const COARSE_ACCURACY_M = 10_000, COARSE_WAIT_MS = 3_000;
/** A precise fix moves the camera again only beyond this share of the map's shorter side. */
const REFINE_SHARE = 0.15;
const JUMP_ZOOM = 10, PULSE_MS = 2_000;

interface LocationControllerOptions {
  readonly map: Map;
  readonly publish: { message(message: string): void; detail(detail: string): void; busy(busy: boolean): void };
  readonly isAborted: () => boolean;
  readonly isMapFailed: () => boolean;
  readonly now?: () => number;
}

interface LocationController {
  locate(): void;
  reset(): void;
  dispose(): void;
}

type Point = [number, number];

/** One tap's requests: in flight while a request or the coarse wait is pending. */
interface Attempt {
  readonly startedAt: number;
  pending: number;
  timer: ReturnType<typeof setTimeout> | null;
  held: Point | null;
  jumped: boolean;
  precise: boolean;
  error: GeolocationPositionError | null;
}

const LOCATE_MESSAGES = (error: GeolocationPositionError): string =>
  error.code === 1 ? 'Location permission denied' : error.code === 3 ? 'Location timed out' : 'Location unavailable';

/**
 * Geolocation, map centering and the transient located marker. A tap asks for a coarse and a precise fix at once:
 * the first usable one jumps, and the precise one moves the camera again only for a correction the pilot would see.
 */
export function createLocationController(options: LocationControllerOptions): LocationController {
  const { map, publish, now = Date.now } = options;
  let attempt: Attempt | null = null, cachedFix: { point: Point; atMs: number } | null = null;
  /** Where the last jump put the camera. */
  let target: { point: Point; zoom: number } | null = null;
  let marker: HTMLElement | null = null, markerAt: Point | null = null, pulseTimer: ReturnType<typeof setTimeout> | null = null;

  const positionMarker = (): void => {
    if (!marker || !markerAt) return;
    const projected = map.project([lonNear(markerAt[0], map.getCenter().lng), markerAt[1]]);
    marker.style.transform = `translate3d(${projected.x}px, ${projected.y}px, 0) translate(-50%, -50%)`;
  };
  const clearMarker = (): void => {
    if (pulseTimer !== null) clearTimeout(pulseTimer);
    pulseTimer = null;
    map.off('move', positionMarker);
    marker?.remove();
    marker = markerAt = null;
  };
  const pulse = (at: Point): void => {
    clearMarker();
    const dot = Object.assign(document.createElement('div'), { className: 'location-pulse' });
    dot.setAttribute('aria-hidden', 'true');
    marker = dot; markerAt = at;
    map.getContainer().append(dot);
    positionMarker(); map.on('move', positionMarker);
    pulseTimer = setTimeout(clearMarker, PULSE_MS);
  };
  const show = (message: string, detail = ''): void => { publish.message(message); publish.detail(detail); };
  const present = (at: Point): void => {
    map.jumpTo({ center: at, zoom: Math.max(map.getZoom(), JUMP_ZOOM) });
    target = { point: at, zoom: map.getZoom() };
    pulse(at);
  };
  const cameraAtTarget = (): boolean => {
    if (!target) return false;
    const center = map.getCenter();
    return Math.abs(map.getZoom() - target.zoom) < 1e-2 && Math.abs(center.lng - target.point[0]) < 1e-4 && Math.abs(center.lat - target.point[1]) < 1e-4;
  };
  const beyondRefine = (from: Point, to: Point): boolean => {
    const a = map.project(from), b = map.project(to), canvas = map.getContainer();
    return Math.hypot(a.x - b.x, a.y - b.y) > REFINE_SHARE * Math.min(canvas.clientWidth, canvas.clientHeight);
  };

  const stop = (a: Attempt): void => {
    if (a.timer !== null) clearTimeout(a.timer);
    a.timer = null;
    if (attempt === a) attempt = null;
  };
  /** Every jump goes here, whatever set it off. */
  const jump = (a: Attempt, at: Point): void => {
    a.jumped = true;
    if (a.timer !== null) { clearTimeout(a.timer); a.timer = null; }
    publish.busy(false); show('');
    present(at);
  };
  /** Once every request has answered: a held coarse fix jumps, or the attempt reports why it found nothing. */
  const settle = (a: Attempt): void => {
    if (a.pending > 0 || attempt !== a) return;
    if (!a.jumped && a.held) jump(a, a.held);
    else if (!a.jumped) { publish.busy(false); show(a.error ? LOCATE_MESSAGES(a.error) : 'Location unavailable', a.error?.message ?? ''); }
    stop(a);
  };
  const live = (a: Attempt): boolean => attempt === a && !options.isAborted();

  function request(a: Attempt, precise: boolean): void {
    a.pending++;
    const done = (): void => { a.pending--; settle(a); };
    try {
      navigator.geolocation.getCurrentPosition(position => {
        if (!live(a)) return;
        const at: Point = [position.coords.longitude, position.coords.latitude];
        if (precise) {
          a.precise = true;
          cachedFix = { point: at, atMs: position.timestamp };
          if (!a.jumped) jump(a, at);
          else {
            const moveCamera = cameraAtTarget() && target !== null && beyondRefine(target.point, at);
            if (moveCamera) present(at); else pulse(at);
          }
        } else if (!a.precise) {
          cachedFix = { point: at, atMs: position.timestamp };
          if (!a.jumped && (position.coords.accuracy <= COARSE_ACCURACY_M || now() - a.startedAt >= COARSE_WAIT_MS)) jump(a, at);
          else if (!a.jumped) a.held = at;
        }
        done();
      }, error => {
        if (!live(a)) return;
        if (error.code === 1) {
          stop(a);
          if (!a.jumped) { publish.busy(false); show(LOCATE_MESSAGES(error), error.message); }
          return;
        }
        a.error = precise || !a.error ? error : a.error;
        if (precise && !a.jumped && a.held) jump(a, a.held);
        done();
      }, precise ? PRECISE : COARSE);
    } catch {
      a.pending--;
    }
  }

  function locate(): void {
    if (options.isMapFailed()) return;
    if (!navigator.geolocation) { show('Location unavailable'); return; }
    const running = attempt;
    if (running) {
      if (running.jumped && target) present(target.point);
      else if (running.held) jump(running, running.held);
      return;
    }
    const a: Attempt = { startedAt: now(), pending: 0, timer: null, held: null, jumped: false, precise: false, error: null };
    attempt = a;
    const warm = cachedFix && now() - cachedFix.atMs < FIX_TTL_MS ? cachedFix.point : null;
    if (warm) {
      jump(a, warm);
      request(a, true);
    } else {
      publish.busy(true); show('Locating…');
      a.timer = setTimeout(() => {
        a.timer = null;
        if (!live(a)) return;
        if (!a.jumped && a.held) jump(a, a.held);
      }, COARSE_WAIT_MS);
      request(a, false);
      request(a, true);
    }
    if (a.pending === 0 && attempt === a) settle(a);
  }

  const forget = (): void => {
    if (attempt) stop(attempt);
    clearMarker(); cachedFix = null; target = null;
  };
  return {
    locate,
    reset() { forget(); publish.busy(false); show(''); },
    dispose: forget
  };
}
