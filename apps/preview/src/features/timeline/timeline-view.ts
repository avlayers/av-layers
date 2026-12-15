import { formatZoneTime, type OutlookShiftKit, type PinnedBuild, type PointHourStars } from '@av/client';
import { localTimeFromMs } from './day-scale';
import type { Chip, FrameWindow } from './timeline-frame-window';
import { localMs, msToX, nextDay, spanAtMs, type HourScale, type HourSpan } from './hour-scale';
import { starFigure, starSwatch } from '../controls/legend-model';
import { glyphHtml } from '../../ui/glyphs';
import './compact-timeline.css';

/**
 * DOM for the timeline: a date/time readout, one chip per forecast day, and the selected day's hours (the dock's
 * CSS grid places the readout and the rail). This module paints a frame window onto them.
 */
interface TimelineView {
  readonly root: HTMLElement;
  readonly days: HTMLElement;
  readonly track: HTMLElement;
  render(paint: ViewPaint): void;
  trackWidth(): number;
  /** True once `render` has run. */
  painted(): boolean;
  /** Visible note that the map still shows another hour; empty clears it. */
  setShowing(text: string): void;
  /** Each frame's stars by frame id, with the palette to paint them; `state` clears them while another place loads. */
  setStars(stars: StarPaint | null): void;
  /** `Tue 8 · 14:00` for frame `index`. */
  frameLabel(index: number): string;
  /** The hover time bubble at `x` px along the hour track, or hidden with null. */
  setGhost(x: number | null, text?: string): void;
  readonly loupeCanvas: HTMLCanvasElement;
  /** Opens the enlarged preview titled for frame `index`, centred on `clientX`, or closes it with null. */
  setDayLoupe(index: number | null, clientX?: number): void;
  setReadiness(ready: number, total: number, loading: boolean): void;
  setHighlightedDays(days: readonly string[] | null): void;
  destroy(): void;
}

export interface StarPaint {
  /** Eligible point frames and the scheduled step to each, in ms. */
  readonly windowSteps?: ReadonlyMap<string, number> | undefined;
  readonly stars: ReadonlyMap<string, PointHourStars>;
  readonly palette: { readonly colors: readonly string[]; readonly hatch: string | null };
  readonly state: 'ready' | 'loading' | 'unavailable';
  /** The previous run (`build`) and its stars at the same place, beside the build `stars` come from (`now`): outlook chips mark changed days. */
  readonly previous?: {
    readonly now: PinnedBuild; readonly build: PinnedBuild; readonly stars: ReadonlyMap<string, PointHourStars>;
    /** The comparison and its words, loaded with the read (`outlookShiftKit`). */
    readonly kit: OutlookShiftKit;
  } | undefined;
}

interface ViewPaint {
  scale: HourScale;
  width: number;
  /** Pointer x along the hour track while an hour drag is moving; null hides the bubble. */
  loupeX: number | null;
}

