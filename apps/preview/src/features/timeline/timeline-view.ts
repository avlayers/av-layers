import { formatZoneTime, type PointHourStars } from '@av/client';
import { localTimeFromMs } from './day-scale';
import { monotonicStops, ribbonGradient } from './solar-day';
import type { FrameWindow } from './timeline-frame-window';
import { localMs, msToX, segmentAtMs, type WeekScale, type WeekSegment } from './week-scale';
import { starFigure, starSwatch } from '../controls/legend-model';
import { glyphHtml } from '../../ui/glyphs';
import './compact-timeline.css';

/**
 * DOM for the timeline: a date/time readout and one rail over every forecast day (the dock's CSS grid places the
 * two). The selected day is wide with hour ticks; other days are narrow, labelled with their weekday and best ★, and
 * every day is painted in its hours' star colours. This module paints a frame window onto them.
 */
interface TimelineView {
  readonly root: HTMLElement;
  readonly track: HTMLElement;
  render(paint: ViewPaint): void;
  trackWidth(): number;
  /** True once `render` has run. */
  painted(): boolean;
  /** Visible note that the map still shows another hour; empty clears it. */
  setShowing(text: string): void;
  /** Each frame's stars by frame id, with the palette to paint them; `stale` fades them while a new place loads. */
  setStars(stars: StarPaint | null): void;
  /** `Tue 8 · 14:00` for frame `index`. */
  frameLabel(index: number): string;
  /** The hover time bubble at `x` px along the rail, or hidden with null. */
  setGhost(x: number | null, text?: string): void;
  readonly loupeCanvas: HTMLCanvasElement;
  /** Opens the enlarged preview titled for frame `index`, centred on `clientX`, or closes it with null. */
  setDayLoupe(index: number | null, clientX?: number): void;
  setReadiness(ready: number, total: number, loading: boolean): void;
  setHighlightedDays(days: readonly string[] | null): void;
  destroy(): void;
}

export interface StarPaint {
  readonly stars: ReadonlyMap<string, PointHourStars>;
  readonly palette: { readonly colors: readonly string[]; readonly hatch: string | null };
  readonly stale: boolean;
}

interface ViewPaint {
  scale: WeekScale;
  width: number;
  /** Unsnapped playhead instant while a pointer scrubs; null otherwise. */
  scrubMs: number | null;
}

