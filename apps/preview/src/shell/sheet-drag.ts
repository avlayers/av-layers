/**
 * Unified elastic vertical sheet drag controller (#1021).
 * Shared by Place sheet, Route sheet, and bottom-anchored modal sheets (Layers, Key, Settings, Help).
 * Tracks the pointer 1:1 with `translate3d`, applies rubber-band damping past end detents,
 * resolves flicks vs slow drags, and hands off scrolled-to-top touch drags without fighting native scroll.
 */
import { suppressNextClick } from '../app/dismiss-stack';
import { prefersReducedMotion } from '../platform/layout';
import {
  FLICK_VELOCITY,
  GHOST_CLICK_MS,
  MODAL_CLOSE_PX,
  PLACE_CLOSE_PX,
  RUBBER_BAND,
  SETTLE_MS,
  SLOP_PX,
  VELOCITY_ALPHA,
  VELOCITY_STALE_MS
} from './gesture-tokens';

interface SheetDragOptions {
  /** Selectors inside `sheet` that start a vertical drag (grips, headers). */
  readonly handleSelector: string;
  /** Optional scroll container whose `scrollTop <= 0` gates downward pull-to-dismiss/collapse. */
  readonly scrollSelector?: string;
  /** Return false when dragging is disabled (e.g. top-anchored `data-rail` or floating desktop card). */
  readonly enabled?: () => boolean;
  /** Whether the sheet can step upward from its current state. */
  readonly canStepUp: () => boolean;
  /** Whether the sheet can step downward (to a lower detent, ribbon fold, or dismiss). */
  readonly canStepDown: () => boolean;
  /** Raw downward distance (px) required when `requiresDeepPull` is true (e.g. closing Place from glance). */
  readonly deepPullPx?: number;
  /** True when the downward action is destructive (closing the place) so short flicks never trigger it. */
  readonly requiresDeepPull?: () => boolean;
  /** Far drag threshold (px) for 2-step jumps (Route sheet). */
  readonly farPx?: number;
  /** Optional callback receiving drag progress 0..1 when pulling down (used to fade modal scrims). */
  readonly onProgress?: (progress: number) => void;
  /** Called on release when stepping up or down (`steps` is 1 or 2). */
  readonly onStep: (direction: 'up' | 'down', steps: 1 | 2) => void;
}

interface ActiveDrag {
  readonly id: number;
  readonly x0: number;
  readonly y0: number;
  lastY: number;
  lastT: number;
  v: number;
  locked: 'v' | 'h' | null;
  readonly fromScroll: boolean;
  dy: number;
}

