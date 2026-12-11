import { nearestFrameIndexForDay } from './day-scale';
import { createDayPreviews, type DayPreviewSource } from './day-previews';
import { hourAtWidth, hourFrame, type HourScale } from './hour-scale';
import { stepDayIndex, stepFrameIndex } from './steps';
import { createFrameWindow } from './timeline-frame-window';
import { clearGesture, createGesture, pointerTravelled } from './timeline-gesture';
import type { TimelineFrame } from './timeline-model';
import { createTimelineView, type StarPaint } from './timeline-view';
import { LOUPE_HIDDEN_MEDIA } from '../../platform/layout';

export interface CompactTimelineOptions {
  onSelect(index: number, history: 'push' | 'replace' | 'none'): void;
  onIntent?(index: number): void;
  timeZone?: string;
  latitude?: number;
  longitude?: number;
  /** Draws the held-press preview; without it a held press is a plain tap. */
  preview?: DayPreviewSource;
  /** A tap, Enter or Space on an outlook chip or the afternoon link: the local day `YYYY-MM-DD`, and whether it is marked. */
  onOutlookDay?(day: string, marked: boolean): void;
  /** The same on a regional rail's link chip (`link` in `update`): the day to open in a temporary GFS view. */
  onLinkDay?(day: string): void;
}
export interface CompactTimeline {
  /** `tail`: the point-only frames past the map, which become outlook chips; `link` ends the rail in a link to GFS's. */
  update(frames: readonly TimelineFrame[], selectedFrame: string | null, disabled?: boolean, tail?: readonly TimelineFrame[], link?: boolean): void;
  cancelGesture(): { changed: boolean; delivered: boolean } | null;
  setTimeZone(timeZone: string): void;
  setRequestedTime?(validTime: string | null): void;
  setMapCenter(latitude: number, longitude: number): void;
  setReadiness?(ready: number, total: number, loading?: boolean): void;
  setHighlightedDays?(days: readonly string[] | null): void;
  /** Visible note while the map still shows another hour (see `shownTimeNote`); empty clears it. */
  setShowing?(text: string): void;
  /** Dims the selected time while the requested hour lies outside the frames shown. */
  setStale?(stale: boolean): void;
  /** Each frame's stars by frame id, painted on the hours and the day chips; null leaves them plain. */
  setStars?(stars: StarPaint | null): void;
  /** Re-ranks the frames to warm and redraws an open preview: call when the layer, the theme or the camera changes. */
  refreshPreviews?(): void;
  destroy(): void;
}
export type { StarPaint };

const PEEK_HOLD_MS = 450;
/** Upward travel that abandons a touch press. */
const CANCEL_UP_PX = 24;
const PREFER_REST_MS = 150;

/**
 * Compose the rail: the frame window holds frames and selection, the gesture holds pointer state, and the view paints.
 * A press on the hour row maps to that day's time and a drag stays on the day, with night caps frozen until release.
 * A press on a day chip jumps to that day at the clock minute where the press began. A touch held on another day
 * previews it; lifting selects it, sliding scrubs, sliding up cancels.
 */
