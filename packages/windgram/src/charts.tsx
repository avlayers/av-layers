// Mounts the Windgram or the Sounding of @av/charts in an element of the page: the values line above it, and pointer, touch and keyboard.

import { render } from 'preact';
import { perObject } from '@av/air/cache';
import { clamp } from '@av/air/math';
import { AirValues, cameraAt, climbText, EDGE, GUTTER, heightText, hourRow, scaleOf, SCALE_H, sky, sounding, touchedAt, type Shown } from '@av/charts';
import { dayOf, heldTo, hourOf, isInDay, nearestHour, noonOf } from '@av/feed';
import type { Hits } from '@av/sky/svg';
import { heights } from '@av/tokens';
import { Svg } from '@av/ui';
import type { ChartView } from './view.ts';
import '@av/charts/tokens.css';
import '@av/sky/sky.css';
import '@av/ui/signs.css';
import '@av/charts/charts.css';
import './styles/windgram-panel.css';
import './styles/windgram-charts.css';

/** The place of the values in the charts of a point: the Windgram and the Sounding share it. */
export interface Cursor {
  /** Metres above the sea; null for the launch or the ground of the point. */
  z: number | null;
  /** Heights count from the launch, else from the sea. */
  above: boolean;
}

interface ChartFrame {
  readonly view: ChartView;
  /** The selected hour. Null before one is known. */
  readonly t: number | null;
  readonly shown: Shown;
  readonly w: number;
  /** With the values line and the hours. */
  readonly h: number;
  readonly dark: boolean;
  /** The name of a day for its button: `Sat 21, best day`. */
  dayLabel?(day: number): string;
}

interface ChartActions {
  /** Selects the hour `t`. */
  pick(t: number): void;
  step(delta: -1 | 1): void;
  openDay?(day: number): void;
  /** One day in place of three. */
  showDays?(): void;
  /** The cursor has moved or counts from elsewhere, so every chart of the point draws again. */
  moved(): void;
  /** The scale was tapped: heights now count from the launch (`true`) or the sea. */
  above?(above: boolean): void;
}

export interface MountedChart {
  draw(frame: ChartFrame): void;
  dispose(): void;
}

/** A finger or a pressed mouse turns from a tap into a drag here, px. */
const DRAG_PX = 6;
/** Fingers spread or pinched by these factors change the days. */
const SPREAD = 1.42, PINCH = 0.68, MIN_SPAN_PX = 24;
/** Metres for an arrow key. */
const STEP_M = 100;

type Kind = 'windgram' | 'sounding';
/** An hour and a height in a chart. */
interface Position { readonly t: number; readonly z: number | null }

const drawnHeight = (kind: Kind, { h, shown }: ChartFrame) => h - heights.values - (kind === 'windgram' && shown.span === 1 ? SCALE_H : 0);
const isDrawn = ({ view, shown }: ChartFrame, t: number) =>
  dayOf(t) >= shown.from && dayOf(t) < shown.from + shown.span && isInDay(view.hours, hourOf(t));
const cameraOf = perObject(({ view, shown, w }: ChartFrame) => cameraAt(view, { open: 1, shown, w, day: shown.from, hour: 0 }));