const TICK_HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24] as const;
const TICK_GAP_PX = 18;
const EDGE_PX = 10;
const SNAP_GHOST_MIN_PX = 3.5;
const LOUPE_HALF_PX = 44;
const LABEL_WEEKDAY_PX = 34;
const LABEL_STARS_PX = 26;
/** Two neighbouring frames this close make a held rating for a day's best ★. */
const HELD_MS = 3 * 3_600_000;
const WEEKDAY: Intl.DateTimeFormatOptions = { timeZone: 'UTC', weekday: 'short' };
const LONG_DAY: Intl.DateTimeFormatOptions = { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' };
const MOON_SVG = glyphHtml('moon', { width: 13, height: 13 });

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', WEEKDAY);
const shortDay = (day: string) => `${weekday(day)} ${Number(day.slice(8))}`;
/** `Thu 26 Nov` for a local day key, read as a calendar date. */
const readoutDate = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', LONG_DAY).replace(',', '');
const clockLabel = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const percent = (value: number) => `${Math.round(value * 10000) / 100}%`;
/** An hour's stars as the card and the legend write them (`3½★`), `hazard`, or empty below ½★ or unrated. */
const starsText = (stars: PointHourStars | undefined) => stars === 'hazard' ? 'hazard' : typeof stars === 'number' && stars >= 0.5 ? `${starFigure(stars)}★` : '';

/**
 * The highest rating a day holds across two neighbouring frames, or its one frame on a day that has only one. A hazard,
 * an unrated hour or a gap over 3 h between neighbours breaks the hold, so a lone hour among hazards never labels the day;
 * below ½★ labels nothing, as on the card.
 */
function bestStars(values: readonly { ms: number; stars: PointHourStars }[]): number | null {
  const rated = (stars: PointHourStars | undefined): stars is number => typeof stars === 'number' && stars >= 0.5;
  if (values.length === 1) return rated(values[0]!.stars) ? values[0]!.stars : null;
  let best: number | null = null;
  for (let i = 1; i < values.length; i++) {
    const a = values[i - 1]!, b = values[i]!;
    if (!rated(a.stars) || !rated(b.stars) || b.ms - a.ms > HELD_MS) continue;
    const held = Math.min(a.stars, b.stars);
    if (best === null || held > best) best = held;
  }
  return best;
}

export function createTimelineView(host: HTMLElement, win: FrameWindow, resized: () => void): TimelineView {
  const doc = host.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const root = el('div', 'compact-timeline');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Forecast timeline');
  const readout = el('div', 'ct-readout');
  const dateLabel = el('span', 'ct-date');
  const timeLabel = el('time', 'ct-time');
  const localLabel = el('span', 'ct-time-local', '--:--'), utcLabel = el('span', 'ct-time-utc');
  timeLabel.append(localLabel, utcLabel);
  const note = el('span', 'ct-note');
  note.setAttribute('hidden', '');
  readout.append(dateLabel, timeLabel, note);
  const track = el('div', 'ct-track');
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-orientation', 'horizontal');
  track.setAttribute('aria-label', 'Forecast time');
  track.setAttribute('aria-valuemin', '0');
  const segs = el('div', 'ct-segs');
  const marks = el('div', 'ct-marks');
  const ticks = el('div', 'ct-ticks');
  const selBox = el('div', 'ct-sel');
  const dayFrame = el('div', 'ct-day-frame');
  const snapGhost = el('div', 'ct-snap-ghost');
  const playhead = el('div', 'ct-playhead');
  const loupe = el('div', 'ct-loupe');
  const loupeText = el('span', 'ct-loupe-text');
  loupe.append(loupeText);
  const ghost = el('div', 'ct-ghost');
  const progress = el('div', 'ct-progress');
  const progressBar = el('div', 'ct-progress-bar');
  progress.append(progressBar);
  for (const node of [segs, marks, ticks, selBox, dayFrame, snapGhost, playhead, loupe, ghost, progress]) node.setAttribute('aria-hidden', 'true');
  for (const node of [selBox, dayFrame, snapGhost, playhead, loupe, ghost, progress]) node.setAttribute('hidden', '');
  track.tabIndex = -1;
  track.append(segs, marks, ticks, selBox, dayFrame, snapGhost, playhead, progress, loupe, ghost);

  const dayLoupe = el('div', 'ct-day-loupe');
  const dayLoupeTitle = el('span', 'ct-day-loupe-title');
  const loupeCanvas = el('canvas', 'ct-day-loupe-canvas');
  dayLoupe.append(loupeCanvas, dayLoupeTitle);
  dayLoupe.setAttribute('aria-hidden', 'true');
  dayLoupe.setAttribute('hidden', '');
  root.append(readout, track, dayLoupe);
  host.append(root);

  let highlighted: readonly string[] = [], starPaint: StarPaint | null = null, starRevision = 0;
  let paintedWidth = -1, layoutKey = '', destroyed = false, showing = '';
  let lastScale: WeekScale | null = null;

  function trackWidth(): number {
    const width = track.getBoundingClientRect().width;
    return width > 0 ? width : 320;
  }

  /** Each frame's span on the rail: half way to its neighbours, at most 90 minutes either side. */
  function coverage(index: number): [number, number] {
    const at = win.framesMs[index]!, before = win.framesMs[index - 1], after = win.framesMs[index + 1];
    const half = (gap: number | undefined, other: number | undefined) => Math.min(90 * 60_000, (gap ?? other ?? 3_600_000) / 2);
    const gapBefore = before === undefined ? undefined : at - before, gapAfter = after === undefined ? undefined : after - at;
    return [at - half(gapBefore, gapAfter), at + half(gapAfter, gapBefore)];
  }

  /** A gradient with hard stops over `segment` for its frames' star colours, plus hatch spans for hazard runs. */
  function starFill(segment: WeekSegment, fill: HTMLElement): void {
    const span = segment.endMs - segment.startMs;
    const stops: string[] = [];
    let end = 0;
    const place = (ms: number) => Math.min(1, Math.max(0, (ms - segment.startMs) / span));
    win.framesMs.forEach((ms, index) => {
      const [from, to] = coverage(index);
      if (to <= segment.startMs || from >= segment.endMs) return;
      const stars = starPaint!.stars.get(win.frames[index]!.id) ?? null;
      const x0 = place(from), x1 = place(to);
      if (stars === 'hazard') {
        const hazard = el('span', 'ct-hazard');
        hazard.style.left = percent(x0);
        hazard.style.width = percent(x1 - x0);
        if (starPaint!.palette.hatch) hazard.style.setProperty('--swatch-bg', starPaint!.palette.hatch);
        fill.append(hazard);
        return;
      }
      const color = starSwatch(stars, starPaint!.palette);
      if (!color) return;
      if (x0 > end) stops.push(`transparent ${percent(end)} ${percent(x0)}`);
      stops.push(`${color} ${percent(x0)} ${percent(x1)}`);
      end = x1;
    });
    if (!stops.length) return;
    if (end < 1) stops.push(`transparent ${percent(end)} 100%`);
    fill.style.background = `linear-gradient(90deg, ${stops.join(', ')})`;
  }

  /** The sky ribbon of the selected day under `segment`, for when no stars are known. */
  function skyFill(segment: WeekSegment, fill: HTMLElement): void {
    const sky = win.daySky(win.days[segment.day]?.day ?? '');
    if (!sky) return;
    const span = segment.endMs - segment.startMs, daySpan = sky.endMs - sky.startMs;
    const stops = sky.stops.map(stop => ({ color: stop.color, at: (sky.startMs + stop.at / 100 * daySpan - segment.startMs) / span * 100 }));
    fill.style.background = ribbonGradient(monotonicStops(stops));
  }

  /** Grey spans where no frame reaches. */
  function gaps(segment: WeekSegment, node: HTMLElement): void {
    let cursor = segment.startMs;
    const span = segment.endMs - segment.startMs;
    const push = (from: number, to: number) => {
      if (to - from < 60_000) return;
      const gap = el('span', 'ct-gap');
      gap.style.left = percent((from - segment.startMs) / span);
      gap.style.width = percent((to - from) / span);
      node.append(gap);
    };
    win.framesMs.forEach((_, index) => {
      const [from, to] = coverage(index);
      if (to <= cursor || from >= segment.endMs) return;
      if (from > cursor) push(cursor, from);
      cursor = Math.max(cursor, to);
    });
    if (cursor < segment.endMs) push(cursor, segment.endMs);
  }

  function dayStarValues(day: number, scale: WeekScale): { ms: number; stars: PointHourStars }[] {
    if (!starPaint) return [];
    return (win.days[day]?.indices ?? []).flatMap(index => {
      const ms = win.framesMs[index]!, segment = segmentAtMs(scale, ms);
      return segment?.kind === 'day' && segment.day === day ? [{ ms, stars: starPaint!.stars.get(win.frames[index]!.id) ?? null }] : [];
    });
  }

  function paintSegments(scale: WeekScale): void {
    const width = scale.width || 1;
    segs.toggleAttribute('data-stale', Boolean(starPaint?.stale));
    segs.replaceChildren(...scale.segments.map(segment => {
      const node = el('div', 'ct-seg');
      node.style.left = percent(segment.x0 / width);
      node.style.width = percent((segment.x1 - segment.x0) / width);
      if (segment.folded) {
        node.classList.add('ct-moon');
        node.innerHTML = MOON_SVG;
        return node;
      }
      const group = win.days[segment.day];
      const selected = segment.day === scale.selected;
      if (selected) node.dataset.selected = '';
      if (!group?.indices.length) { node.dataset.empty = ''; return node; }
      const fill = el('div', 'ct-seg-fill');
      node.append(fill);
      if (starPaint) starFill(segment, fill);
      else if (selected) skyFill(segment, fill);
      gaps(segment, fill);
      if (!selected && segment.kind === 'day') {
        const px = segment.x1 - segment.x0;
        node.append(el('span', 'ct-seg-day', px >= LABEL_WEEKDAY_PX ? weekday(group.day) : String(Number(group.day.slice(8)))));
        const best = px >= LABEL_STARS_PX ? bestStars(dayStarValues(segment.day, scale)) : null;
        if (best !== null) node.append(el('span', 'ct-seg-stars', `${starFigure(best)}★`));
      }
      return node;
    }));
  }

  /** The selected day's hour ticks, every 3 h where an open span shows them, at least 18 px apart. */
  function paintTicks(scale: WeekScale): void {
    const day = win.days[scale.selected]?.day;
    let lastX = -Infinity;
    const kept: HTMLElement[] = [], open = scale.segments.filter(segment => segment.day === scale.selected && !segment.folded);
    // A tick against the outline's edge would sit on it.
    const from = (open[0]?.x0 ?? 0) + EDGE_PX, to = (open.at(-1)?.x1 ?? 0) - EDGE_PX;
    for (const hour of day ? TICK_HOURS : []) {
      const ms = localMs(day!, hour * 60, win.timeZone), segment = segmentAtMs(scale, hour === 24 ? ms - 1 : ms);
      if (!segment || segment.folded || segment.day !== scale.selected || ms < segment.startMs || ms > segment.endMs) continue;
      const x = msToX(scale, hour === 24 ? ms - 1 : ms);
      if (x - lastX < TICK_GAP_PX || x < from || x > to) continue;
      lastX = x;
      const tick = el('span', 'ct-tick', String(hour).padStart(2, '0'));
      tick.style.left = percent(x / (scale.width || 1));
      kept.push(tick);
    }
    ticks.replaceChildren(...kept);
  }

  /** Coarse spans (frames more than an hour apart) inside the selected day. */
  function paintCoarse(scale: WeekScale): void {
    const indices = win.days[scale.selected]?.indices ?? [], width = scale.width || 1;
    const nodes: HTMLElement[] = [];
    for (let i = 1; i < indices.length; i++) {
      const from = win.framesMs[indices[i - 1]!]!, to = win.framesMs[indices[i]!]!;
      if (to - from <= 3_600_000) continue;
      const x0 = msToX(scale, from), x1 = msToX(scale, to);
      const span = el('div', 'ct-coarse');
      span.style.left = percent(x0 / width);
      span.style.width = percent((x1 - x0) / width);
      nodes.push(span);
    }
    marks.replaceChildren(...nodes);
  }

  /** An outline round the open spans of `days` (indices into `win.days`). */
  function outline(node: HTMLElement, scale: WeekScale, days: ReadonlySet<number>): void {
    const open = scale.segments.filter(segment => !segment.folded && days.has(segment.day));
    if (!open.length) { node.setAttribute('hidden', ''); return; }
    const x0 = Math.min(...open.map(segment => segment.x0)), x1 = Math.max(...open.map(segment => segment.x1)), width = scale.width || 1;
    node.style.left = percent(x0 / width);
    node.style.width = percent((x1 - x0) / width);
    node.removeAttribute('hidden');
  }

  function paintOutlines(scale: WeekScale): void {
    const shown = new Set(win.days.flatMap((group, index) => group.indices.length && highlighted.includes(group.day) ? [index] : []));
    outline(dayFrame, scale, shown);
    if (shown.size) selBox.setAttribute('hidden', ''); else outline(selBox, scale, new Set([scale.selected]));
  }

  function paintLayout(scale: WeekScale): void {
    const key = [win.revision, win.timeZone, win.centerKey(), scale.selected, Math.round(scale.width), starRevision, highlighted.join(','),
      ...scale.segments.flatMap(segment => [segment.startMs, segment.folded, Math.round(segment.x0 * 10)])].join('|');
    if (key === layoutKey) return;
    layoutKey = key;
    paintSegments(scale);
    paintTicks(scale);
    paintCoarse(scale);
    paintOutlines(scale);
  }

  function hideMarkers(): void {
    for (const node of [playhead, snapGhost, loupe]) node.setAttribute('hidden', '');
  }

  function place(bubble: HTMLElement, x: number, width: number): void {
    const edge = width > LOUPE_HALF_PX * 2 ? LOUPE_HALF_PX : width / 2;
    bubble.style.left = `${Math.round(Math.min(width - edge, Math.max(edge, x)))}px`;
    bubble.removeAttribute('hidden');
  }

  function paintNote(): void {
    note.textContent = showing;
    if (showing) note.removeAttribute('hidden'); else note.setAttribute('hidden', '');
  }

  function paintTime({ scale, width, scrubMs }: ViewPaint): void {
    const frame = win.selectedIndex >= 0 ? win.frames[win.selectedIndex] : undefined;
    const ms = frame ? win.framesMs[win.selectedIndex]! : Number.NaN;
    const local = frame ? localTimeFromMs(ms, win.timeZone) : null;
    if (!frame || !local) {
      localLabel.textContent = '--:--'; utcLabel.textContent = ''; dateLabel.textContent = '';
      timeLabel.removeAttribute('dateTime');
      track.setAttribute('aria-valuetext', 'No forecast time');
      hideMarkers();
      return;
    }
    const clock = formatZoneTime(ms, win.timeZone, 'clock'), split = clock.indexOf(' (');
    const localClock = split < 0 ? clock : clock.slice(0, split);
    localLabel.textContent = localClock;
    dateLabel.textContent = readoutDate(local.day);
    utcLabel.textContent = split < 0 ? '' : clock.slice(split);
    timeLabel.setAttribute('dateTime', frame.validTime);
    const stars = starsText(starPaint?.stars.get(frame.id));
    track.setAttribute('aria-valuetext', `${formatZoneTime(ms, win.timeZone, 'stamp')}${stars ? `, ${stars.replace('★', ' stars')}` : ''}`);
    const frameX = msToX(scale, ms), headX = scrubMs !== null ? msToX(scale, scrubMs) : frameX, w = scale.width || 1;
    playhead.removeAttribute('hidden');
    playhead.style.left = percent(headX / w);
    if (scrubMs !== null && Math.abs(headX - frameX) * width / w >= SNAP_GHOST_MIN_PX) {
      snapGhost.removeAttribute('hidden');
      snapGhost.style.left = percent(frameX / w);
    } else snapGhost.setAttribute('hidden', '');
    if (scrubMs !== null) {
      loupeText.textContent = `${shortDay(local.day)} · ${localClock}`;
      place(loupe, headX * width / w, width);
    } else loupe.setAttribute('hidden', '');
  }

  function render(paint: ViewPaint): void {
    lastScale = paint.scale;
    root.toggleAttribute('data-scrubbing', paint.scrubMs !== null);
    const off = win.off();
    paintLayout(paint.scale);
    paintTime(paint);
    paintedWidth = paint.width;
    track.tabIndex = off ? -1 : 0;
    track.setAttribute('aria-disabled', String(off));
    track.setAttribute('aria-valuemax', String(Math.max(0, win.frames.length - 1)));
    track.setAttribute('aria-valuenow', String(Math.max(0, win.selectedIndex)));
  }

  const resizeObserver = typeof ResizeObserver === 'function' && track.nodeType === 1 ? new ResizeObserver(() => {
    if (!destroyed && Math.abs(trackWidth() - paintedWidth) >= 0.5) resized();
  }) : null;
  resizeObserver?.observe(track);

  return {
    root, track, render, trackWidth, loupeCanvas,
    painted: () => paintedWidth >= 0,
    setShowing(text) {
      if (text === showing) return;
      showing = text;
      paintNote();
    },
    setStars(next) {
      starPaint = next;
      starRevision++;
      if (lastScale) paintLayout(lastScale);
    },
    frameLabel(index) {
      const local = localTimeFromMs(win.framesMs[index] ?? Number.NaN, win.timeZone);
      return local ? `${shortDay(local.day)} · ${clockLabel(local.hour * 60 + local.minute)}` : '';
    },
    setGhost(x, text = '') {
      if (x === null) { ghost.setAttribute('hidden', ''); return; }
      if (ghost.textContent !== text) ghost.textContent = text;
      place(ghost, x, paintedWidth > 0 ? paintedWidth : trackWidth());
    },
    setDayLoupe(index, clientX) {
      const ms = index === null ? Number.NaN : win.framesMs[index] ?? Number.NaN, local = localTimeFromMs(ms, win.timeZone);
      if (!local) { dayLoupe.setAttribute('hidden', ''); return; }
      dayLoupeTitle.textContent = `${readoutDate(local.day)} · ${clockLabel(local.hour * 60 + local.minute)}`;
      dayLoupe.removeAttribute('hidden');
      const box = (dayLoupe.offsetParent as HTMLElement | null)?.getBoundingClientRect?.();
      if (box && clientX !== undefined && box.width > 0) {
        const half = dayLoupe.offsetWidth / 2 + 4;
        dayLoupe.style.left = `${Math.round(Math.min(box.width - half, Math.max(half, clientX - box.left)))}px`;
      }
    },
    setReadiness(ready, total, loading) {
      if (!(total > 0) || (ready >= total && !loading)) {
        progress.setAttribute('hidden', '');
        progress.removeAttribute('aria-busy');
        return;
      }
      const ratio = ready >= total ? 1 : Math.min(1, Math.max(0.06, ready / total));
      progressBar.style.transform = `scaleX(${Math.round(ratio * 1000) / 1000})`;
      if (loading && ready >= total) progress.setAttribute('aria-busy', 'true'); else progress.removeAttribute('aria-busy');
      progress.removeAttribute('hidden');
    },
    setHighlightedDays(next) {
      const days = next ?? [];
      if (days.join(',') === highlighted.join(',')) return;
      highlighted = days;
      if (lastScale) paintLayout(lastScale);
    },
    destroy() {
      destroyed = true;
      resizeObserver?.disconnect();
      root.remove();
    }
  };
}