export function createCompactTimeline(host: HTMLElement, options: CompactTimelineOptions): CompactTimeline {
  const doc = host.ownerDocument, frameClock = doc.defaultView;
  let destroyed = false, sceneRequest: number | null = null, ghostRequest: number | null = null, lastPointerEvent: Event | null = null;
  let pendingCenter: [number, number] | null = null, preferTimer: ReturnType<typeof setTimeout> | null = null, preferKey = '';
  const win = createFrameWindow(options);
  const gesture = createGesture();
  const previews = options.preview ? createDayPreviews(options.preview, frameClock) : null;
  const loupeHidden = previews ? frameClock?.matchMedia?.(LOUPE_HIDDEN_MEDIA) : undefined;
  const view = createTimelineView(host, win, () => render());
  const { track, days } = view;

  function currentScale(width: number): HourScale {
    if (gesture.row === 'hours' && gesture.scale) {
      gesture.scale = hourAtWidth(gesture.scale, width);
      return gesture.scale;
    }
    return win.hourScale(width);
  }

  function render(width = view.trackWidth()): void {
    const rect = track.getBoundingClientRect();
    const loupeX = gesture.pointer !== null && gesture.moved && gesture.row === 'hours' && rect.width > 0
      ? Math.min(rect.width, Math.max(0, gesture.lastX - rect.left)) : null;
    view.render({ scale: currentScale(width), width, loupeX });
    previews?.schedule(paintPreviews);
  }

  /** Each day's frame nearest the selected clock time: warmed so jumping to another day is quick. */
  function dayTargets(): number[] {
    const minute = win.selectedMinute();
    return win.days.flatMap(group => {
      if (!group.indices.length) return [];
      if (group.indices.includes(win.selectedIndex)) return [win.selectedIndex];
      const index = nearestFrameIndexForDay(win.frames, group.indices, win.timeZone, minute === null ? 12 : Math.floor(minute / 60), minute === null ? 0 : minute % 60);
      return index >= 0 ? [index] : [];
    });
  }

  /** Warms the day targets (once a scrub rests) and paints the peek preview. */
  function paintPreviews(): void {
    if (!previews || destroyed) return;
    const targets = win.off() ? [] : [...gesture.peek >= 0 ? [gesture.peek] : [], ...dayTargets()];
    const key = targets.join(',');
    if (gesture.pointer === null || !gesture.moved) {
      if (preferTimer !== null) clearTimeout(preferTimer);
      preferTimer = null; preferKey = '';
      previews.prefer(targets);
    } else if (key !== preferKey) {
      // A scrub changes the targets every frame: they are asked for once the finger rests.
      if (preferTimer !== null) clearTimeout(preferTimer);
      preferKey = key;
      preferTimer = setTimeout(() => { preferTimer = null; preferKey = ''; if (!destroyed) previews?.prefer(targets); }, PREFER_REST_MS);
    }
    if (gesture.peek < 0) return;
    // Shown before it is painted, so the canvas is sized to its real box.
    view.setDayLoupe(gesture.peek, gesture.originX);
    const state = previews.paint(view.loupeCanvas, gesture.peek);
    if (state === 'unavailable') view.setDayLoupe(null);
    else view.loupeCanvas.toggleAttribute('aria-busy', state === 'pending');
  }

  function closePeek(): void {
    if (gesture.peekTimer !== null) clearTimeout(gesture.peekTimer);
    gesture.peekTimer = null;
    if (gesture.peek < 0) return;
    gesture.peek = -1;
    view.setDayLoupe(null);
    view.loupeCanvas.width = 0; view.loupeCanvas.height = 0;
  }

  function cancelFrame(id: number | null): null {
    if (id !== null) frameClock?.cancelAnimationFrame?.(id);
    return null;
  }

  /** Ends the gesture; a centre that arrived during it applies now. */
  function invalidateGesture(): void {
    closePeek();
    clearGesture(gesture);
    sceneRequest = cancelFrame(sceneRequest);
    if (pendingCenter) { win.setCenter(...pendingCenter); pendingCenter = null; }
  }

  function deliverScene(index: number, history: 'push' | 'replace' | 'none'): void {
    win.sceneIndex = index;
    options.onSelect(index, history);
  }

  function queueScene(): void {
    if (sceneRequest !== null) return;
    if (typeof frameClock?.requestAnimationFrame !== 'function') {
      if (win.selectedIndex !== win.sceneIndex) deliverScene(win.selectedIndex, 'none');
      return;
    }
    sceneRequest = frameClock.requestAnimationFrame(() => {
      sceneRequest = null;
      if (!destroyed && gesture.pointer !== null && win.selectedIndex !== win.sceneIndex) deliverScene(win.selectedIndex, 'none');
    });
  }

  function select(index: number, history: 'push' | 'replace' | 'none', moveFocus: boolean): void {
    if (destroyed || win.off() || index < 0 || index >= win.frames.length) return;
    const changed = gesture.pointer !== null || index !== win.selectedIndex || index !== win.sceneIndex;
    invalidateGesture();
    win.selectedIndex = index;
    render();
    if (changed) deliverScene(index, history);
    if (moveFocus && !destroyed) track.focus({ preventScroll: true });
  }

  /** Shows a gesture-selected index; queues its scene unless the gesture ended meanwhile. */
  function scrubTo(index: number, width: number, queue: boolean): void {
    const version = gesture.version;
    win.selectedIndex = index;
    gesture.changed = true;
    render(width);
    options.onIntent?.(index);
    if (destroyed || win.off() || gesture.pointer === null || version !== gesture.version) return;
    if (queue) queueScene();
  }

  /** The chip under `clientX`, clamped to the last chip holding map frames. The day chips share the row left of the link chip. */
  function dayIndexAt(clientX: number): number {
    const rect = days.getBoundingClientRect(), chips = win.chips, link = chips.at(-1)?.link && days.lastElementChild;
    const width = link ? link.getBoundingClientRect().left - rect.left : rect.width, count = chips.length - Number(!!link);
    if (width <= 0 || count <= 0) return -1;
    const x = Math.min(width, Math.max(0, clientX - rect.left));
    return Math.min(chips.findLastIndex(chip => chip.indices.length > 0), Math.floor(x / width * count));
  }

  /** The frame on chip `day` nearest the minute frozen when the press began. */
  function frameForDay(day: number): number {
    const group = win.chips[day];
    if (!group?.indices.length) return -1;
    const minute = gesture.minute ?? win.selectedMinute() ?? 12 * 60;
    return nearestFrameIndexForDay(win.frames, group.indices, win.timeZone, Math.floor(minute / 60), minute % 60);
  }

  function seekDay(clientX: number, queue: boolean): void {
    const day = dayIndexAt(clientX), index = day < 0 ? -1 : frameForDay(day);
    if (index >= 0 && index !== win.selectedIndex) scrubTo(index, track.getBoundingClientRect().width, queue);
    else if (gesture.moved) render();
  }

  /** A tap stays in its span (a moon cap opens the night hour nearest daylight); a drag follows the pointer into the night. */
  function seekHour(clientX: number, queue: boolean, tap: boolean): void {
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const scale = currentScale(rect.width), x = Math.min(rect.width, Math.max(0, clientX - rect.left));
    const index = hourFrame(scale, win.framesMs, win.days[scale.day]?.indices ?? [], x, tap);
    if (index >= 0 && index !== win.selectedIndex) scrubTo(index, rect.width, queue);
    else if (gesture.moved) render(rect.width);
  }

  function seek(clientX: number, queue: boolean, tap: boolean): void {
    if (win.off()) return;
    if (gesture.row === 'days') seekDay(clientX, queue);
    else seekHour(clientX, queue, tap);
  }

  /** Abandons a press: nothing it previewed is kept. */
  function abandon(): void {
    const changed = gesture.changed, start = gesture.startIndex >= 0 ? gesture.startIndex : win.sceneIndex;
    invalidateGesture();
    win.selectedIndex = start;
    if (changed || win.sceneIndex !== start) deliverScene(start, 'replace');
    render();
  }

  const outlookChip = (event: Event) => (event.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-outlook]') ?? null;
  const onDown = (row: 'days' | 'hours') => (event: Event) => {
    const pointer = event as PointerEvent;
    // An outlook chip is a button: its click opens the day, and a press there never scrubs or peeks.
    if (row === 'days' && outlookChip(event)) return;
    if (destroyed || gesture.pointer !== null || (pointer.button !== undefined && pointer.button !== 0) || win.off()) return;
    view.setGhost(null);
    const width = track.getBoundingClientRect().width;
    // Frozen before the first seek, so a press that opens a night doesn't move the caps under the pointer.
    gesture.row = row;
    gesture.scale = row === 'hours' && width > 0 ? win.hourScale(width) : null;
    gesture.minute = win.selectedMinute();
    gesture.touch = pointer.pointerType === 'touch';
    gesture.originX = gesture.lastX = pointer.clientX;
    gesture.originY = pointer.clientY ?? 0;
    gesture.startIndex = win.selectedIndex;
    gesture.pointer = pointer.pointerId ?? 1;
    const version = ++gesture.version;
    const target = row === 'days' ? days : track;
    if (typeof target.setPointerCapture === 'function' && pointer.pointerId !== undefined) target.setPointerCapture(pointer.pointerId);
    if (!gesture.touch) seek(pointer.clientX, true, true);
    if (destroyed || gesture.version !== version) return;
    render(width > 0 ? width : undefined);
    if (row !== 'days' || !gesture.touch || !previews || loupeHidden?.matches) return;
    const day = dayIndexAt(pointer.clientX);
    const selected = win.days.findIndex(group => group.indices.length > 0 && group.day === win.selectedDay());
    const index = day >= 0 && day !== selected ? frameForDay(day) : -1;
    if (index < 0) return;
    gesture.peekTimer = setTimeout(() => {
      if (destroyed || gesture.version !== version || gesture.moved) return;
      gesture.peekTimer = null;
      gesture.peek = index;
      previews.schedule(paintPreviews);
    }, PEEK_HOLD_MS);
  };
  days.addEventListener('pointerdown', onDown('days'));
  track.addEventListener('pointerdown', onDown('hours'));
  days.addEventListener('contextmenu', event => event.preventDefault());
  // An outlook chip, the afternoon link in the hour track, or a regional rail's link chip.
  view.root.addEventListener('click', event => {
    const chip = outlookChip(event), day = chip?.dataset.day;
    if (!day || destroyed || win.off()) return;
    if (chip.dataset.link === undefined) options.onOutlookDay?.(day, chip.dataset.shift !== undefined);
    else options.onLinkDay?.(day);
  });
  track.addEventListener('contextmenu', event => event.preventDefault());

  // Heard on the row and again on the document, so a press released off the row still ends.
  const once = (event: Event) => { if (event === lastPointerEvent) return false; lastPointerEvent = event; return true; };
  const movePointer = (event: Event) => {
    const pointer = event as PointerEvent;
    if (!once(event)) return;
    if (gesture.pointer === null || (pointer.pointerId ?? 1) !== gesture.pointer) return;
    if (gesture.touch && !gesture.moved && gesture.originY - (pointer.clientY ?? gesture.originY) >= CANCEL_UP_PX) { abandon(); return; }
    if (!pointerTravelled(gesture, pointer.clientX)) return;
    if (!gesture.moved) { gesture.moved = true; closePeek(); }
    gesture.lastX = pointer.clientX;
    seek(pointer.clientX, true, false);
  };
  const releasePointer = (event: Event) => {
    const pointer = event as PointerEvent;
    if (!once(event)) return;
    if (gesture.pointer === null || (pointer.pointerId ?? 1) !== gesture.pointer) return;
    const version = gesture.version;
    if (event.type === 'pointerup') {
      if (gesture.touch && !gesture.moved) seek(pointer.clientX, false, true);
      else if (pointer.clientX !== gesture.lastX && pointerTravelled(gesture, pointer.clientX)) seek(pointer.clientX, false, false);
    }
    if (destroyed || gesture.pointer === null || version !== gesture.version) return;
    const start = gesture.startIndex, changed = gesture.changed;
    invalidateGesture();
    const history = event.type === 'pointercancel' || win.selectedIndex === start ? 'replace' : 'push';
    if (changed && win.selectedIndex >= 0 && !win.off()) deliverScene(win.selectedIndex, history);
    if (!destroyed) render();
  };
  for (const [type, listener] of [['pointermove', movePointer], ['pointerup', releasePointer], ['pointercancel', releasePointer]] as const) {
    days.addEventListener(type, listener);
    track.addEventListener(type, listener);
    doc.addEventListener(type, listener);
  }

  // A mouse hovering the hours sees the time under it, as on Windy; nothing is selected.
  track.addEventListener('pointermove', event => {
    const pointer = event as PointerEvent;
    if (pointer.pointerType !== 'mouse' || gesture.pointer !== null || win.off() || ghostRequest !== null) return;
    const x = pointer.clientX;
    ghostRequest = frameClock?.requestAnimationFrame?.(() => {
      ghostRequest = null;
      const rect = track.getBoundingClientRect();
      if (destroyed || gesture.pointer !== null || rect.width <= 0) return;
      const scale = currentScale(rect.width), localX = Math.min(rect.width, Math.max(0, x - rect.left));
      const index = hourFrame(scale, win.framesMs, win.days[scale.day]?.indices ?? [], localX, true);
      view.setGhost(index >= 0 ? localX : null, index >= 0 ? view.frameLabel(index) : '');
    }) ?? null;
  });
  track.addEventListener('pointerleave', () => { ghostRequest = cancelFrame(ghostRequest); view.setGhost(null); });

  /** Keys: ←/→ and PageUp/PageDown match the app's shortcuts; ↑/↓ step a frame and Home/End jump within the day. */
  track.addEventListener('keydown', event => {
    const { key, altKey, ctrlKey, metaKey } = event as KeyboardEvent;
    if (altKey || ctrlKey || metaKey) return;
    if (key === 'Escape' && gesture.pointer !== null) { event.preventDefault(); abandon(); return; }
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[key];
    const day = win.selectedGroup()?.indices ?? [];
    const next = step !== undefined ? stepFrameIndex(win.frames, win.selectedIndex, step)
      : key === 'PageUp' || key === 'PageDown' ? stepDayIndex(win.frames, win.selectedIndex, key === 'PageDown' ? 1 : -1)
        : key === 'Home' ? day[0] ?? -1 : key === 'End' ? day.at(-1) ?? -1 : null;
    if (next === null) return;
    event.preventDefault();
    if (!win.off() && next >= 0) select(next, 'replace', true);
  });

  return {
    cancelGesture() {
      if (destroyed || gesture.pointer === null) return null;
      const state = { changed: gesture.changed, delivered: win.sceneIndex !== gesture.startIndex };
      invalidateGesture();
      win.selectedIndex = win.sceneIndex;
      render();
      return state;
    },
    update(nextFrames, selectedFrame, nextDisabled = false, tail = [], link = false) {
      if (destroyed) return;
      const nextIndex = nextFrames.findIndex(frame => frame.id === selectedFrame);
      const sameFrames = win.sameFrames(nextFrames, tail, link);
      const active = gesture.pointer !== null;
      if (view.painted() && sameFrames && nextDisabled === win.disabled && nextIndex === win.sceneIndex && (active || nextIndex === win.selectedIndex)) return;
      const echo = active && sameFrames && nextDisabled === win.disabled && nextIndex === win.sceneIndex;
      if (!echo) invalidateGesture();
      if (!sameFrames) { win.setFrames(nextFrames); win.setOutlook(tail, () => { if (!destroyed && win.syncDays()) render(); }, link); }
      if (!echo) win.selectedIndex = nextIndex;
      win.sceneIndex = nextIndex;
      win.disabled = nextDisabled;
      if (!sameFrames) win.syncDays();
      render();
    },
    setTimeZone(next: string) {
      if (destroyed || !win.setTimeZone(next)) return;
      // Days regroup under the pointer: drop the gesture and keep (and commit) the frame it already put on screen.
      if (gesture.pointer !== null) {
        const changed = gesture.changed;
        invalidateGesture();
        win.selectedIndex = win.sceneIndex;
        if (changed && win.sceneIndex >= 0) deliverScene(win.sceneIndex, 'replace');
      }
      win.syncDays();
      render();
    },
    setReadiness(ready: number, total: number, loading = false) {
      if (!destroyed) view.setReadiness(ready, total, loading);
    },
    setHighlightedDays(nextDays) {
      if (!destroyed) view.setHighlightedDays(nextDays);
    },
    setShowing(text) {
      if (!destroyed) view.setShowing(text);
    },
    setRequestedTime(validTime) {
      if (!destroyed) { view.setRequestedTime(validTime); render(); }
    },
    setStale(stale) {
      if (!destroyed) view.root.toggleAttribute('data-stale', stale);
    },
    setStars(stars) {
      if (!destroyed) { view.setStars(stars); render(); }
    },
    refreshPreviews() {
      if (!destroyed) previews?.schedule(paintPreviews);
    },
    setMapCenter(latitude: number, longitude: number) {
      if (destroyed) return;
      // Held during a press: the frozen caps keep their day until release.
      if (gesture.pointer !== null) { pendingCenter = [latitude, longitude]; return; }
      if (win.setCenter(latitude, longitude)) render();
    },
    destroy() {
      if (destroyed) return;
      invalidateGesture();
      destroyed = true;
      ghostRequest = cancelFrame(ghostRequest);
      if (preferTimer !== null) clearTimeout(preferTimer);
      for (const [type, listener] of [['pointermove', movePointer], ['pointerup', releasePointer], ['pointercancel', releasePointer]] as const) doc.removeEventListener(type, listener);
      previews?.destroy([view.loupeCanvas]);
      win.clearSolar();
      view.destroy();
    }
  };
}