function Chart({ kind, frame, t, z, pointed, note, openDay }: {
  readonly kind: Kind; readonly frame: ChartFrame; readonly t: number; readonly z: number;
  readonly pointed: Position | null; readonly note: string | null; readonly openDay: ChartActions['openDay'];
}) {
  const { view, shown, w, dayLabel } = frame, h = drawnHeight(kind, frame);
  const at = { t: pointed?.t ?? t, z: pointed?.z ?? z };
  const isWindgram = kind === 'windgram', isOneDay = shown.span === 1;
  const hits: Hits = [];
  const size = { t, z, w, h, hits };
  const art = isWindgram ? sky(view, { ...size, open: 1, shown, change: null }) : { still: sounding(view, size), now: null };
  const camera = isWindgram && !isOneDay && cameraOf(frame);
  return <>
    <div class="values">
      <div>
        {note ? <b>{note}</b> : <>
          {(pointed || (isWindgram && !isDrawn(frame, t))) && <time>{view.clockText(at.t)}</time>}
          <AirValues reader={view} day={view.dayWith(at.t)} hour={hourOf(at.t)} z={at.z} ground={at.z === view.spot.alt ? view.launchWind(at.t) : undefined} />
        </>}
      </div>
      {view.isAirspaceUnknown && <em>Airspace ?</em>}
    </div>
    <div class="wg-drawing">
      <Svg of={art.still} hits={hits} />
      {art.now && <Svg of={art.now} />}
      {isWindgram && isOneDay && <Svg of={hourRow(view.hours, isDrawn(frame, t) ? hourOf(t) : null, w)} />}
      {camera && view.days.filter(day => day >= shown.from && day < shown.from + shown.span).map(day =>
        <button key={day} type="button" class="wg-day" aria-label={dayLabel?.(day) ?? view.dayText(day)} style={{ left: `${camera.leftOf(day)}px`, width: `${camera.wide}px` }}
          onClick={event => {
            // The button goes with its day.
            event.currentTarget.closest<HTMLElement>('[role=group]')?.focus({ preventScroll: true });
            openDay?.(day);
          }} />)}
    </div>
  </>;
}

