// Pointer, touch, and keyboard inspection of a mounted chart: hour selection, magnetic Top-of-Lift snap,
// free-height drag, day zoom gestures, and the live readout. The tile stays hidden until the pilot interacts.

import { formatMapLiftCell, formatPointMapLift } from '@av/client';
import { createCursorPainter } from './windgram-cursor.ts';
import { zoneName } from './airspace-limit.ts';
import { clamp, formatQuantity } from './windgram-format.ts';
import {
  dayBannerKey,
  minInspectHeightM,
  resolveChartPointer,
  visibleTolM,
} from './windgram-hit-test.ts';
import { readWindgram } from './windgram-inspector.ts';
import { bindAccessibleHost, createLiveReadout } from './windgram-live-readout.ts';
import { panelContainingHour, panelContainingX, visiblePanelHourIndices } from './windgram-panels.ts';
import { formatSnappedMapLiftAgl, formatWindgramHourStamp, formatWindgramHourTag, formatWindgramReading } from './windgram-readout.ts';
import { readScreenGeometry, type ScreenGeometry } from './windgram-screen-geometry.ts';
import { visibleWindgramHourIndices } from './windgram-time-axis.ts';
import type { WindgramView } from './windgram-view.ts';

export type WindgramInspector = (() => void) & {
  /** Show an hour, or clear inspection with null. */
  select(hourIndex: number | null): void;
  /** Re-snap the active or selected hour back onto Top of Lift. */
  snapToTol(): void;
};

