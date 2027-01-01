import type { Map } from 'maplibre-gl';
import { lonNear } from '../map/mercator';
import { moveToSpot, spotCameraTarget } from '../map/spot-camera';
import { agoText, JUST_NOW_MS } from '../../ui/age';
import { apart, fixOf, onScreen, type Fix, type FixStore } from './last-fix';

/** A fresh network fix: it refreshes the stored last known fix, which answers a tap at once. */
const COARSE: PositionOptions = { enableHighAccuracy: false, maximumAge: 0, timeout: 5_000 };
const PRECISE: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 10_000 };
/** A fix wider than `onScreen` allows (a desktop IP fix) waits up to this for the precise one. */
const COARSE_WAIT_MS = 3_000;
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
  /** Runs on `clear()` to drop companion location state (saved camera, recent places). */
  readonly onClear?: () => void;
  /** Runs after each jump with where it put the map's centre. */
  readonly onJump?: (at: { readonly lat: number; readonly lon: number }) => void;
}

interface LocationController {
  locate(): void;
  /**
   * Where the pilot is, for listing nearby launches: the last known fix at once, then the coarse request's fix when
   * their accuracy circles do not overlap; null when neither has one or location is denied.
   */
  position(answer: (fix: Fix | null) => void): void;
  /** Forget revoked fixes. Only returning pilots refresh an allowed fix in the background. */
  prime(refresh: boolean): void;
  /** Erases the stored fix and any companion saved location state, stopping in-flight lookups. */
  clear(): boolean;
  reset(): void;
  dispose(): void;
}

type Point = [number, number];