export function attachSheetDrag(sheet: HTMLElement, options: SheetDragOptions): () => void {
  const doc = sheet.ownerDocument, win = doc.defaultView ?? window;
  let drag: ActiveDrag | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  const clearSettle = () => {
    clearTimeout(settleTimer);
    settleTimer = undefined;
  };

  const resetTransform = (animate: boolean) => {
    clearSettle();
    sheet.removeAttribute('data-dragging');
    const reduced = prefersReducedMotion(win);
    if (animate && !reduced) {
      sheet.style.transition = `transform ${SETTLE_MS}ms cubic-bezier(.22, 1, .36, 1)`;
      sheet.style.transform = 'translate3d(0, 0, 0)';
      options.onProgress?.(0);
      settleTimer = setTimeout(() => {
        sheet.style.transition = '';
        sheet.style.transform = '';
      }, SETTLE_MS + 20);
    } else {
      sheet.style.transition = '';
      sheet.style.transform = '';
      options.onProgress?.(0);
    }
  };

  const damp = (rawDy: number): number => {
    const up = rawDy < 0;
    const canMove = up ? options.canStepUp() : options.canStepDown();
    const deepClose = !up && (options.requiresDeepPull?.() ?? false);
    if (!canMove) return rawDy * RUBBER_BAND;
    if (deepClose) return rawDy * (0.45 + 0.1 * Math.min(1, Math.abs(rawDy) / 160));
    return rawDy;
  };

  const canStartAt = (target: EventTarget | null): { ok: boolean; fromScroll: boolean } => {
    const El = doc.defaultView?.Element ?? Element;
    if (!(target instanceof El) || (options.enabled && !options.enabled())) return { ok: false, fromScroll: false };
    // Never steal presses from horizontal scrubbers, range inputs, or thumb-switch pill groups.
    if (target.closest('input[type="range"], .pw-track, .wg-views, .day-views')) return { ok: false, fromScroll: false };
    if (target.closest(options.handleSelector)) return { ok: true, fromScroll: false };
    if (options.scrollSelector) {
      const scroller = target.closest<HTMLElement>(options.scrollSelector);
      if (scroller && sheet.contains(scroller) && scroller.scrollTop <= 1) return { ok: true, fromScroll: true };
    }
    return { ok: false, fromScroll: false };
  };

  const onDown = (event: PointerEvent) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    const start = canStartAt(event.target);
    if (!start.ok) return;
    clearSettle();
    drag = {
      id: event.pointerId,
      x0: event.clientX || 0, y0: event.clientY || 0,
      lastY: event.clientY || 0, lastT: event.timeStamp, v: 0,
      locked: null, fromScroll: start.fromScroll, dy: 0
    };
  };

  const onMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = (event.clientX || 0) - drag.x0, dy = (event.clientY || 0) - drag.y0;
    if (!drag.locked) {
      if (Math.hypot(dx, dy) < SLOP_PX) return;
      if (Math.abs(dx) > Math.abs(dy)) { drag = null; return; }
      if (drag.fromScroll && dy < 0) { drag = null; return; }
      drag.locked = 'v';
      sheet.setAttribute('data-dragging', '');
      sheet.style.transition = 'none';
      try { sheet.setPointerCapture(drag.id); } catch { /* capture optional */ }
    }
    const dt = Math.max(1, event.timeStamp - drag.lastT);
    drag.v = (1 - VELOCITY_ALPHA) * drag.v + VELOCITY_ALPHA * (((event.clientY || 0) - drag.lastY) / dt);
    drag.lastY = event.clientY || 0;
    drag.lastT = event.timeStamp;
    drag.dy = dy;
    sheet.style.transform = `translate3d(0, ${damp(dy).toFixed(1)}px, 0)`;
    if (dy > 0 && options.onProgress) {
      const denom = options.deepPullPx ?? MODAL_CLOSE_PX;
      options.onProgress(Math.max(0, Math.min(1, dy / (denom * 1.6))));
    } else if (options.onProgress) {
      options.onProgress(0);
    }
  };

  const onTouchMove = (event: TouchEvent) => {
    if (!drag || drag.locked === 'h' || event.touches.length !== 1) return;
    const t = event.touches[0]!;
    const dx = t.clientX - drag.x0, dy = t.clientY - drag.y0;
    if (drag.locked === 'v' || (Math.abs(dy) >= SLOP_PX && Math.abs(dy) > Math.abs(dx) && (!drag.fromScroll || dy > 0))) {
      if (event.cancelable) event.preventDefault();
    }
  };

  const finish = (event: PointerEvent, cancelled: boolean) => {
    const active = drag;
    if (!active || event.pointerId !== active.id) return;
    drag = null;
    try { sheet.releasePointerCapture(active.id); } catch { /* already released */ }

    if (active.locked !== 'v') return;

    // Drop trailing synthetic click after any locked vertical drag (mouse, pen, or touch) so grip/header buttons never re-toggle on release.
    suppressNextClick(GHOST_CLICK_MS);
    const swallow = (ev: Event) => { ev.preventDefault(); ev.stopPropagation(); };
    doc.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => doc.removeEventListener('click', swallow, true), GHOST_CLICK_MS);
    if (cancelled) { resetTransform(true); return; }

    const stale = event.timeStamp - active.lastT > VELOCITY_STALE_MS;
    const v = stale ? 0 : active.v;
    const dy = active.dy;
    const absDy = Math.abs(dy);
    const far: 1 | 2 = options.farPx && absDy >= options.farPx ? 2 : 1;

    if (dy < 0 && options.canStepUp()) {
      const flick = v <= -FLICK_VELOCITY && absDy >= 16;
      if (flick || absDy >= 52) {
        resetTransform(true);
        options.onStep('up', far);
        return;
      }
    } else if (dy > 0 && options.canStepDown()) {
      const deepClose = options.requiresDeepPull?.() ?? false;
      const threshold = deepClose ? (options.deepPullPx ?? PLACE_CLOSE_PX) : 52;
      const flick = !deepClose && v >= FLICK_VELOCITY && absDy >= 20;
      if (flick || absDy >= threshold) {
        resetTransform(true);
        options.onStep('down', far);
        return;
      }
    }
    resetTransform(true);
  };

  const onUp = (event: PointerEvent) => finish(event, false);
  const onCancel = (event: PointerEvent) => finish(event, true);
  const onLostCapture = (event: PointerEvent) => { if (event.target === sheet) finish(event, true); };

  sheet.addEventListener('pointerdown', onDown);
  sheet.addEventListener('pointermove', onMove);
  sheet.addEventListener('pointerup', onUp);
  sheet.addEventListener('pointercancel', onCancel);
  sheet.addEventListener('lostpointercapture', onLostCapture);
  sheet.addEventListener('touchmove', onTouchMove, { passive: false });
  return () => {
    clearSettle();
    sheet.removeEventListener('pointerdown', onDown);
    sheet.removeEventListener('pointermove', onMove);
    sheet.removeEventListener('pointerup', onUp);
    sheet.removeEventListener('pointercancel', onCancel);
    sheet.removeEventListener('lostpointercapture', onLostCapture);
    sheet.removeEventListener('touchmove', onTouchMove);
    sheet.removeAttribute('data-dragging');
    sheet.style.transition = '';
    sheet.style.transform = '';
    options.onProgress?.(0);
  };
}
