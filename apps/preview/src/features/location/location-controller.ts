import type { Map } from 'maplibre-gl';
import { lonNear } from '../map/mercator';
import { FIX_TTL_MS, fixOf, spreadM, type Fix, type FixStore } from './last-fix';

const COARSE: PositionOptions = { enableHighAccuracy: false, maximumAge: FIX_TTL_MS, timeout: 5_000 };
const PRECISE: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 };
/** A fix whose `spreadM` is within this lands on screen at the jump zoom; a wider one (a desktop IP fix, a stale one) waits up to `COARSE_WAIT_MS` for the precise one. */
const COARSE_ACCURACY_M = 10_000, COARSE_WAIT_MS = 3_000;
/** A precise fix moves the camera again only beyond this share of the map's shorter side. */
const REFINE_SHARE = 0.15;
const JUMP_ZOOM = 10, PULSE_MS = 2_000;

interface LocationControllerOptions {
  readonly map: Map;
  readonly publish: { message(message: string): void; detail(detail: string): void; busy(busy: boolean): void };
  readonly isAborted: () => boolean;
  readonly isMapFailed: () => boolean;
  readonly fixes: FixStore;
  readonly now?: () => number;
}

interface LocationController {
  locate(): void;
  /** Where the pilot is, for listing nearby launches: a tight stored fix at once, else one coarse request; null when none comes. */
  position(): Promise<Fix | null>;
  /** Fills the fix store in the background when location is already allowed, so the first tap jumps at once. */
  prime(): void;
  reset(): void;
  dispose(): void;
}

type Point = [number, number];

/** One tap's requests: in flight while a request or the coarse wait is pending. */
interface Attempt {
  readonly startedAt: number;
  pending: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** The best fix too wide or stale to jump to at once. */
  held: Fix | null;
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
  const { map, publish, fixes, now = Date.now } = options;
  let attempt: Attempt | null = null;
  /** Everyone waiting on the one coarse request in flight: a tap, the search or the background prime. */
  let coarseWaiting: Array<[PositionCallback, PositionErrorCallback]> | null = null;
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
    if (!a.jumped && a.held) jump(a, pointOf(a.held));
    else if (!a.jumped) { publish.busy(false); show(a.error ? LOCATE_MESSAGES(a.error) : 'Location unavailable', a.error?.message ?? ''); }
    stop(a);
  };
  const live = (a: Attempt): boolean => attempt === a && !options.isAborted();

  const tight = (fix: Fix): boolean => spreadM(fix, now()) <= COARSE_ACCURACY_M;
  const pointOf = (fix: Fix): Point => [fix.lon, fix.lat];
  /** Asks the device once and stores what it answers; a denial also erases the stored fix. */
  function ask(precise: boolean, success: PositionCallback, failure: PositionErrorCallback): void {
    navigator.geolocation.getCurrentPosition(position => { fixes.remember(fixOf(position)); success(position); }, error => {
      if (error.code === 1) fixes.forget();
      failure(error);
    }, precise ? PRECISE : COARSE);
  }
  function askCoarse(success: PositionCallback, failure: PositionErrorCallback): void {
    if (coarseWaiting) { coarseWaiting.push([success, failure]); return; }
    const waiting: Array<[PositionCallback, PositionErrorCallback]> = coarseWaiting = [[success, failure]];
    const answer = (each: (pair: [PositionCallback, PositionErrorCallback]) => void): void => {
      if (coarseWaiting === waiting) coarseWaiting = null;
      waiting.splice(0).forEach(each);
    };
    try { ask(false, position => answer(([ok]) => ok(position)), error => answer(([, fail]) => fail(error))); }
    catch (error) { coarseWaiting = null; throw error; }
  }

  function request(a: Attempt, precise: boolean): void {
    a.pending++;
    const done = (): void => { a.pending--; settle(a); };
    const success = (position: GeolocationPosition): void => {
      if (!live(a)) return;
      const fix = fixOf(position), at = pointOf(fix);
      if (precise) {
        a.precise = true;
        if (!a.jumped) jump(a, at);
        else {
          const moveCamera = cameraAtTarget() && target !== null && beyondRefine(target.point, at);
          if (moveCamera) present(at); else pulse(at);
        }
      } else if (!a.precise && !a.jumped) {
        if (tight(fix) || now() - a.startedAt >= COARSE_WAIT_MS) jump(a, at);
        else if (!a.held || spreadM(fix, now()) < spreadM(a.held, now())) a.held = fix;
      }
      done();
    };
    const failure = (error: GeolocationPositionError): void => {
      if (!live(a)) return;
      if (error.code === 1) {
        stop(a);
        if (!a.jumped) { publish.busy(false); show(LOCATE_MESSAGES(error), error.message); }
        return;
      }
      a.error = precise || !a.error ? error : a.error;
      if (precise && !a.jumped && a.held) jump(a, pointOf(a.held));
      done();
    };
    try {
      if (precise) ask(true, success, failure); else askCoarse(success, failure);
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
      else if (running.held) jump(running, pointOf(running.held));
      return;
    }
    const a: Attempt = { startedAt: now(), pending: 0, timer: null, held: null, jumped: false, precise: false, error: null };
    attempt = a;
    const stored = fixes.recent();
    if (stored && tight(stored)) {
      jump(a, pointOf(stored));
      request(a, true);
    } else {
      // A stored fix too stale or wide to trust at once stands in as the coarse answer until a better one comes.
      a.held = stored;
      publish.busy(true); show('Locating…');
      a.timer = setTimeout(() => {
        a.timer = null;
        if (!live(a)) return;
        if (!a.jumped && a.held) jump(a, pointOf(a.held));
      }, COARSE_WAIT_MS);
      request(a, false);
      request(a, true);
    }
    if (a.pending === 0 && attempt === a) settle(a);
  }

  const forget = (): void => {
    if (attempt) stop(attempt);
    clearMarker(); target = null;
    // A request the page outlived may never answer: its waiters give up now.
    const waiting = coarseWaiting ?? [];
    coarseWaiting = null;
    waiting.splice(0).forEach(([, fail]) => fail({ code: 3, message: '' } as GeolocationPositionError));
  };
  return {
    locate,
    position() {
      const stored = fixes.recent();
      if (stored && tight(stored)) return Promise.resolve(stored);
      return new Promise(resolve => {
        try { askCoarse(position => resolve(fixOf(position)), () => resolve(null)); } catch { resolve(null); }
      });
    },
    prime() {
      if (!navigator.geolocation || !navigator.permissions) return;
      navigator.permissions.query({ name: 'geolocation' }).then(status => {
        // Once location is no longer allowed, the stored fix goes too: no jump before the browser asks.
        if (status.state !== 'granted') fixes.forget();
        const stored = fixes.recent();
        if (status.state !== 'granted' || (stored && tight(stored)) || coarseWaiting || options.isAborted()) return;
        askCoarse(() => {}, () => {});
      }).catch(() => { /* no permission state: the first tap asks */ });
    },
    reset() { forget(); publish.busy(false); show(''); },
    dispose: forget
  };
}