const LOUPE_HALF_PX = 44;
/** A 3-hourly frame's reach either side: the most any frame covers. */
const HALF_STEP_MS = 90 * 60_000;
/** The afternoon link needs this much empty track; twice this shows its long label. */
const MORE_PX = 64;
/** A two-digit hour label's width with a gap: below it, labels thin out. */
const LABEL_PX = 22;
/** A chip this wide shows `Mon 7`; below that, `Mo` (`Mo 14` from 40 px, else `14`, when the weekday repeats). */
const CHIP_DAY_PX = 52;
const CHIP_REPEAT_PX = 40;
const CHIP_NUM_PX = 22;
/** The link chip's width: `GFS ›` in 11.5 px bold plus padding. */
const LINK_PX = 48;
const WEEKDAY: Intl.DateTimeFormatOptions = { timeZone: 'UTC', weekday: 'short' };
const LONG_DAY: Intl.DateTimeFormatOptions = { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' };
const MOON_SVG = glyphHtml('moon', { width: 11, height: 11 });

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', WEEKDAY);
const shortDay = (day: string) => `${weekday(day)} ${Number(day.slice(8))}`;
/** `Thu 26 Nov` for a local day key, read as a calendar date. */
const readoutDate = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', LONG_DAY).replace(',', '');
const clockLabel = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const percent = (value: number) => `${Math.round(value * 10000) / 100}%`;
/** An hour's stars as the card and the legend write them (`3½★`), `hazard`, or empty below ½★ or unrated. */
const starsText = (stars: PointHourStars | undefined) => stars === 'hazard' ? 'hazard' : typeof stars === 'number' && stars >= 0.5 ? `${starFigure(stars)}★` : '';

/**
 * Ink that reads on a star swatch. The cut is the one in `tier-colours.ts`: relative luminance above 0.22 takes
 * dark ink. Returns a token, or null when `color` is not an rgb function (the cell keeps its soft text).
 */
function inkOn(color: string): string | null {
  const channels = color.match(/\d+(?:\.\d+)?/g);
  if (!channels || channels.length < 3) return null;
  const lin = (channel: number) => { const c = channel / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const [r, g, b] = channels.slice(0, 3).map(value => lin(Number(value)));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.22 ? 'var(--av-ink)' : 'var(--av-text-inverse)';
}

export function createTimelineView(host: HTMLElement, win: FrameWindow, resized: () => void): TimelineView {
  const doc = host.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  // Label widths grow with the reader's text scaling (Android font size, a minimum font size): thin labels out sooner.
  const textScale = (() => {
    const probe = doc.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;font-size:16px';
    host.append(probe);
    const px = parseFloat(doc.defaultView?.getComputedStyle?.(probe).fontSize ?? '');
    probe.remove();
    return Math.max(1, (px || 16) / 16);
  })();

  const root = el('div', 'compact-timeline');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Forecast timeline');
  const readout = el('div', 'ct-readout');
  const dateLabel = el('span', 'ct-date');
  const timeLabel = el('time', 'ct-time');
  const localLabel = el('span', 'ct-time-local', '--:--'), utcLabel = el('span', 'ct-time-utc');
  // The slider's value text carries the full stamp; this cue is for the eye.
  utcLabel.setAttribute('aria-hidden', 'true');
  timeLabel.append(localLabel, utcLabel);
  const note = el('span', 'ct-note');
  note.setAttribute('hidden', '');
  readout.append(dateLabel, timeLabel, note);
  const rail = el('div', 'ct-rail');
  // Map chips are hidden from assistive tech (the slider steps their hours); outlook chips are buttons.
  const days = el('div', 'ct-days');
  const track = el('div', 'ct-track');
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-orientation', 'horizontal');
  track.setAttribute('aria-label', 'Forecast time');
  track.setAttribute('aria-valuemin', '0');
  const cells = el('div', 'ct-cells');
  const playhead = el('div', 'ct-playhead');
  const loupe = el('div', 'ct-loupe');
  const loupeText = el('span', 'ct-loupe-text');
  loupe.append(loupeText);
  const ghost = el('div', 'ct-ghost');
  const progress = el('div', 'ct-progress');
  const progressBar = el('div', 'ct-progress-bar');
  progress.append(progressBar);
  for (const node of [cells, playhead, loupe, ghost, progress]) node.setAttribute('aria-hidden', 'true');
  for (const node of [playhead, loupe, ghost, progress]) node.setAttribute('hidden', '');
  track.tabIndex = -1;
  track.append(cells, playhead, progress, loupe, ghost);
  // The afternoon link: an outlook day's opener (`data-outlook`) placed in the empty track of the day the map ends.
  const more = el('button', 'ct-more');
  more.type = 'button';
  more.dataset.outlook = '';
  rail.append(days, track, more);

  const dayLoupe = el('div', 'ct-day-loupe');
  const dayLoupeTitle = el('span', 'ct-day-loupe-title');
  const loupeCanvas = el('canvas', 'ct-day-loupe-canvas');
  dayLoupe.append(loupeCanvas, dayLoupeTitle);
  dayLoupe.setAttribute('aria-hidden', 'true');
  dayLoupe.setAttribute('hidden', '');
  root.append(readout, rail, dayLoupe);
  host.append(root);

  let highlighted: readonly string[] = [], starPaint: StarPaint | null = null, starRevision = 0;
  let paintedWidth = -1, layoutKey = '', destroyed = false, showing = '';
  let lastScale: HourScale | null = null;
  /** Date and UTC text the cue was fitted for (width changes reach `readoutObserver`); pending = the cue on screen, fitted when the note hides. */
  let utcFitKey = '', utcPendingKey = '';
  /** The outlook chip holding the tab stop. */
  let rovingDay = '';

  function trackWidth(): number {
    const width = track.getBoundingClientRect().width;
    return width > 0 ? width : 320;
  }

  /** Each frame's span: half way to its neighbours, at most 90 minutes either side. */
  function coverage(index: number): [number, number] {
    const at = win.framesMs[index]!, before = win.framesMs[index - 1], after = win.framesMs[index + 1];
    const half = (gap: number | undefined, other: number | undefined) => Math.min(HALF_STEP_MS, (gap ?? other ?? 3_600_000) / 2);
    const gapBefore = before === undefined ? undefined : at - before, gapAfter = after === undefined ? undefined : after - at;
    return [at - half(gapBefore, gapAfter), at + half(gapAfter, gapBefore)];
  }

  function placeBox(node: HTMLElement, span: HourSpan, width: number): void {
    node.style.left = percent(span.x0 / width);
    node.style.width = percent((span.x1 - span.x0) / width);
  }

  /** Hard stops for one day's frames, map frames then point-only (tail) ones, plus hatch marks for hazards. */
  function paintLane(chip: Chip): HTMLElement | null {
    if (!starPaint) return null;
    const groupDay = chip.day, start = localMs(groupDay, 0, win.timeZone), end = localMs(nextDay(groupDay), 0, win.timeZone), span = end - start || 1;
    const lane = el('span', 'ct-lane'), stops: string[] = [];
    let cursor = 0, marks = 0;
    const place = (ms: number) => Math.min(1, Math.max(0, (ms - start) / span));
    // Tail frames are 3-hourly.
    const spans = [...chip.indices.map(index => [win.frames[index]!.id, ...coverage(index)] as const),
      ...chip.tail.map(frame => [frame.id, frame.ms - HALF_STEP_MS, frame.ms + HALF_STEP_MS] as const)];
    for (const [id, from, to] of spans) {
      const x0 = place(from), x1 = place(to);
      if (x1 <= x0) continue;
      const stars = starPaint.stars.get(id) ?? null;
      if (stars === 'hazard') {
        const mark = el('span', 'ct-hazard');
        mark.style.left = percent(x0);
        mark.style.width = percent(x1 - x0);
        if (starPaint.palette.hatch) mark.style.setProperty('--swatch-bg', starPaint.palette.hatch);
        lane.append(mark);
        marks++;
        continue;
      }
      const color = starSwatch(stars, starPaint.palette);
      if (!color) continue;
      if (x0 > cursor) stops.push(`transparent ${percent(cursor)} ${percent(x0)}`);
      // An outlook day's stars are faint; its storm hatch keeps full ink.
      stops.push(`${chip.outlook ? `color-mix(in srgb, ${color} 60%, transparent)` : color} ${percent(x0)} ${percent(x1)}`);
      cursor = x1;
    }
    if (!stops.length && !marks) return null;
    if (stops.length) {
      if (cursor < 1) stops.push(`transparent ${percent(cursor)} 100%`);
      lane.style.background = `linear-gradient(90deg, ${stops.join(', ')})`;
    }
    return lane;
  }

  function paintSwatch(cell: HTMLElement, stars: PointHourStars | null): void {
    if (!starPaint || stars === null) return;
    if (stars === 'hazard') {
      cell.dataset.hazard = '';
      if (starPaint.palette.hatch) cell.style.setProperty('--swatch-bg', starPaint.palette.hatch);
      return;
    }
    const color = starSwatch(stars, starPaint.palette);
    if (!color) return;
    cell.style.setProperty('--swatch-bg', color);
    const ink = inkOn(color);
    if (ink) cell.style.setProperty('--swatch-ink', ink);
  }

  function labelEvery(scale: HourScale): number {
    const indices = win.days[scale.day]?.indices ?? [];
    const open = indices.filter(index => { const span = spanAtMs(scale, win.framesMs[index]!); return span && !span.folded; }).length;
    const width = scale.spans.filter(span => !span.folded).reduce((sum, span) => sum + span.x1 - span.x0, 0);
    const cell = open ? width / open : 0;
    const label = LABEL_PX * textScale;
    if (cell >= label) return 1;
    if (cell * 2 >= label) return 2;
    if (cell * 3 >= label) return 3;
    return 6;
  }

  /** A name that starts with the chip's visible label as a whole word ('Th' is not 'Thursday'), so voice control finds it. */
  const spoken = (label: string, name: string): string => !label || name.startsWith(label) && !/\w/.test(name.charAt(label.length)) ? name : `${label}, ${name}`;

  /**
   * `Sa`, or for a weekday an earlier chip already shows, `Sa 19` (`19` under `CHIP_REPEAT_PX`). The link chip reads
   * `GFS` (`›` comes from CSS) and takes no date: it opens GFS's later days, not a day of this build.
   */

  function chipLabels(slot: number): string[] {
    const seen = new Set<string>();
    return win.chips.map(({ day, link }) => {
      if (link) return 'GFS';
      if (slot >= CHIP_DAY_PX * textScale) return shortDay(day);
      if (slot < CHIP_NUM_PX * textScale) return '';
      const short = weekday(day).slice(0, 2), repeat = seen.has(short);
      seen.add(short);
      return !repeat ? short : slot >= CHIP_REPEAT_PX * textScale ? `${short} ${Number(day.slice(8))}` : String(Number(day.slice(8)));
    });
  }

  function paintDays(scale: HourScale): void {
    // The link chip (always last) takes `LINK_PX`; the day chips share the rest.
    const width = scale.width || 1, link = win.chips.at(-1)?.link, count = win.chips.length - (link ? 1 : 0) || 1;
    const slot = (width - (link ? LINK_PX : 0)) / count, labels = chipLabels(slot), active = doc.activeElement as HTMLElement | null;
    // A repaint replaces the chips: focus and the tab stop stay on their outlook day.
    const focused = active && days.contains(active) ? active.dataset.day : undefined;
    if (!win.chips.some(chip => chip.outlook && chip.day === rovingDay)) rovingDay = win.chips.find(chip => chip.outlook)?.day ?? '';
    days.replaceChildren(...win.chips.map((group, index) => {
      const chip = el(group.outlook ? 'button' : 'div', 'ct-chip') as HTMLButtonElement;
      if (index === scale.day) chip.dataset.selected = '';
      if (!group.indices.length && !group.outlook) chip.dataset.empty = '';
      if (highlighted.includes(group.day)) chip.dataset.highlight = '';
      chip.append(el('span', 'ct-chip-label', labels[index]));
      // An outlook chip keeps a faint bar while its stars load or are missing, so it never looks disabled; the link has none.
      const lane = group.link ? null : paintLane(group) ?? (group.outlook ? el('span', 'ct-lane') : null);
      if (lane) chip.append(lane);
      if (!group.outlook) { chip.setAttribute('aria-hidden', 'true'); return chip; }
      chip.type = 'button';
      chip.dataset.outlook = '';
      chip.dataset.day = group.day;
      chip.disabled = win.off();
      chip.tabIndex = group.day === rovingDay ? 0 : -1;
      const { name, title, mark, description } = win.outlookLabel(group, starPaint);
      chip.setAttribute('aria-label', spoken(labels[index]!, name));
      chip.title = title;
      // Marked, its title's change is already in the name: the description stays the plain title, read once without `★`.
      if (mark) { chip.dataset.shift = mark; chip.setAttribute('aria-description', description!); }
      if (group.link) chip.dataset.link = '';
      return chip;
    }));
    if (focused) ([...days.children] as HTMLElement[]).find(chip => chip.dataset.day === focused)?.focus({ preventScroll: true });
    days.toggleAttribute('data-stale', starPaint?.state === 'loading');
  }

  function paintHours(scale: HourScale): void {
    const width = scale.width || 1, step = labelEvery(scale), nodes: HTMLElement[] = [];
    for (const span of scale.spans) {
      if (span.folded) {
        const cap = el('div', 'ct-cap');
        cap.dataset.start = String(span.startMs);
        placeBox(cap, span, width);
        cap.innerHTML = MOON_SVG;
        nodes.push(cap);
        continue;
      }
      const band = el('div', 'ct-band');
      placeBox(band, span, width);
      nodes.push(band);
    }
    let bracket: HTMLElement | undefined, start = 0, previous = -1;
    for (const index of win.days[scale.day]?.indices ?? []) {
      const ms = win.framesMs[index]!, span = spanAtMs(scale, ms);
      if (!span || span.folded || ms < span.startMs) continue;
      const [from, to] = coverage(index);
      const x0 = msToX(scale, Math.max(span.startMs, from)), x1 = msToX(scale, Math.min(span.endMs, to));
      if (x1 - x0 < 1) continue;
      const cell = el('div', 'ct-cell');
      cell.dataset.index = String(index);
      cell.style.left = percent(x0 / width);
      cell.style.width = percent((x1 - x0) / width);
      const id = win.frames[index]!.id;
      paintSwatch(cell, starPaint?.stars.get(id) ?? null);
      const cadence = starPaint?.state === 'ready' && starPaint.windowSteps?.get(id);
      if (cadence) {
        const prior = win.framesMs[previous];
        if (!bracket || previous + 1 !== index || prior === undefined || prior < span.startMs || ms - prior > cadence) {
          bracket = el('div', 'ct-window');
          start = x0;
          bracket.style.left = percent(start / width);
          nodes.push(bracket);
        }
        bracket.style.width = percent((x1 - start) / width);
        previous = index;
      }
      const local = localTimeFromMs(ms, win.timeZone);
      if (local && local.hour % step === 0 && x1 - x0 >= 14 * textScale) cell.textContent = String(local.hour).padStart(2, '0');
      nodes.push(cell);
    }
    cells.replaceChildren(...nodes);
    // The link fits its label in the track after the map's last hour, which ends the day's track (the day has no evening
    // frames to fold into a night cap); the rest of the track stays the track's.
    const chip = win.chips[scale.day], last = chip?.indices.at(-1), x = last === undefined ? width : msToX(scale, coverage(last)[1]);
    const free = width - x;
    if (!more.toggleAttribute('hidden', !chip?.afternoon || free < MORE_PX * textScale)) {
      more.dataset.day = chip!.day;
      more.disabled = win.off();
      more.style.left = percent(x / width);
      more.style.maxWidth = percent(free / width);
      more.textContent = free < 2 * MORE_PX * textScale ? 'Outlook' : 'Afternoon: outlook';
      const label = win.outlookLabel(chip!, null);
      more.title = label.title;
      const day = label.name.split(',')[0]!;
      more.setAttribute('aria-label', more.textContent === 'Outlook' ? `Outlook, ${day} afternoon` : `${more.textContent}, ${day}`);
    }
    cells.toggleAttribute('data-stale', starPaint?.state === 'loading');
  }

  function paintSelection(scale: HourScale): void {
    const index = win.selectedIndex, ms = index >= 0 ? win.framesMs[index] : undefined;
    const span = ms !== undefined ? spanAtMs(scale, ms) : undefined;
    const onThisDay = Boolean(span && ms !== undefined && ms >= span.startMs && win.days[scale.day]?.indices.includes(index));
    for (const child of cells.children) {
      const node = child as HTMLElement;
      const selected = onThisDay && (node.dataset.index === String(index) || (span!.folded && node.dataset.start === String(span!.startMs)));
      if (selected) node.dataset.selected = '';
      else delete node.dataset.selected;
    }
    if (!onThisDay || !span) { playhead.setAttribute('hidden', ''); return; }
    const head = span.folded ? (span.x0 + span.x1) / 2 : (msToX(scale, Math.max(span.startMs, coverage(index)[0])) + msToX(scale, Math.min(span.endMs, coverage(index)[1]))) / 2;
    playhead.style.left = percent(head / (scale.width || 1));
    playhead.removeAttribute('hidden');
  }

  function paintLayout(scale: HourScale): void {
    const key = [win.revision, win.timeZone, win.centerKey(), scale.day, Math.round(scale.width), starRevision, highlighted.join(','),
      win.chips.map(chip => `${chip.day}:${chip.indices.length}:${chip.outlook ? 'o' : ''}${chip.tail.length}`).join(','),
      // Only outlook buttons and the links repaint when the rail turns off.
      win.chips.some(chip => chip.tail.length || chip.link) && win.off(),
      ...scale.spans.flatMap(span => [span.startMs, span.folded ? 1 : 0, Math.round(span.x0)])].join('|');
    if (key === layoutKey) return;
    layoutKey = key;
    paintDays(scale);
    paintHours(scale);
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

  // Measured, not guessed from the width: text scaling and the readout's neighbours decide whether `(04:00 UTC)` fits.
  function fitUtc(): void {
    // Hidden: setShowing('') and the readout observer measure again once it shows.
    if (destroyed || typeof utcLabel.getClientRects !== 'function' || !utcLabel.getClientRects().length) return;
    timeLabel.removeAttribute('data-utc-short');
    // Wrapped onto the clipped second line, or cut at the right edge.
    const cue = utcLabel.getBoundingClientRect(), box = timeLabel.getBoundingClientRect();
    timeLabel.toggleAttribute('data-utc-short', cue.top >= box.bottom - 1 || cue.right > box.right + 1);
  }

  function paintTime({ scale, width, loupeX }: ViewPaint): void {
    const frame = win.selectedIndex >= 0 ? win.frames[win.selectedIndex] : undefined;
    const ms = frame ? win.framesMs[win.selectedIndex]! : Number.NaN;
    paintNote();
    const local = frame ? localTimeFromMs(ms, win.timeZone) : null;
    if (!frame || !local) {
      localLabel.textContent = '--:--'; utcLabel.textContent = ''; utcLabel.dataset.short = ''; utcFitKey = utcPendingKey = ''; dateLabel.textContent = '';
      timeLabel.removeAttribute('dateTime');
      track.setAttribute('aria-valuetext', 'No forecast time');
      loupe.setAttribute('hidden', '');
      return;
    }
    const clock = formatZoneTime(ms, win.timeZone, 'clock'), split = clock.indexOf(' (');
    const localClock = split < 0 ? clock : clock.slice(0, split);
    localLabel.textContent = localClock;
    dateLabel.textContent = readoutDate(local.day);
    utcLabel.textContent = split < 0 ? '' : clock.slice(split);
    // `04Z` (`0415Z` off the hour) where the screen is too narrow for `(04:00 UTC)` (compact-timeline.css).
    const minutes = clock.slice(split + 5, split + 7);
    utcLabel.dataset.short = split < 0 ? '' : `${clock.slice(split + 2, split + 4)}${minutes === '00' ? '' : minutes}Z`;
    const fitKey = `${dateLabel.textContent}|${utcLabel.textContent.length}`;
    utcPendingKey = fitKey;
    // While the note covers the cue, no layout read on each scrub step.
    if (!showing && fitKey !== utcFitKey) { utcFitKey = fitKey; fitUtc(); }
    timeLabel.setAttribute('dateTime', new Date(ms).toISOString());
    const stars = starsText(starPaint?.stars.get(frame.id));
    const windowLabel = starPaint?.state === 'ready' && starPaint.windowSteps?.has(frame.id) && !spanAtMs(scale, ms)?.folded ? ', 3+ star window' : '';
    track.setAttribute('aria-valuetext', `${formatZoneTime(ms, win.timeZone, 'stamp')}${stars ? `, ${stars.replace('★', ' stars')}` : ''}${windowLabel}`);
    if (loupeX !== null) {
      loupeText.textContent = `${shortDay(local.day)} · ${localClock}`;
      place(loupe, loupeX, width > 0 ? width : scale.width);
    } else loupe.setAttribute('hidden', '');
  }

  function render(paint: ViewPaint): void {
    lastScale = paint.scale;
    root.toggleAttribute('data-scrubbing', paint.loupeX !== null);
    const off = win.off();
    paintLayout(paint.scale);
    paintSelection(paint.scale);
    paintTime(paint);
    paintedWidth = paint.width;
    track.tabIndex = off ? -1 : 0;
    for (const node of [track, days]) node.setAttribute('aria-disabled', String(off));
    track.setAttribute('aria-valuemax', String(Math.max(0, win.frames.length - 1)));
    track.setAttribute('aria-valuenow', String(Math.max(0, win.selectedIndex)));
  }

  // One tab stop for the outlook chips (`rovingDay`): ←/→ move it, and focus, to the neighbouring one, Home and End
  // to the first and last. Arrows stop at the ends and never reach the map's hour keys.
  days.addEventListener('keydown', event => {
    const key = (event as KeyboardEvent).key, chip = event.target as HTMLElement;
    if (chip.dataset.outlook === undefined || !/^(Arrow|Home$|End$)/.test(key)) return;
    event.preventDefault();
    const group = ([...days.children] as HTMLElement[]).filter(node => node.dataset.outlook !== undefined), at = group.indexOf(chip);
    const next = group[key === 'Home' ? 0 : key === 'End' ? group.length - 1 : Math.max(0, Math.min(group.length - 1, at + (key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0)))]!;
    chip.tabIndex = -1;
    next.tabIndex = 0;
    rovingDay = next.dataset.day!;
    next.focus({ preventScroll: true });
  });

  const resizeObserver = typeof ResizeObserver === 'function' && track.nodeType === 1 ? new ResizeObserver(() => {
    if (!destroyed && Math.abs(trackWidth() - paintedWidth) >= 0.5) resized();
  }) : null;
  resizeObserver?.observe(track);
  const readoutObserver = typeof ResizeObserver === 'function' && readout.nodeType === 1 ? new ResizeObserver(fitUtc) : null;
  readoutObserver?.observe(readout);
  void doc.fonts?.ready.then(fitUtc);

  return {
    root, days, track, render, trackWidth, loupeCanvas,
    painted: () => paintedWidth >= 0,
    setShowing(text) {
      if (text === showing) return;
      showing = text;
      paintNote();
      if (!text) { utcFitKey = utcPendingKey; fitUtc(); }
    },
    setStars(next) {
      starPaint = next && next.state === 'ready' ? next : next && { ...next, stars: new Map() };
      root.dataset.stars = next?.state ?? 'unavailable';
      track.setAttribute('aria-busy', String(next?.state === 'loading'));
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
      const nextDays = next ?? [];
      if (nextDays.join(',') === highlighted.join(',')) return;
      highlighted = nextDays;
      if (lastScale) paintLayout(lastScale);
    },
    destroy() {
      destroyed = true;
      resizeObserver?.disconnect();
      readoutObserver?.disconnect();
      root.remove();
    }
  };
}