/** One tap's requests: in flight while a request or the coarse wait is pending. */
interface Attempt {
  readonly startedAt: number;
  pending: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** The best fix too wide to jump to at once. */
  held: Fix | null;
  /** True while `held` is still the stored fix rather than a fresh coarse answer. */
  heldFromStore: boolean;
  /** The stored fix currently shown on screen until a fresh fix replaces it. */
  storedShown: Fix | null;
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
    const zoom = Math.max(spotCameraTarget(map)?.zoom ?? map.getZoom(), JUMP_ZOOM);
    moveToSpot(map, { lat: at[1], lon: at[0], zoom });
    target = { point: at, zoom };
    pulse(at);
    options.onJump?.({ lat: at[1], lon: at[0] });
  };
  const cameraAtTarget = (): boolean => {
    if (!target) return false;
    const pending = spotCameraTarget(map);
    const center = pending?.center ?? map.getCenter();
    const zoom = pending?.zoom ?? map.getZoom();
    return Math.abs(zoom - target.zoom) < 1e-2 && Math.abs(lonNear(center.lng - target.point[0], 0)) < 1e-4 && Math.abs(center.lat - target.point[1]) < 1e-4;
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
  const lastKnownLabel = (fix: Fix): string => `Last known location · ${agoText(fix.atMs, now())}`;
  /** Every jump goes here, whatever set it off. A stored fix goes unnamed unless the device fails to correct it, as map apps do. */
  const jump = (a: Attempt, at: Point, stored: Fix | null = null): void => {
    a.jumped = true;
    a.storedShown = stored;
    if (a.timer !== null) { clearTimeout(a.timer); a.timer = null; }
    publish.busy(false); show('');
    present(at);
  };
  /** Once every request has answered: a held coarse fix jumps, or the attempt reports why it found nothing. */
  const settle = (a: Attempt): void => {
    if (a.pending > 0 || attempt !== a) return;
    if (!a.jumped && a.held) jump(a, pointOf(a.held), a.heldFromStore ? a.held : null);
    else if (!a.jumped) { publish.busy(false); show(a.error ? LOCATE_MESSAGES(a.error) : 'Location unavailable', a.error?.message ?? ''); }
    stop(a);
  };
  const live = (a: Attempt): boolean => attempt === a && !options.isAborted();

  const pointOf = (fix: Fix): Point => [fix.lon, fix.lat];
  /** Asks the device once and stores what it answers; a denial also erases the stored fix. */
  let generation = 0;
  const expired = (request: number) => request !== generation || options.isAborted();
  function ask(precise: boolean, success: PositionCallback, failure: PositionErrorCallback): void {
    const started = generation;
    navigator.geolocation.getCurrentPosition(position => {
      if (expired(started)) return;
      fixes.remember(fixOf(position));
      success(position);
    }, error => {
      if (expired(started)) return;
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
          a.storedShown = null;
          const moveCamera = cameraAtTarget() && target !== null && beyondRefine(target.point, at);
          if (moveCamera) present(at); else pulse(at);
        }
      } else if (!a.precise && !a.jumped) {
        if (onScreen(fix) || now() - a.startedAt >= COARSE_WAIT_MS) jump(a, at);
        else if (!a.held || a.heldFromStore || fix.accuracy < a.held.accuracy) { a.held = fix; a.heldFromStore = false; }
      }
      done();
    };
    const failure = (error: GeolocationPositionError): void => {
      if (!live(a)) return;
      if (error.code === 1) {
        const showingStore = a.storedShown !== null;
        stop(a);
        if (!a.jumped || showingStore) { publish.busy(false); show(LOCATE_MESSAGES(error), error.message); }
        return;
      }
      a.error = precise || !a.error ? error : a.error;
      if (precise && !a.jumped && a.held) jump(a, pointOf(a.held), a.heldFromStore ? a.held : null);
      // The stored fix stays on screen uncorrected: say so with its age.
      // A fix that read `just now` at the tap is as current as the label can say: it goes unnamed.
      if (precise && a.storedShown && a.startedAt - a.storedShown.atMs >= JUST_NOW_MS) show(lastKnownLabel(a.storedShown), error.message);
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
      else if (running.held) jump(running, pointOf(running.held), running.heldFromStore ? running.held : null);
      return;
    }
    const a: Attempt = { startedAt: now(), pending: 0, timer: null, held: null, heldFromStore: false, storedShown: null, jumped: false, precise: false, error: null };
    attempt = a;
    const stored = fixes.last();
    if (stored && onScreen(stored)) {
      jump(a, pointOf(stored), stored);
      request(a, true);
    } else {
      // A wide stored fix stands in as the coarse answer until a better one comes.
      a.held = stored;
      a.heldFromStore = stored !== null;
      publish.busy(true); show('Locating…');
      a.timer = setTimeout(() => {
        a.timer = null;
        if (!live(a)) return;
        if (!a.jumped && a.held) jump(a, pointOf(a.held), a.heldFromStore ? a.held : null);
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
    position(answer) {
      const stored = fixes.last();
      // The stored fix answers at once; the request still runs, to refresh it.
      let given = stored && onScreen(stored) ? stored : null;
      if (given) answer(given);
      const fresh = (fix: Fix): void => { if (!given || apart(fix, given)) { given = fix; answer(fix); } };
      // A denial takes back what was given; a timeout leaves it, or else answers the fix stored by then.
      const failed = (error: GeolocationPositionError): void => { if (error.code === 1) answer(null); else if (!given) answer(fixes.last()); };
      try { askCoarse(position => fresh(fixOf(position)), failed); } catch { if (!given) answer(fixes.last()); }
    },
    prime(refresh) {
      if (!navigator.geolocation || !navigator.permissions) return;
      const started = generation;
      navigator.permissions.query({ name: 'geolocation' }).then(status => {
        if (expired(started)) return;
        // Once location is no longer allowed, the stored fix goes too: no jump before the browser asks.
        if (status.state !== 'granted') fixes.forget();
        if (!refresh || status.state !== 'granted' || coarseWaiting) return;
        askCoarse(() => {}, () => {});
      }).catch(() => { /* no permission state: the first tap asks */ });
    },
    clear() { ++generation; forget(); const erased = fixes.forget(); publish.busy(false); show(''); options.onClear?.(); return erased; },
    reset() { forget(); publish.busy(false); show(''); },
    dispose() { ++generation; forget(); }
  };
}