/** `statusNow` is the live region that reads the values line out, while this chart is the one that does. */
export function mountChart(kind: Kind, host: HTMLElement, statusNow: () => HTMLElement | null, cursor: Cursor, actions: ChartActions): MountedChart {
  let frame: ChartFrame | null = null;
  /** What arrived during a drag. The scale of heights must not move under a finger. */
  let waiting: ChartFrame | null = null;
  let pointed: Position | null = null, note: string | null = null;
  let drag: { readonly id: number; readonly x: number; readonly y: number; readonly pans: boolean; readonly hit: SVGElement | null; readonly taps: number; moved: boolean } | null = null;
  /** The position of each finger across, px. */
  const touches = new Map<number, number>();
  const edges = (): readonly [left: number, right: number] => [Math.min(...touches.values()), Math.max(...touches.values())];
  let span: number | null = null;
  const listeners = new AbortController(), { signal } = listeners;
  const isWindgram = kind === 'windgram';

  host.tabIndex = 0;
  host.role = 'group';
  host.ariaLabel = isWindgram ? 'Windgram' : 'Sounding';
  host.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Home End Escape');

  const timeIn = ({ t, shown, view }: ChartFrame) => t ?? view.snap(noonOf(shown.from));
  const paint = () => {
    if (!frame) return;
    host.dataset.look = frame.dark ? 'dark' : 'light';
    const focused = host.ownerDocument.activeElement as SVGElement | null;
    const keepFocus = focused?.hasAttribute('data-act') && host.contains(focused);
    render(<Chart kind={kind} frame={frame} t={timeIn(frame)} z={cursor.z ?? frame.view.spot.alt} pointed={pointed} note={note} openDay={actions.openDay} />, host);
    if (focused && keepFocus && focused !== host.ownerDocument.activeElement) {
      (focused.isConnected ? focused : host).focus({ preventScroll: true });
    }
    const status = statusNow();
    if (!status || pointed || drag?.moved) return;
    const t = timeIn(frame), values = [...host.querySelectorAll('.values > div > *, .values > em')].map(part => part.textContent!.replace(/\s+/g, ' ').trim());
    const { view } = frame, facts = view.factsAt(t), { climb: unit, height } = view.format.units;
    const lift = facts?.top == null || !facts.climb ? [] : [`Top of lift ${heightText(view, facts.top, facts.hour)} ${height}, climb ${climbText(view.format, facts.climb, facts.hour)} ${unit}`];
    const said = [`${view.dayText(dayOf(t)).replace('★ ', '')} ${view.clockText(t)}`, ...lift, ...values].join(', ');
    if (status.textContent !== said) status.textContent = said;
  };

  const positionOf = (event: MouseEvent): Position | null => {
    const drawing = host.querySelector('.wg-drawing');
    if (!frame || !drawing) return null;
    const { view, shown, w } = frame, h = drawnHeight(kind, frame), box = drawing.getBoundingClientRect();
    const scale = box.width > 0 ? w / box.width : 1, x = (event.clientX - box.left) * scale, y = (event.clientY - box.top) * scale;
    const z = y <= h ? touchedAt(view, clamp(y, 0, h), h) : null;
    if (!isWindgram) return { t: timeIn(frame), z };
    const { day, hour } = cameraOf(frame).whenAt(clamp(x, GUTTER, w - EDGE));
    return { t: view.snap(clamp(day, shown.from, shown.from + shown.span - 1) * 24 + heldTo(view.hours, nearestHour(hour))), z };
  };
  const pick = (event: MouseEvent) => {
    const at = positionOf(event);
    if (!at) return;
    pointed = null;
    note = null;
    if (at.z !== null && at.z !== cursor.z) { cursor.z = at.z; actions.moved(); }
    if (isWindgram && frame && at.t !== frame.t) actions.pick(at.t);
    paint();
  };
  const capture = (id: number) => { try { host.setPointerCapture(id); } catch { /* the pointer has gone */ } };
  const press = (hit: SVGElement) => {
    const { act, hold } = hit.dataset;
    if (act === 'above') {
      cursor.above = !cursor.above;
      actions.above?.(cursor.above);
      actions.moved();
    } else if (act?.startsWith('zone:')) {
      note = hold ?? null;
      paint();
    }
  };
  // A captured pointer sends its trailing click and dblclick to the host. Only two chart taps can open a day.
  let chartTaps = 0;
  const release = () => {
    const moved = drag?.moved;
    drag = null;
    if (waiting) { frame = waiting; waiting = null; }
    if (moved) paint();
  };
  const dayAt = (event: MouseEvent) => dayOf(positionOf(event)?.t ?? noonOf(frame!.shown.from));
  /** Whether the event has become a change of the days. */
  const pinch = (event: PointerEvent): boolean => {
    if (span === null || touches.size !== 2 || !frame) return false;
    const [left, right] = edges(), now = right - left;
    if (frame.shown.span > 1 ? now <= span * SPREAD : now >= span * PINCH) return false;
    span = null;
    if (frame.shown.span > 1) actions.openDay?.(dayAt(new MouseEvent('pinch', { clientX: (left + right) / 2, clientY: event.clientY })));
    else actions.showDays?.();
    return true;
  };

  host.addEventListener('pointerdown', event => {
    const taps = chartTaps;
    chartTaps = 0;
    if (event.pointerType === 'touch') {
      // The first finger of a touch: one that lifted elsewhere is gone.
      if (event.isPrimary) touches.clear();
      touches.set(event.pointerId, event.clientX);
      if (touches.size === 2) {
        const [left, right] = edges();
        span = Math.max(MIN_SPAN_PX, right - left);
        // A new day replaces the drawing under the fingers, and with it their target.
        for (const id of touches.keys()) capture(id);
        if (drag) release();
        return;
      }
    }
    const target = event.target as Element, drawing = target.closest('.wg-drawing');
    if (event.isPrimary === false || event.button !== 0 || !drawing || target.closest('.wg-day')) return;
    const pans = event.pointerType === 'touch' && !target.closest('[data-grip]') && getComputedStyle(drawing).touchAction.includes('pan-y');
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, pans, taps, hit: target.closest<SVGElement>('[data-act]'), moved: false };
    capture(event.pointerId);
  }, { signal });
  host.addEventListener('pointermove', event => {
    if (touches.has(event.pointerId)) {
      touches.set(event.pointerId, event.clientX);
      if (pinch(event) || touches.size > 1) return;
    }
    if (drag?.id === event.pointerId) {
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) <= DRAG_PX) return;
        // The page scrolls with a finger that moves up or down.
        if (drag.pans && (!isWindgram || Math.abs(dy) > Math.abs(dx))) { drag = null; return; }
        drag.moved = true;
      }
      pick(event);
      return;
    }
    // The name of an airspace stays while the mouse is on its chip.
    if (event.pointerType !== 'mouse' || (note && (event.target as Element).closest('[data-act^="zone:"]'))) return;
    const at = (event.target as Element).closest('.wg-drawing') ? positionOf(event) : null;
    if (at?.t === pointed?.t && at?.z === pointed?.z) return;
    pointed = at;
    if (at) note = null;
    paint();
  }, { signal });
  const lift = (event: PointerEvent) => {
    touches.delete(event.pointerId);
    if (touches.size < 2) span = null;
  };
  host.addEventListener('pointerup', event => {
    lift(event);
    if (drag?.id !== event.pointerId) return;
    const { moved, hit, taps } = drag;
    release();
    if (moved) return;
    const pressed = document.elementFromPoint?.(event.clientX, event.clientY) ?? event.target as Element;
    // Do not open a chip that moved under the finger during a redraw.
    if (!host.contains(pressed) || pressed.closest<SVGElement>('[data-act]') !== hit) return;
    if (hit) press(hit);
    else { chartTaps = taps + 1; pick(event); }
  }, { signal });
  host.addEventListener('pointercancel', event => { lift(event); if (drag?.id === event.pointerId) release(); }, { signal });
  host.addEventListener('pointerleave', () => { if (pointed) { pointed = null; paint(); } }, { signal });
  host.addEventListener('click', event => {
    // Assistive activation. The pointer already acted on release.
    const hit = (event.target as Element).closest<SVGElement>('[data-act]');
    if (!event.detail && hit) press(hit);
  }, { signal });
  host.addEventListener('dblclick', event => {
    if (isWindgram && frame && frame.shown.span > 1 && chartTaps >= 2) actions.openDay?.(dayAt(event));
  }, { signal });
  host.addEventListener('wheel', event => {
    if (!isWindgram || !frame || (!event.altKey && !event.ctrlKey) || Math.abs(event.deltaY) < 4) return;
    event.preventDefault();
    if (event.deltaY < 0 && frame.shown.span > 1) actions.openDay?.(dayAt(event));
    else if (event.deltaY > 0 && frame.shown.span === 1) actions.showDays?.();
  }, { signal, passive: false });
  host.addEventListener('keydown', event => {
    if (!frame || event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest('.wg-day')) return;
    const { view, shown } = frame;
    const hit = (event.target as Element).closest<SVGElement>('[data-act]');
    if (hit && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      if (!event.repeat) press(hit);
      return;
    }
    if (event.key === 'Escape') {
      if (cursor.z === null && !note) return;
      cursor.z = note = null;
      event.preventDefault();
      actions.moved();
      paint();
      return;
    }
    const isUp = event.key === 'ArrowUp';
    if (isUp || event.key === 'ArrowDown') {
      const { lo, hi } = scaleOf(view);
      cursor.z = clamp((cursor.z ?? view.spot.alt) + (isUp ? STEP_M : -STEP_M), lo, hi);
      actions.moved();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') actions.step(event.key === 'ArrowLeft' ? -1 : 1);
    else if (event.key === 'Home' || event.key === 'End') {
      if (isWindgram) {
        const day = event.key === 'Home' ? shown.from : shown.from + shown.span - 1;
        actions.pick(view.snap(day * 24 + view.hours.at(event.key === 'Home' ? 0 : -1)!));
      } else {
        // The Sounding's ends: the launch, and the top of lift (the launch without lift).
        const facts = view.factsAt(timeIn(frame)), { hi } = scaleOf(view);
        cursor.z = event.key === 'End' && facts?.top != null && facts.climb ? Math.min(facts.top, hi) : null;
        actions.moved();
      }
    } else return;
    pointed = note = null;
    event.preventDefault();
    paint();
  }, { signal });

  return {
    draw(next) {
      if (drag?.moved && frame) {
        waiting = next;
        frame = { ...frame, t: next.t };
      } else frame = next;
      paint();
    },
    dispose() {
      listeners.abort();
      render(null, host);
      for (const name of ['data-look', 'role', 'tabindex', 'aria-label', 'aria-keyshortcuts']) host.removeAttribute(name);
      frame = waiting = null;
    },
  };
}