/** Pointers snap near Top of Lift. Vertical keys stop on it once per crossing. */
export function mountWindgramInspector(
  host: HTMLElement,
  readout: HTMLElement | null,
  view: WindgramView,
  onSelectHour?: (validAt: string) => void,
  selectedHourIndex?: () => number,
  options: {
    onStepHour?: (delta: -1 | 1) => void;
    onSelectDay?: (dateKey: string) => void;
    onZoomMode?: (direction: 'in' | 'out', dateKey?: string) => void;
    /** Whether the cursor is off an hour's Top of Lift that it could snap back to. */
    onCanSnapToTol?: (canSnap: boolean) => void;
    fallbackReadout?: () => string | null;
    /** Puts the cursor's airspace rows under its tile. */
    showRows?: (markup: string) => void;
  } = {},
): WindgramInspector {
  const system = view.unitSystem;
  const svg = host.querySelector<SVGSVGElement>('svg.windgram');
  const visibleHours = view.dayPanels?.length
    ? visiblePanelHourIndices(view.dayPanels, view.hours)
    : visibleWindgramHourIndices(view, 0);
  if (!visibleHours.length) {
    return Object.assign(() => {}, { select: (_index: number | null) => {}, snapToTol: () => {} });
  }
  const ownerDocument = host.ownerDocument;
  const cursorPainter = createCursorPainter(svg, view, options.showRows);
  const hideFloatingCursor = cursorPainter.hide;
  /** The airspace the readout names in an hour (`▲` above the chart left out). */
  const names = (hourIndex: number) => cursorPainter.zonesAt(hourIndex).filter(zone => !zone.above).map(zone => zoneName(zone.tag));

  const interactionLabel = 'Interactive windgram. Hover, tap, or drag to inspect any height, with magnetic snap on Top of Lift. Left and right arrows change hour; up and down adjust height. Escape clears the selection.';
  const restoreAccessibility = bindAccessibleHost(host, readout, interactionLabel);
  const instructions = 'Hover or drag to inspect height · click or tap to pin · left/right arrows change hour · up/down changes height · Escape clears';
  let activeHour: number | null = null;
  let activeHeightM: number | null = null;
  let snappedToTol = true;
  let pinned = false;
  let hovering = false;
  let touchActive = false;
  let pointerStart: { x: number; y: number; id: number; moved: boolean; pans: 'pan-x' | 'pan-y' | null } | null = null;
  const activeTouches = new Map<number, { x: number; y: number }>();
  let pinchStartSpan: number | null = null;
  const readGeometry = () => readScreenGeometry(host, svg, ownerDocument);
  const liveReadout = createLiveReadout(host, readout, ownerDocument, interactionLabel, instructions);
  const { write: writeReadout, publish: publishReadout, cancel: cancelPendingReadout, flush: flushPendingReadout } = liveReadout;
  let disposed = false;
  let notifyingSelect = false;
  const notifySelect = (validAt: string) => {
    notifyingSelect = true;
    try { onSelectHour?.(validAt); }
    finally { notifyingSelect = false; }
  };

  // Mouse cues that a click picks an hour: a chip on the time track at the hovered hour, and a pointer over the
  // rows above and below the plot. The drawn crosshair is the cue inside the plot.
  const hoverChip = svg?.querySelector<SVGRectElement>('[data-hover-hour]') ?? null;
  let hoverHour: number | null = null, hostCursor = '';
  const paintHoverChip = () => {
    if (!hoverChip) return;
    const selected = selectedHourIndex?.() ?? view.selectedHourIndex;
    if (hoverHour === null || hoverHour === selected) { hoverChip.setAttribute('visibility', 'hidden'); return; }
    const width = clamp((panelContainingHour(view.dayPanels, hoverHour)?.columnWidth ?? view.columnWidth) - 2, 10, 28);
    hoverChip.setAttribute('x', String(Math.round((view.hours[hoverHour]!.x - width / 2) * 10) / 10));
    hoverChip.setAttribute('width', String(width));
    hoverChip.setAttribute('visibility', 'visible');
  };
  const hoverCue = (event: PointerEvent | null, geo: ScreenGeometry | null = null) => {
    let hour: number | null = null, rows = false;
    const target = event?.target as Element | null | undefined;
    if (event && geo && !dayBannerKey(target ?? null) && !target?.closest?.('.wg-axis-pin')) {
      const position = new DOMPoint(event.clientX, event.clientY).matrixTransform(geo.inverse);
      const p = position.y <= view.bottom + 32 ? resolveChartPointer(view, visibleHours, position) : null;
      hour = p?.hourIndex ?? null;
      rows = hour !== null && (position.y < view.top || position.y > view.bottom);
    }
    hoverHour = hour;
    paintHoverChip();
    const cursor = rows ? 'pointer' : '';
    if (cursor !== hostCursor) host.style.cursor = hostCursor = cursor;
  };

  const clear = () => {
    cancelPendingReadout();
    pinned = false;
    hovering = false;
    touchActive = false;
    activeHour = null;
    hideFloatingCursor();
    writeReadout(options.fallbackReadout?.() ?? instructions);
    options.onCanSnapToTol?.(false);
  };

  const update = (
    hourIndex: number,
    keyboard = false,
    inspectedHeightM?: number,
    forceTolSnap?: boolean,
    deferAriaReadout = false,
    geometry?: ScreenGeometry | null,
  ) => {
    const hour = view.hours[hourIndex];
    const sourceHour = view.sourceHours[hourIndex];
    const lift = sourceHour.mapLift;
    const tolM = visibleTolM(view, hourIndex);
    activeHour = hourIndex;
    const x = hour.x;
    if (keyboard) {
      onSelectHour?.(hour.validAt);
      if (disposed) return;
      const matrix = svg?.getScreenCTM() ?? null;
      if (matrix) {
        const screen = new DOMPoint(x, view.top).matrixTransform(matrix);
        const rect = host.getBoundingClientRect();
        const left = (host.querySelector('.wg-axis-pin')?.getBoundingClientRect().right ?? rect.left + view.left) + 16;
        if (screen.x < left) host.scrollLeft -= left - screen.x;
        else if (screen.x > rect.right - 32) host.scrollLeft += screen.x - rect.right + 32;
      }
    }

    if (forceTolSnap !== undefined) snappedToTol = forceTolSnap;

    const minFloorM = minInspectHeightM(view, hourIndex);
    const rawNativeTolM = sourceHour?.nativeUsableLiftTopM ?? null;
    const nativeTolM = rawNativeTolM !== null && rawNativeTolM >= view.floorM && rawNativeTolM <= view.topM
      ? rawNativeTolM
      : null;
    const keyboardMagneticFallback = keyboard && snappedToTol && tolM === null;
    const useTol = snappedToTol && !keyboardMagneticFallback;
    const when = formatWindgramHourStamp(view, hourIndex, hour.validAt);
    const heightM = useTol
      ? hour.usableLiftTopM
      : clamp(inspectedHeightM ?? (keyboardMagneticFallback ? nativeTolM : null) ?? activeHeightM ?? tolM ?? nativeTolM ?? minFloorM + 90, minFloorM, view.topM);
    if (heightM !== null) activeHeightM = heightM;

    if (heightM === null || heightM < view.floorM || heightM > view.topM) {
      hideFloatingCursor();
      const reading = readWindgram(view, hourIndex, minFloorM);
      publishReadout(
        () => [when, formatPointMapLift(lift, system), ...formatWindgramReading(view, reading, 'surface'), ...names(hourIndex)].join(' · '),
        undefined,
        deferAriaReadout,
      );
      options.onCanSnapToTol?.(false);
      return;
    }

    const reading = readWindgram(view, hourIndex, heightM);
    options.onCanSnapToTol?.(!useTol && tolM !== null);

    const hasAgl = useTol || reading.heightAglM !== null;
    const freeAglSuffix = reading.heightAglReference === 'model' ? 'model AGL' : 'AGL';
    const aglText = !useTol
      ? (hasAgl ? `${formatQuantity(reading.heightAglM, 'elevation', undefined, system)} ${freeAglSuffix}` : '')
      : formatSnappedMapLiftAgl(lift, reading, system);
    const srAglText = !useTol ? aglText : formatSnappedMapLiftAgl(lift, reading, system, true);
    const cappedTol = useTol && lift.mslM !== null && reading.heightM < lift.mslM - 0.5;
    const mslText = `${!useTol || cappedTol ? formatQuantity(reading.heightM, 'elevation', undefined, system) : formatMapLiftCell(lift.msl, system)} MSL`;

    const altHeadline = srAglText ? `${srAglText} · ${mslText}` : mslText;
    const title = `${when} · ${!useTol ? 'Inspected height' : 'Map usable lift'} · ${altHeadline}`;
    publishReadout(() => [title, ...formatWindgramReading(view, reading, 'height'), ...names(hourIndex)].join(' · '), title, deferAriaReadout);

    if (!hovering && !pinned) {
      hideFloatingCursor();
      return;
    }

    const compactTime = formatWindgramHourTag(view, hourIndex, hour.validAt);
    cursorPainter.paint({ hourIndex, x, heightM, tolM, useTol, aglText, mslText, compactTime, reading, touchActive, geometry, readGeometry });
  };

  const resolvePointer = (event: PointerEvent, geo = readGeometry()): { hourIndex: number; heightM?: number; snapTol: boolean } | null => {
    if (!geo) return null;
    const position = new DOMPoint(event.clientX, event.clientY).matrixTransform(geo.inverse);
    return resolveChartPointer(view, visibleHours, position);
  };

  const endHover = () => {
    flushPendingReadout();
    hovering = false;
    touchActive = false;
    if (!pinned) {
      hideFloatingCursor();
      if (activeHour !== null) {
        const selected = selectedHourIndex?.() ?? view.selectedHourIndex;
        if (visibleHours.includes(selected)) update(selected, false, undefined, true);
      }
    } else if (activeHour !== null) {
      const selected = selectedHourIndex?.() ?? view.selectedHourIndex;
      if (!visibleHours.includes(selected)) clear();
      else if (selected !== activeHour) update(selected, false, undefined, true);
    }
  };

  const onMove = (event: PointerEvent) => {
    const geo = event.pointerType === 'mouse' ? readGeometry() : undefined;
    if (geo !== undefined) hoverCue(event, geo);
    touchActive = event.pointerType === 'touch';
    if (event.pointerType === 'touch' && activeTouches.has(event.pointerId)) {
      activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (activeTouches.size === 2 && pinchStartSpan !== null && options.onZoomMode) {
        const pts = [...activeTouches.values()];
        const span = Math.abs(pts[0]!.x - pts[1]!.x);
        if (span > pinchStartSpan * 1.42 && view.dayPanels?.length) {
          const midX = (pts[0]!.x + pts[1]!.x) / 2;
          const geo = readGeometry();
          const svgPt = geo ? new DOMPoint(midX, pts[0]!.y).matrixTransform(geo.inverse) : null;
          const panel = svgPt ? panelContainingX(view.dayPanels, svgPt.x) : null;
          pinchStartSpan = null;
          options.onZoomMode('in', panel?.dateKey);
          return;
        }
        if (span < pinchStartSpan * 0.68 && !view.dayPanels?.length) {
          pinchStartSpan = null;
          options.onZoomMode('out');
          return;
        }
      }
      if (activeTouches.size >= 2) return;
    }

    if (dayBannerKey(event.target)) {
      if (!pinned) endHover();
      return;
    }

    const dragging = pointerStart?.id === event.pointerId;
    if (dragging && !pointerStart!.moved) {
      const dx = event.clientX - pointerStart!.x, dy = event.clientY - pointerStart!.y;
      if (Math.hypot(dx, dy) > 6) {
        // A touch along the chart's pan axis scrolls instead of inspecting.
        if (
          (pointerStart!.pans === 'pan-x' && Math.abs(dx) > Math.abs(dy))
          || (pointerStart!.pans === 'pan-y' && Math.abs(dy) > Math.abs(dx))
        ) {
          pointerStart = null;
          return;
        }
        pointerStart!.moved = true;
      }
    }
    if (dragging && pointerStart!.moved) {
      const moveGeo = geo !== undefined ? geo : readGeometry();
      const p = resolvePointer(event, moveGeo);
      if (p) {
        hovering = true;
        if (!p.snapTol && p.hourIndex === activeHour && !snappedToTol && p.heightM !== undefined && p.heightM === activeHeightM) {
          return;
        }
        pinned = true;
        const prevHour = activeHour;
        update(p.hourIndex, false, p.heightM, p.snapTol, true, moveGeo);
        if (p.hourIndex !== prevHour) notifySelect(view.hours[p.hourIndex].validAt);
      }
      return;
    }
    if (event.pointerType !== 'mouse' || pinned) return;
    const p = resolvePointer(event, geo);
    if (p?.heightM !== undefined) {
      const wasHovering = hovering;
      hovering = true;
      if (wasHovering && !p.snapTol && p.hourIndex === activeHour && !snappedToTol && p.heightM !== undefined && p.heightM === activeHeightM) {
        return;
      }
      const prevHour = activeHour;
      update(p.hourIndex, false, p.heightM, p.snapTol, wasHovering && p.hourIndex === prevHour, geo);
    } else {
      endHover();
    }
  };

  const onDown = (event: PointerEvent) => {
    touchActive = event.pointerType === 'touch';
    if (event.pointerType === 'touch') {
      activeTouches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (activeTouches.size === 2) {
        const pts = [...activeTouches.values()];
        pinchStartSpan = Math.max(24, Math.abs(pts[0]!.x - pts[1]!.x));
        pointerStart = null;
        return;
      }
    }
    if (event.isPrimary === false) return;
    if (event.button !== 0) return;
    if (dayBannerKey(event.target) || (event.target as Element).closest?.('.wg-axis-pin')) return;
    const touchAction = event.pointerType === 'touch' && svg ? ownerDocument.defaultView?.getComputedStyle(svg).touchAction ?? '' : '';
    const pans: 'pan-x' | 'pan-y' | null = touchAction.includes('pan-x') ? 'pan-x' : touchAction.includes('pan-y') ? 'pan-y' : null;
    pointerStart = { x: event.clientX, y: event.clientY, id: event.pointerId, moved: false, pans };
    try { host.setPointerCapture(event.pointerId); } catch { /* synthetic events may lack active pointerId */ }
  };

  const releaseCapture = (pointerId: number) => {
    activeTouches.delete(pointerId);
    if (activeTouches.size < 2) pinchStartSpan = null;
    try { host.releasePointerCapture(pointerId); } catch { /* ignore */ }
  };

  const onUp = (event: PointerEvent) => {
    touchActive = event.pointerType === 'touch';
    const dayKey = dayBannerKey(event.target);
    if (dayKey) {
      pointerStart = null;
      releaseCapture(event.pointerId);
      options.onSelectDay?.(dayKey);
      return;
    }
    const start = pointerStart;
    pointerStart = null;
    releaseCapture(event.pointerId);
    if (!start || start.id !== event.pointerId) return;
    if (start.moved) {
      if (activeHour !== null) {
        update(activeHour, false, snappedToTol ? undefined : activeHeightM ?? undefined, snappedToTol, false);
      }
      return;
    }
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) return;
    const geo = readGeometry();
    const p = resolvePointer(event, geo);
    if (!p) return;
    hovering = true;
    pinned = true;
    update(p.hourIndex, false, p.heightM, p.snapTol, false, geo);
    notifySelect(view.hours[p.hourIndex].validAt);
  };

  const onDblClick = (event: MouseEvent) => {
    if (!view.dayPanels?.length || !options.onSelectDay) return;
    const bannerDay = dayBannerKey(event.target);
    if (bannerDay) {
      options.onSelectDay(bannerDay);
      return;
    }
    const geo = readGeometry();
    if (!geo) return;
    const pos = new DOMPoint(event.clientX, event.clientY).matrixTransform(geo.inverse);
    const panel = panelContainingX(view.dayPanels, pos.x);
    if (panel) options.onSelectDay(panel.dateKey);
  };

  const onWheel = (event: WheelEvent) => {
    if (!options.onZoomMode || (!event.altKey && !event.ctrlKey)) return;
    if (Math.abs(event.deltaY) < 4) return;
    event.preventDefault();
    if (event.deltaY < 0 && view.dayPanels?.length) {
      const geo = readGeometry();
      const pos = geo ? new DOMPoint(event.clientX, event.clientY).matrixTransform(geo.inverse) : null;
      const panel = pos ? panelContainingX(view.dayPanels, pos.x) : null;
      options.onZoomMode('in', panel?.dateKey);
    } else if (event.deltaY > 0 && !view.dayPanels?.length) {
      options.onZoomMode('out');
    }
  };

  const onCancel = (event: PointerEvent) => {
    flushPendingReadout();
    pointerStart = null;
    releaseCapture(event.pointerId);
  };
  const onLeave = () => {
    hoverCue(null);
    flushPendingReadout();
    if (!pinned) endHover();
    else hovering = false;
  };
  const onBlur = () => {
    flushPendingReadout();
    hovering = false;
    touchActive = false;
    if (!pinned) return;
    pinned = false;
    endHover();
  };
  const onKey = (event: KeyboardEvent) => {
    const bannerDay = dayBannerKey(event.target);
    if (bannerDay && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      options.onSelectDay?.(bannerDay);
      return;
    }
    if (event.key === 'Escape') {
      // A cleared pin takes the key; an unpinned Escape reaches the host.
      if (pinned) event.preventDefault();
      clear();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    touchActive = false;
    hovering = true;
    pinned = true;
    const explicitSelected = selectedHourIndex?.();
    if (explicitSelected === -1 && activeHour === null && options.onStepHour && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      options.onStepHour(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    let hourIndex = Math.max(0, (explicitSelected !== undefined && explicitSelected >= 0 ? explicitSelected : undefined) ?? activeHour ?? view.selectedHourIndex);
    if (event.key === 'ArrowLeft') {
      let previous = visibleHours.length - 1;
      while (previous >= 0 && visibleHours[previous] >= hourIndex) previous--;
      if (previous < 0 && options.onStepHour) { options.onStepHour(-1); return; }
      hourIndex = visibleHours[Math.max(0, previous)];
    }
    if (event.key === 'ArrowRight') {
      const next = visibleHours.find(index => index > hourIndex);
      if (next === undefined && options.onStepHour) { options.onStepHour(1); return; }
      hourIndex = next ?? visibleHours.at(-1)!;
    }
    if (event.key === 'Home') hourIndex = visibleHours[0];
    if (event.key === 'End') hourIndex = visibleHours.at(-1)!;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      hourIndex = visibleHours.find(index => index >= hourIndex) ?? visibleHours.at(-1)!;
      const minFloorM = minInspectHeightM(view, hourIndex);
      const base = activeHeightM ?? view.hours[hourIndex].usableLiftTopM ?? minFloorM + 90;
      const nextH = clamp(base + (event.key === 'ArrowUp' ? 100 : -100), minFloorM, view.topM);
      const tolM = visibleTolM(view, hourIndex);
      // A 100 m step can fit inside the pointer magnet. Allow for roundoff on the return step.
      const stopAtTol = tolM !== null && (
        (base < tolM && nextH >= tolM - 1e-5) || (base > tolM && nextH <= tolM + 1e-5)
      );
      update(hourIndex, true, nextH, stopAtTol);
      return;
    }
    update(hourIndex, true, snappedToTol ? undefined : activeHeightM ?? undefined, snappedToTol);
  };
  const listeners = new AbortController();
  const { signal } = listeners;
  host.addEventListener('pointermove', onMove, { signal });
  host.addEventListener('pointerdown', onDown, { signal });
  host.addEventListener('pointerup', onUp, { signal });
  host.addEventListener('pointercancel', onCancel, { signal });
  host.addEventListener('pointerleave', onLeave, { signal });
  // A scroll under a still mouse moves the hours: the chip waits for the next move.
  host.addEventListener('scroll', () => hoverCue(null), { signal, passive: true });
  // Pointer releases already select the day. Assistive activation can send a click alone.
  host.addEventListener('click', event => {
    if (event.detail !== 0) return;
    const day = dayBannerKey(event.target);
    if (day) options.onSelectDay?.(day);
  }, { signal });
  host.addEventListener('dblclick', onDblClick, { signal });
  host.addEventListener('wheel', onWheel, { passive: false, signal });
  host.addEventListener('keydown', onKey, { signal });
  host.addEventListener('blur', onBlur, { signal });
  return Object.assign(() => {
    if (disposed) return;
    disposed = true;
    liveReadout.dispose();
    activeTouches.clear();
    listeners.abort();
    restoreAccessibility();
    hideFloatingCursor();
    hoverCue(null);
  }, {
    select: (index: number | null) => {
      if (disposed) return;
      paintHoverChip();
      if (notifyingSelect && index === activeHour) return;
      if (index === null || !visibleHours.includes(index)) clear();
      else update(index, false, snappedToTol ? undefined : activeHeightM ?? undefined, snappedToTol);
    },
    snapToTol: () => {
      if (disposed) return;
      const target = activeHour ?? selectedHourIndex?.() ?? view.selectedHourIndex;
      if (!visibleHours.includes(target)) return;
      snappedToTol = true;
      pinned = false;
      update(target, false, undefined, true);
    },
  });
}
