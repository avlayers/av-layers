import { localMs, nextDay } from '@av/client';
import { starFigure, starSwatch } from '../layers/bands';
import { HAZARD_GLYPH, HAZARD_WORD, type HazardCause } from '../features/point/hazard-items';
import { localTimeFromMs, nearestFrameIndexForDay } from '../features/timeline/day-scale';
import { stepDayIndex, stepFrameIndex } from '../features/timeline/steps';
import type { Clock, ClockOptions, StarPaint } from '../features/timeline/timeline-types';
import { createFrameWindow, type Chip } from '../features/timeline/timeline-frame-window';
import { prefersReducedMotion } from '../platform/layout';
import { glyphElement } from '../ui/glyphs';
import { CLOCK_CANCEL_UP_PX, TAPE_TAP_PX, VELOCITY_ALPHA, VELOCITY_STALE_MS, WEEK_TAP_PX } from './gesture-tokens';

/** Writes that leave an equal value alone: the Clock is told the same thing many times a second while the map loads. Flags go through `toggleAttribute`, which does the same. */
const text = (node: Element, value: string): void => { if (node.textContent !== value) node.textContent = value; };
/** By the value last written here, not the browser's reading of it, which it may spell differently. */
const styled = new WeakMap<HTMLElement | SVGElement, Map<string, string>>();
const css = (node: HTMLElement | SVGElement, name: string, value: string): void => {
  let last = styled.get(node);
  if (!last) styled.set(node, last = new Map());
  if (last.get(name) === value) return;
  last.set(name, value);
  node.style.setProperty(name, value);
};
const attr = (node: Element, name: string, value: string | null): void => {
  if (node.getAttribute(name) === value) return;
  if (value === null) node.removeAttribute(name); else node.setAttribute(name, value);
};

/** Time to tape pixels and back: `x(ms)` and its inverse `ms(px)`. */
type Scale = { x(ms: number): number; ms(px: number): number };
/** A rated storm-risk strip or a blocked run with a known or unknown cause. */
type Mark = [x0: number, x1: number, cause: HazardCause | 'risk' | 'unknown'];
const ICON_PX = 14;
const causeIcon = (doc: Document, cause: HazardCause | 'unknown') => {
  const glyph = cause === 'unknown' ? 'warn' : HAZARD_GLYPH[cause];
  const color = glyph === 'rain' ? '--av-link' : glyph === 'gust' ? '--av-launch' : glyph === 'wind-low' || glyph === 'wind-aloft' ? '--av-text-warn' : '--av-text-error';
  return glyphElement(doc, glyph, { width: ICON_PX, height: ICON_PX, color: `var(${color})` });
};
/** A day on the week bar: its star lane is painted at the width last read, on the day's own scale (`px` wide). */
type Lane = { chip: Chip; button: HTMLElement; lane: HTMLElement; name: HTMLElement; full: string; short: string; end: number; width: number; scale: Scale; px: number };

const HOUR_MS = 3_600_000;
/** A frame's reach either side on the ribbon: the most any frame covers (3-hourly). */
const HALF_STEP_MS = 1.5 * HOUR_MS;
/**
 * Tape scale, px an hour: a day's light span (sunrise - 1 h to sunset + 1 h, on whole local hours) at `DAY_PX`, its
 * night folded to `NIGHT_PX`. About a winter day and a half across a phone; a summer day across one.
 */
const DAY_PX = 18, NIGHT_PX = 6;
const TAP_PX = TAPE_TAP_PX;
/** A press on the week bar moves this far before it scrubs: a day tap under a moving thumb stays a tap. */
const WEEK_TAP = WEEK_TAP_PX;
/** A day chip this wide carries `Thu 17`; a narrower one `Th`. */
const WIDE_CHIP_PX = 64;
/** A touch that slides up this far before it scrubs abandons the press. */
const CANCEL_UP_PX = CLOCK_CANCEL_UP_PX;
/** The tape rests this long before the days' frames are asked for. */
const WARM_REST_MS = 150;
/** Wheel travel to tape travel: one mouse notch (100 px) is 28 px, about an hour and a half of daylight. */
const WHEEL_GAIN = 0.28;

const el = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = doc.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * The Clock (`Clock`), drawn as one continuous time tape under a
 * fixed needle. The tape scrolls through every map frame of the run without paging; a ribbon carries each hour's stars
 * (hazard runs underlined), nights dim, and the week bar under it taps to a day. A drag that starts on either strip
 * moves the tape the same way, so a thumb that lands low never turns time round. The selected frame is the one
 * nearest the needle.
 */
export function createClock(host: HTMLElement, options: ClockOptions): Clock {
  const doc = host.ownerDocument, view = doc.defaultView!;
  const win = createFrameWindow(options);
  let paint: StarPaint | null = null, told = false, highlighted: readonly string[] | null = null, destroyed = false;
  /** The time under the needle; the selected frame's own time at rest. */
  let needleMs = 0, originMs = 0, endMs = 0, scale = scaleOver([]);
  let motion = 0, pending = 0, pendingIndex = -1, warmTimer = 0, wheelRest = 0, nowTimer = 0;
  /** The scene's hour when the gesture in progress began; null at rest. */
  let gestureStart: number | null = null;
  /** An hour reached the map uncommitted (`'none'`) since the last commit: the gesture owes one. */
  let owed = false;
  let chips: HTMLElement[] = [], lanes: Lane[] = [], band: HTMLElement | null = null, laneWidth = 0, placedDay = '', metrics: { tape: number; needle: number; start: number; end: number; day: number; left: number } | null = null;
  let drag: { id: number; x: number; ms: number; moved: number; lastX: number; lastT: number; v: number; week: boolean; y: number } | null = null;

  host.replaceChildren();
  host.classList.add('ck');
  const read = el(doc, 'div', 'ck-read');
  const dayText = el(doc, 'span', 'ck-date'), timeText = el(doc, 'strong', 'ck-time'), utcText = el(doc, 'span', 'ck-utc'), note = el(doc, 'span', 'ck-note');
  // The stars of the hour under the needle: the ribbon's colour as a figure, and a storm in its kept slot after it.
  const starText = el(doc, 'span', 'ck-stars'), figureText = el(doc, 'span', 'ck-figure');
  starText.setAttribute('aria-hidden', 'true');
  const stormIcon = glyphElement(doc, 'storm', { class: 'ck-storm', width: ICON_PX, height: ICON_PX });
  starText.append(figureText, stormIcon);
  let selectedCause: HazardCause | undefined;
  function showCause(cause?: HazardCause): void {
    if (cause === selectedCause) return;
    selectedCause = cause;
    starText.lastElementChild!.replaceWith(cause ? causeIcon(doc, cause) : stormIcon);
    attr(starText, 'title', cause ? HAZARD_WORD[cause] : null);
  }
  const now = el(doc, 'button', 'ck-now', 'Now');
  now.type = 'button';
  now.title = 'Back to the current hour';
  read.append(dayText, timeText, utcText, note, starText, now);
  const tape = el(doc, 'div', 'ck-tape');
  tape.tabIndex = 0;
  tape.setAttribute('role', 'slider');
  tape.setAttribute('aria-label', 'Forecast time');
  const track = el(doc, 'div', 'ck-track'), needle = el(doc, 'i', 'ck-needle'), readyLine = el(doc, 'i', 'ck-ready');
  tape.append(track, needle, readyLine);
  const week = el(doc, 'div', 'ck-week');
  week.setAttribute('role', 'group');
  week.setAttribute('aria-label', 'Forecast days');
  const bracket = el(doc, 'i', 'ck-bracket');
  /**
   * The chosen day's light-span hours as cells (`.ck-cells > .ck-cell[data-index]`): the glide
   * view marks each with its reach and warms that hour's wind, so a scrub across them redraws at once.
   */
  const hourCells = el(doc, 'div', 'ck-cells');
  function cells(day: string): void {
    const group = win.days.find(item => item.day === day), [from, to] = dayParts(day)[1] ?? [-Infinity, Infinity];
    hourCells.replaceChildren(...(group?.indices ?? []).flatMap(index => {
      const ms = win.framesMs[index]!, step = (win.framesMs[index + 1] ?? ms + HOUR_MS) - ms;
      if (ms < from || ms > to) return [];
      const cell = el(doc, 'i', 'ck-cell');
      cell.dataset.index = String(index);
      cell.style.left = `${x(ms - step / 2) + 1}px`;
      cell.style.width = `${Math.max(2, x(ms + step / 2) - x(ms - step / 2) - 2)}px`;
      return [cell];
    }));
  }
  host.append(read, tape, week);

  /** A day's spans `[from, to, px an hour]`: night, light, night; a day with no fold (no centre, or the sun up or down all day) is light. */
  function dayParts(day: string): [number, number, number][] {
    const start = localMs(day, 0, win.timeZone), end = localMs(nextDay(day), 0, win.timeZone), light = win.dayLight(day);
    if (!light) return [[start, end, DAY_PX]];
    const onHour = (ms: number, round: (value: number) => number) => Math.max(start, Math.min(end, start + round((ms - start) / HOUR_MS) * HOUR_MS));
    const from = onHour(light.sunrise - HOUR_MS, Math.floor), to = onHour(light.sunset + HOUR_MS, Math.ceil);
    return [[start, from, NIGHT_PX], [from, to, DAY_PX], [to, end, NIGHT_PX]];
  }
  const x = (ms: number) => scale.x(ms), msAt = (px: number) => scale.ms(px);
  /** The scale over consecutive `days`, from the first one's midnight; past either end it runs on at the end span's rate. */
  function scaleOver(days: readonly string[]): Scale {
    const at: number[] = [], px: number[] = [], rate: number[] = [];
    let sum = 0;
    for (const day of days) for (const [from, to, perHour] of dayParts(day)) {
      if (to <= from) continue;
      at.push(from); px.push(sum); rate.push(perHour / HOUR_MS);
      sum += (to - from) * perHour / HOUR_MS;
    }
    if (!at.length) { at.push(0); px.push(0); rate.push(DAY_PX / HOUR_MS); }
    // A walk: under 70 spans on a 16-day run.
    const span = (list: readonly number[], value: number) => {
      let i = 0;
      while (list[i + 1]! <= value) i++;
      return i;
    };
    return {
      x: ms => { const i = span(at, ms); return px[i]! + (ms - at[i]!) * rate[i]!; },
      ms: value => { const i = span(px, value); return at[i]! + (value - px[i]!) / rate[i]!; }
    };
  }
  const clampMs = (ms: number) => Math.max(win.framesMs[0] ?? 0, Math.min(win.framesMs.at(-1) ?? 0, ms));
  function nearest(ms: number): number {
    const all = win.framesMs;
    let lo = 0, hi = all.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (all[mid]! < ms) lo = mid + 1; else hi = mid; }
    return lo > 0 && ms - all[lo - 1]! <= all[lo]! - ms ? lo - 1 : lo;
  }
  const nowMark = el(doc, 'i', 'ck-nowmark');
  /** The mark at the present moment, and whether Now has somewhere to go: an open page keeps both current as the hours pass. */
  function markNow(): void {
    const nowMs = Date.now(), index = win.selectedIndex, current = nowIndex();
    nowMark.toggleAttribute('hidden', !(nowMs > originMs && nowMs < endMs));
    css(nowMark, 'left', `${x(nowMs)}px`);
    now.toggleAttribute('disabled', win.off() || !win.frames[index] || current < 0 || current === index);
    view.clearTimeout(nowTimer);
    if (!doc.hidden) nowTimer = view.setTimeout(() => { if (!destroyed) markNow(); }, 60_000);
  }
  const seen = () => { if (!destroyed && !doc.hidden) markNow(); };
  doc.addEventListener('visibilitychange', seen);
  /** The hour in progress: the last frame at or before now, as the app opens on; -1 once the run has passed. */
  function nowIndex(): number {
    const all = win.framesMs, nowMs = Date.now();
    if (!all.length || nowMs > all.at(-1)! + 2 * HALF_STEP_MS) return -1;
    let index = 0;
    while (index + 1 < all.length && all[index + 1]! <= nowMs) index++;
    return index;
  }
  function coverage(index: number): [number, number] {
    const at = win.framesMs[index]!, before = win.framesMs[index - 1], after = win.framesMs[index + 1];
    const half = (gap: number | undefined, other: number | undefined) => Math.min(HALF_STEP_MS, (gap ?? other ?? HOUR_MS) / 2);
    const gapBefore = before === undefined ? undefined : at - before, gapAfter = after === undefined ? undefined : after - at;
    return [at - half(gapBefore, gapAfter), at + half(gapAfter, gapBefore)];
  }
  let formatted: { zone: string; date: Intl.DateTimeFormat; time: Intl.DateTimeFormat; utc: Intl.DateTimeFormat } | null = null;
  /** The read row's formatters, built once per time zone: `place` runs every scrub frame. */
  const formats = () => formatted?.zone === win.timeZone ? formatted : formatted = {
    zone: win.timeZone,
    date: new Intl.DateTimeFormat('en', { timeZone: win.timeZone, weekday: 'short', day: 'numeric' }),
    time: new Intl.DateTimeFormat('en', { timeZone: win.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    utc: new Intl.DateTimeFormat('en', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  };
  const dayName = (day: string, length: number) => new Intl.DateTimeFormat('en', { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${day}T12:00:00Z`)).slice(0, length);

  /** Leave a gap in the colour for a blocked hour. Only adjacent spans with the same cause share a mark. */
  function ribbon(map: (ms: number) => number, indices: readonly number[], tail: Chip['tail'], width: number, faint: boolean): { background: string; hazards: Mark[] } {
    const stops: string[] = [], hazards: Mark[] = [], place = (ms: number) => Math.max(0, Math.min(width, map(ms)));
    if (!paint || paint.state !== 'ready') return { background: '', hazards };
    let cursor = 0;
    // The outlook's hours past the map's are fainter: less certain.
    const spans = [...indices.map(index => [win.frames[index]!.id, ...coverage(index), faint] as const), ...tail.map(frame => [frame.id, frame.ms - HALF_STEP_MS, frame.ms + HALF_STEP_MS, true] as const)];
    for (const [id, start, end, pale] of spans) {
      const x0 = place(start), x1 = place(end), stars = paint.stars.get(id) ?? null;
      if (x1 <= x0) continue;
      const cause = stars === 'hazard' ? paint.causes?.get(id) ?? 'unknown' : paint.storms?.has(id) ? 'risk' : null;
      if (cause) {
        const last = hazards.at(-1);
        if (last?.[2] === cause && last[1] === x0) last[1] = x1;
        else hazards.push([x0, x1, cause]);
      }
      if (stars === 'hazard') continue;
      const color = starSwatch(stars, paint.palette);
      if (!color) continue;
      if (x0 > cursor) stops.push(`transparent ${cursor.toFixed(1)}px ${x0.toFixed(1)}px`);
      stops.push(`${pale ? `color-mix(in srgb, ${color} 60%, transparent)` : color} ${x0.toFixed(1)}px ${x1.toFixed(1)}px`);
      cursor = x1;
    }
    if (stops.length) stops.push(`transparent ${cursor.toFixed(1)}px 100%`);
    return { background: stops.length ? `linear-gradient(90deg, ${stops.join(', ')})` : '', hazards };
  }
  /** The hazard marks each ribbon and lane holds, so equal stars draw nothing again. */
  const marked = new WeakMap<HTMLElement, string>();
  const icons: { x0: number; x1: number; node: SVGElement }[] = [];
  function hazardMarks(parent: HTMLElement, hazards: readonly Mark[], lanePx?: number): void {
    const drawn = hazards.join();
    if (marked.get(parent) === drawn) return;
    marked.set(parent, drawn);
    parent.replaceChildren();
    if (parent === band) icons.length = 0;
    for (const [x0, x1, cause] of hazards) {
      const mark = el(doc, 'i', cause === 'risk' ? 'ck-storm-hours' : 'ck-hazard');
      const width = lanePx === undefined ? Math.max(cause === 'risk' ? 3 : 1, x1 - x0) : Math.min(lanePx, Math.max(3, x1 - x0));
      const left = lanePx === undefined ? x0 : Math.max(0, Math.min(lanePx - width, (x0 + x1 - width) / 2));
      mark.style.left = `${left.toFixed(1)}px`;
      mark.style.width = `${width.toFixed(1)}px`;
      if (cause !== 'risk') {
        mark.title = cause === 'unknown' ? 'Hazard' : HAZARD_WORD[cause];
        if (parent === band && x1 - x0 >= ICON_PX) {
          const node = causeIcon(doc, cause);
          icons.push({ x0, x1, node });
          mark.append(node);
        }
      }
      parent.append(mark);
    }
  }
  /** A long run may extend off either edge. Centre its glyph on the visible part as the tape moves. */
  function placeIcons(start: number, end: number, needleX: number): void {
    let underNeedle = false;
    for (const { x0, x1, node } of icons) {
      if (x1 <= start || x0 >= end) continue;
      const left = Math.max(x0, start), right = Math.min(x1, end), mid = (left + right) / 2;
      const fits = right - left >= ICON_PX;
      attr(node, 'visibility', fits ? null : 'hidden');
      if (fits && Math.abs(mid - needleX) <= ICON_PX / 2) underNeedle = true;
      css(node, 'transform', `translateX(${(mid - ICON_PX / 2 - x0).toFixed(1)}px)`);
    }
    needle.toggleAttribute('data-glyph', underNeedle);
  }

  /** What is known of the stars: none told yet is still loading; told there are none, unavailable. */
  const starState = () => paint?.state ?? (told ? 'unavailable' : 'loading');
  /** The outlook's hours on the day the map's run ends part-way: they show on the tape past its last hour, and a tap there opens that day's Windgram. */
  const tailOnTape = (): Chip['tail'] => win.chips.flatMap(chip => !chip.outlook && !chip.link && chip.indices.length ? chip.tail : []).filter(frame => frame.ms > (win.framesMs.at(-1) ?? 0));
  /** The stars' state and the tape's ribbon. */
  function paintTape(): void {
    attr(host, 'data-stars', starState());
    if (!band) return;
    const stars = ribbon(x, win.frames.map((_, index) => index), tailOnTape(), x(endMs), false);
    css(band, 'background', stars.background);
    hazardMarks(band, stars.hazards);
  }
  /** A day's name for assistive tech, and the mark on an outlook day the stars single out. */
  function labelChip({ chip, button }: Lane): void {
    const label = chip.outlook && !chip.link ? win.outlookLabel(chip, paint) : null;
    const mark = button.querySelector('.ck-chip-mark');
    button.toggleAttribute('data-outlook', Boolean(chip.outlook || chip.link));
    button.toggleAttribute('data-marked', !!label?.mark);
    if (label) attr(button, 'title', label.title);
    attr(button, 'aria-label', chip.link ? `GFS outlook from ${dayName(chip.day, 3)}` : label?.name ?? `${dayName(chip.day, 3)} ${Number(chip.day.slice(8))}`);
    attr(button, 'aria-description', label?.description || null);
    if (!label?.mark) mark?.remove();
    else if (mark) text(mark, label.mark);
    else button.append(el(doc, 'span', 'ck-chip-mark', label.mark));
  }
  function paintLane({ chip, lane, width, scale: day, px }: Lane): void {
    const stars = ribbon(ms => day.x(ms) / px * width, chip.indices, chip.tail, width, chip.outlook);
    css(lane, 'background-image', stars.background);
    hazardMarks(lane, stars.hazards, width);
  }
  /** New stars on the tape as built: a pan changes them twice, and a rebuild each time costs it frames. */
  function repaint(): void {
    // The link's lane is never shown, so it has no width to wait for.
    if (!band || lanes.some(lane => !lane.chip.link && !lane.width)) { build(); return; }
    attr(tape, 'aria-busy', String(paint?.state === 'loading'));
    paintTape();
    for (const lane of lanes) { labelChip(lane); paintLane(lane); }
    place();
  }
  /** Rebuilds the tape and the week bar; run when the hours, days or widths change (a run has at most a few hundred frames). */
  function build(): void {
    // A focused day keeps the keyboard across the redraw.
    const chipKeyOf = (chip: HTMLElement) => `${chip.dataset.day}${'link' in chip.dataset ? ' link' : ''}`;
    const focused = week.contains(doc.activeElement) ? chipKeyOf(doc.activeElement as HTMLElement) : undefined;
    track.replaceChildren();
    week.replaceChildren(bracket);
    chips = []; lanes = []; band = null; placedDay = ''; metrics = null;
    icons.length = 0;
    const days = win.days;
    const off = win.off();
    host.toggleAttribute('data-off', off);
    tape.tabIndex = off ? -1 : 0;
    tape.setAttribute('aria-disabled', String(off));
    tape.setAttribute('aria-busy', String(paint?.state === 'loading'));
    scale = scaleOver(days.map(group => group.day));
    // A scale redrawn under a finger: the drag goes on from where the tape is.
    if (drag) { drag.ms = needleMs; drag.x = drag.lastX; }
    if (!days.length) { originMs = endMs = 0; place(); if (focused !== undefined) tape.focus({ preventScroll: true }); return; }
    originMs = localMs(days[0]!.day, 0, win.timeZone);
    endMs = localMs(nextDay(days.at(-1)!.day), 0, win.timeZone);
    const width = x(endMs);
    track.style.width = `${width}px`;
    const { time } = formats();
    for (const group of days) {
      const start = localMs(group.day, 0, win.timeZone), end = localMs(nextDay(group.day), 0, win.timeZone), light = win.dayLight(group.day), parts = dayParts(group.day);
      const block = el(doc, 'div', 'ck-day');
      block.style.left = `${x(start)}px`;
      block.style.width = `${x(end) - x(start)}px`;
      block.append(el(doc, 'b', 'ck-day-name', `${dayName(group.day, 3)} ${Number(group.day.slice(8))}`));
      // An hour tick along each span at its own scale: a folded night reads as a dense comb.
      for (const [from, to, perHour] of parts) {
        if (to <= from) continue;
        const ticks = el(doc, 'i', perHour === DAY_PX ? 'ck-ticks' : 'ck-ticks ck-fold');
        ticks.style.left = `${x(from) - x(start)}px`;
        ticks.style.width = `${x(to) - x(from)}px`;
        ticks.style.setProperty('--ck-hour', `${perHour}px`);
        block.append(ticks);
      }
      // Labels every 3 local hours, in the light span only.
      const [lightFrom, lightTo] = parts[1] ?? parts[0]!;
      for (let hour = 3; hour < 24; hour += 3) {
        const ms = localMs(group.day, hour * 60, win.timeZone);
        if (ms < lightFrom || ms > lightTo) continue;
        const label = el(doc, 'span', 'ck-hour', time.format(ms).slice(0, 2));
        label.style.left = `${x(ms) - x(start)}px`;
        block.append(label);
      }
      if (light) for (const [from, to] of [[start, light.sunrise], [light.sunset, end]] as const) {
        if (to <= from) continue;
        const night = el(doc, 'i', 'ck-night');
        night.style.left = `${x(from) - x(start)}px`;
        night.style.width = `${x(to) - x(from)}px`;
        block.append(night);
      }
      track.append(block);
    }
    band = el(doc, 'div', 'ck-ribbon');
    paintTape();
    track.append(band, hourCells);
    track.append(nowMark);
    markNow();

    // A weekday that comes round again on a long outlook is named by its date.
    const named = new Set<string>();
    for (const chip of win.chips) {
      const weekday = dayName(chip.day, 2), again = !chip.link && named.has(weekday);
      if (!chip.link) named.add(weekday);
      const button = el(doc, 'button', 'ck-chip');
      button.type = 'button';
      button.dataset.day = chip.day;
      button.dataset.chip = String(chips.length);
      button.disabled = off;
      const lane = el(doc, 'span', 'ck-lane'), end = localMs(nextDay(chip.day), 0, win.timeZone);
      // Named for the width the lanes last had, so a redraw does not flip the names.
      const full = `${dayName(chip.day, 3)} ${Number(chip.day.slice(8))}`, short = again ? String(Number(chip.day.slice(8))) : weekday;
      const name = el(doc, 'span', 'ck-chip-name', chip.link ? 'GFS ›' : laneWidth >= WIDE_CHIP_PX ? full : short);
      button.append(lane, name);
      if (chip.link) { button.dataset.link = ''; button.title = 'Open this day in the GFS outlook'; }
      if (highlighted?.includes(chip.day)) button.dataset.charted = '';
      week.append(button);
      chips.push(button);
      const day = scaleOver([chip.day]);
      lanes.push({ chip, button, lane, name, full, short, end, width: 0, scale: day, px: day.x(end) });
      labelChip(lanes.at(-1)!);
    }
    // Painted once the chips have a width: every width is read before any lane is written, so the week bar lays out once.
    const drawn = lanes;
    view.requestAnimationFrame(() => {
      if (destroyed || drawn !== lanes) return;
      for (const lane of drawn) lane.width = lane.lane.clientWidth;
      for (const lane of drawn) {
        if (!lane.chip.link) { laneWidth = lane.width; lane.name.textContent = lane.width >= WIDE_CHIP_PX ? lane.full : lane.short; }
        paintLane(lane);
      }
      // The ring maps onto the lanes' widths, read just now.
      place();
    });
    if (focused !== undefined) (chips.find(chip => chipKeyOf(chip) === focused) ?? tape).focus({ preventScroll: true });
    place();
  }

  /** Moves the tape under the needle and the bracket over the week bar; no layout is read on the scrub path beyond two widths. */
  function place(): void {
    css(track, 'transform', `translate3d(${(-x(needleMs)).toFixed(2)}px,0,0)`);
    const index = win.selectedIndex, frame = win.frames[index], formatsNow = formats();
    if (frame) {
      const ms = win.framesMs[index]!, date = formatsNow.date.formatToParts(ms);
      text(dayText, `${date.find(part => part.type === 'weekday')?.value ?? ''} ${date.find(part => part.type === 'day')?.value ?? ''}`);
      text(timeText, formatsNow.time.format(ms));
      text(utcText, win.timeZone === 'UTC' ? 'UTC' : `${formatsNow.utc.format(ms)}Z`);
      const stars = paint?.state === 'ready' ? paint.stars.get(frame.id) ?? null : null;
      const storm = typeof stars == 'number' && !!paint!.storms?.has(frame.id);
      const cause = stars === 'hazard' ? paint?.causes?.get(frame.id) : undefined;
      showCause(cause);
      const rating = (stars === 'hazard' ? cause ? `, hazard, ${HAZARD_WORD[cause]}` : ', hazard' : typeof stars === 'number' && stars >= 0.5 ? `, ${starFigure(stars)} ${stars === 1 ? 'star' : 'stars'}` : '') + (storm ? ', storm risk' : '');
      text(figureText, stars === 'hazard' ? '⚠' : typeof stars === 'number' && stars >= 0.5 ? `${starFigure(stars)}★` : '');
      starText.toggleAttribute('data-hazard', stars === 'hazard');
      starText.toggleAttribute('data-storm', storm);
      attr(tape, 'aria-valuetext', `${dayText.textContent}, ${timeText.textContent}${win.timeZone === 'UTC' ? ' UTC' : ` ${utcText.textContent}`}${rating}${starState() === 'unavailable' ? ', stars unavailable' : ''}`);
      attr(tape, 'aria-valuenow', String(index));
      attr(tape, 'aria-valuemin', '0');
      attr(tape, 'aria-valuemax', String(win.frames.length - 1));
      const current = nowIndex();
      now.toggleAttribute('disabled', win.off() || current < 0 || current === index);
    } else {
      for (const part of [dayText, timeText, utcText, figureText]) text(part, '');
      showCause();
      starText.toggleAttribute('data-hazard', false);
      starText.toggleAttribute('data-storm', false);
      attr(tape, 'aria-valuetext', 'No forecast time');
      attr(tape, 'aria-valuenow', '0');
      attr(tape, 'aria-valuemax', '0');
      now.toggleAttribute('disabled', true);
    }
    const selectedDay = win.selectedDay(), geo = measure();
    if (selectedDay !== placedDay) { placedDay = selectedDay; for (const chip of chips) { const on = chip.dataset.day === selectedDay && !('link' in chip.dataset); chip.toggleAttribute('data-selected', on); if (on) chip.setAttribute('aria-current', 'date'); else chip.removeAttribute('aria-current'); } rove(); cells(selectedDay); }
    if (geo) {
      // The week bar's point for `ms`: on its day's lane, at the day's own scale, so the ring frames what the tape shows.
      const at = (ms: number) => {
        for (let index = 0; index < lanes.length; index++) {
          const lane = lanes[index]!;
          if (lane.chip.link || ms >= lane.end) continue;
          return geo.start + index * geo.day + Math.max(0, lane.scale.x(ms)) / lane.px * (lane.width || geo.day);
        }
        return geo.end;
      };
      const needleX = x(needleMs), start = needleX - geo.needle, end = start + geo.tape;
      placeIcons(start, end, needleX);
      const left = Math.max(geo.start, at(msAt(start))), right = Math.min(geo.end, at(msAt(end)));
      css(bracket, 'left', `${left.toFixed(1)}px`);
      css(bracket, 'width', `${Math.max(8, right - left).toFixed(1)}px`);
      bracket.toggleAttribute('hidden', false);
    } else bracket.toggleAttribute('hidden', true);
  }
  /** The week bar's geometry, read once per build or resize: a scrub reads no layout. */
  function measure(): typeof metrics {
    if (metrics) return metrics;
    const first = chips[0];
    if (!first || !tape.clientWidth) return null;
    const day = chips[1] ? chips[1].offsetLeft - first.offsetLeft : first.offsetWidth;
    // The needle (2 px wide) stands where the stylesheet puts it: mid-tape on a phone, a third along on a wide screen, where the hours ahead get the room.
    return metrics = { tape: tape.clientWidth, needle: needle.offsetLeft + 1, start: first.offsetLeft, end: chips.at(-1)!.offsetLeft + chips.at(-1)!.offsetWidth, day, left: week.getBoundingClientRect().left };
  }

  /** Shows `index` on the map while a gesture runs: at most one hour per frame, and no history or stored view written. */
  function preview(index: number): void {
    pendingIndex = index;
    if (pending) return;
    pending = view.requestAnimationFrame(() => {
      pending = 0;
      const next = pendingIndex;
      pendingIndex = -1;
      if (destroyed || next < 0 || next === win.sceneIndex) return;
      win.sceneIndex = next;
      owed = true;
      options.onSelect(next, 'none');
    });
  }
  /**
   * The gesture's one committed choice: `push` when a pointer moved the hour (the app decides what that writes),
   * `replace` for a key, a cancelled press or a scrub that came back.
   */
  function commit(index: number, history: 'push' | 'replace'): void {
    const start = gestureStart ?? win.sceneIndex;
    gestureStart = null;
    pendingIndex = -1;
    // Nothing to write only when the scene already holds this hour, committed.
    if (index < 0 || !owed && index === win.sceneIndex) return;
    owed = false;
    win.sceneIndex = index;
    options.onSelect(index, index === start ? 'replace' : history);
  }
  /** Ends a drag, a coast or a wheel in progress with nothing committed: another control has the hour now. */
  function drop(): void {
    stop();
    view.clearTimeout(wheelRest);
    drag = null;
    pendingIndex = -1;
    gestureStart = null;
    owed = false;
    host.toggleAttribute('data-scrubbing', false);
  }
  /** Each day's frame nearest the selected clock time: asked for once the tape rests. */
  function warm(): void {
    view.clearTimeout(warmTimer);
    warmTimer = view.setTimeout(() => {
      if (destroyed || drag || motion) return;
      const minute = win.selectedMinute();
      options.preview?.prefer(win.off() ? [] : win.days.flatMap(group => {
        if (group.indices.includes(win.selectedIndex)) return [win.selectedIndex];
        const index = nearestFrameIndexForDay(win.frames, group.indices, win.timeZone, minute === null ? 12 : Math.floor(minute / 60), minute === null ? 0 : minute % 60);
        return index >= 0 ? [index] : [];
      }));
    }, WARM_REST_MS);
  }
  /** Puts `ms` under the needle; the nearest frame becomes the selection and reaches the scene on the next frame. */
  function scrubTo(ms: number): void {
    needleMs = clampMs(ms);
    const index = nearest(needleMs);
    if (index >= 0 && index !== win.selectedIndex) {
      win.selectedIndex = index;
      options.onIntent?.(index);
      preview(index);
    }
    place();
  }
  const stop = () => { if (motion) view.cancelAnimationFrame(motion); motion = 0; };
  /**
   * Glides the tape to `index`'s own time: longer for a longer way, instant under reduced motion. The scene gets the
   * target at once, committed as `history`, so the map loads one hour while the tape and the read row run through
   * those between; `null` follows an hour the scene already holds.
   */
  function settle(index: number, history: 'push' | 'replace' | null = 'push'): void {
    stop();
    const target = win.framesMs[index];
    if (target === undefined) { gestureStart = null; return; }
    // Whatever ends a gesture ends a wheel's wait too.
    view.clearTimeout(wheelRest);
    const from = needleMs, distance = Math.abs(x(target) - x(from));
    // Eased in tape pixels, so the glide keeps one speed across a folded night.
    if (prefersReducedMotion(view) || distance < 1) { needleMs = target; win.selectedIndex = index; place(); if (history) commit(index, history); warm(); return; }
    const duration = Math.min(700, 200 + distance * 0.8), started = view.performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - started) / duration);
      needleMs = msAt(x(from) + (x(target) - x(from)) * (1 - (1 - k) ** 3));
      win.selectedIndex = k < 1 ? nearest(needleMs) : index;
      if (k === 1) needleMs = target;
      place();
      motion = k < 1 ? view.requestAnimationFrame(step) : 0;
      if (!motion) warm();
    };
    motion = view.requestAnimationFrame(step);
    if (history) commit(index, history);
  }
  /** After a flick: the tape coasts on, then settles on the frame it stops nearest. */
  function coast(velocity: number): void {
    stop();
    if (prefersReducedMotion(view) || Math.abs(velocity) < 0.15) { settle(win.selectedIndex); return; }
    let v = velocity, last = view.performance.now();
    const step = (t: number) => {
      const dt = Math.min(32, t - last);
      last = t;
      const before = needleMs;
      scrubTo(msAt(x(needleMs) - v * dt));
      v *= 0.94 ** (dt / 16);
      if (Math.abs(v) < 0.04 || needleMs === before) { motion = 0; settle(win.selectedIndex); return; }
      motion = view.requestAnimationFrame(step);
    };
    motion = view.requestAnimationFrame(step);
  }

  function down(event: PointerEvent, onWeek: boolean): void {
    if (win.off() || event.button !== 0 || drag) return;
    // First, so a press the browser will not capture starts no drag.
    try { (onWeek ? week : tape).setPointerCapture(event.pointerId); } catch { return; }
    stop();
    // A wheel still coming to rest is part of this gesture now.
    view.clearTimeout(wheelRest);
    gestureStart ??= win.sceneIndex;
    drag = { id: event.pointerId, x: event.clientX, ms: needleMs, moved: 0, lastX: event.clientX, lastT: event.timeStamp, v: 0, week: onWeek, y: event.clientY };
    host.toggleAttribute('data-scrubbing', true);
  }
  function move(event: PointerEvent): void {
    if (!drag || event.pointerId !== drag.id) return;
    drag.moved = Math.max(drag.moved, Math.abs(event.clientX - drag.x));
    if (drag.moved < (drag.week ? WEEK_TAP : TAP_PX)) {
      // A finger that slides up off the press takes it back.
      if (event.pointerType === 'touch' && drag.y - event.clientY >= CANCEL_UP_PX) cancel(event);
      return;
    }
    const dt = Math.max(1, event.timeStamp - drag.lastT);
    drag.v = (1 - VELOCITY_ALPHA) * drag.v + VELOCITY_ALPHA * (event.clientX - drag.lastX) / dt;
    drag.lastX = event.clientX;
    drag.lastT = event.timeStamp;
    scrubTo(msAt(x(drag.ms) - (event.clientX - drag.x)));
  }
  function up(event: PointerEvent): void {
    if (!drag || event.pointerId !== drag.id) return;
    const { moved, week: onWeek, v, lastT, x: pressX } = drag;
    drag = null;
    host.toggleAttribute('data-scrubbing', false);
    if (moved >= (onWeek ? WEEK_TAP : TAP_PX)) { if (event.timeStamp - lastT > VELOCITY_STALE_MS) settle(win.selectedIndex); else coast(v); return; }
    // A tap takes the day it pressed (between two chips, the one under it), not the one a sliding thumb lifts over.
    if (onWeek) { const at = measure(); pressChip(at ? chips[Math.max(0, Math.min(chips.length - 1, Math.floor((pressX - at.left - at.start) / at.day)))] ?? null : null); return; }
    // A tap on the tape brings that moment under the needle; one on the outlook's hours past the map's opens that day's Windgram.
    const box = tape.getBoundingClientRect(), tapMs = msAt(x(needleMs) + event.clientX - box.left - (measure()?.needle ?? box.width / 2));
    const past = tailOnTape();
    if (past.length && tapMs > win.framesMs.at(-1)! + HALF_STEP_MS && tapMs < past.at(-1)!.ms + HALF_STEP_MS) {
      settle(win.selectedIndex, 'replace');
      options.onOutlookDay?.(win.days.at(-1)!.day, false);
      return;
    }
    const at = nearest(clampMs(tapMs));
    settle(at >= 0 ? at : win.selectedIndex);
  }
  /** A cancelled press, or a release the page never saw (the capture was taken away), rests on the hour it reached. */
  function cancel(event: PointerEvent): void {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    host.toggleAttribute('data-scrubbing', false);
    settle(win.selectedIndex, 'replace');
  }
  /** One tab stop on the week bar. */
  function rove(): void {
    for (const chip of chips) chip.tabIndex = 'selected' in chip.dataset ? 0 : -1;
  }
  /**
   * A day chip keeps the map's clock time and changes the day; an outlook chip opens that day's Windgram.
   * A press that chooses no hour leaves the tape on the map's, and commits one a wheel left owed.
   */
  function pressChip(button: HTMLElement | null, history: 'push' | 'replace' = 'push'): void {
    if (win.off()) return;
    const chip = button && win.chips[Number(button.dataset.chip)];
    if (!chip || !button) { settle(win.sceneIndex, history); return; }
    if (chip.link || chip.outlook) {
      settle(win.sceneIndex, history);
      if (chip.link) options.onLinkDay?.(chip.day); else options.onOutlookDay?.(chip.day, 'marked' in button.dataset);
      return;
    }
    const local = localTimeFromMs(win.framesMs[win.sceneIndex] ?? needleMs, win.timeZone);
    const index = nearestFrameIndexForDay(win.frames, chip.indices, win.timeZone, local?.hour ?? 13, local?.minute ?? 0);
    gestureStart ??= win.sceneIndex;
    if (index >= 0) options.onIntent?.(index);
    settle(index >= 0 ? index : win.sceneIndex, history);
  }
  const tapeDown = (event: PointerEvent) => down(event, false), weekDown = (event: PointerEvent) => down(event, true);
  const wheel = (event: WheelEvent) => {
    if (win.off()) return;
    event.preventDefault();
    // A finger on the Clock wins.
    if (drag) return;
    stop();
    gestureStart ??= win.sceneIndex;
    scrubTo(msAt(x(needleMs) + (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * WHEEL_GAIN));
    view.clearTimeout(wheelRest);
    wheelRest = view.setTimeout(() => settle(win.selectedIndex), 140);
  };
  const key = (event: KeyboardEvent) => {
    if (win.off() || event.altKey || event.ctrlKey || event.metaKey) return;
    // Mid-glide the read row is still on its way: a key steps from the hour already chosen.
    const index = motion && !owed && !drag ? win.sceneIndex : win.selectedIndex, group = win.selectedGroup();
    const next = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? stepFrameIndex(win.frames, index, -1) : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? stepFrameIndex(win.frames, index, 1)
      : event.key === 'PageUp' ? stepDayIndex(win.frames, index, -1, win.timeZone) : event.key === 'PageDown' ? stepDayIndex(win.frames, index, 1, win.timeZone)
      : event.key === 'Home' ? group?.indices[0] ?? -1 : event.key === 'End' ? group?.indices.at(-1) ?? -1 : -1;
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (next !== index) { gestureStart ??= win.sceneIndex; options.onIntent?.(next); settle(next, 'replace'); }
  };
  /** The week bar is one tab stop (the selected day); the arrows walk its days, and a click that no pointer made (Enter, Space, a screen reader) presses the day. */
  const chipKey = (event: KeyboardEvent) => {
    const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0, at = chips.indexOf(event.target as HTMLElement);
    if (!by || at < 0) return;
    event.preventDefault();
    event.stopPropagation();
    chips[at + by]?.focus();
  };
  const chipClick = (event: MouseEvent) => { if (event.detail === 0) pressChip((event.target as HTMLElement).closest<HTMLElement>('.ck-chip'), 'replace'); };
  const toNow = () => {
    const index = win.off() ? -1 : nowIndex();
    if (index < 0) return;
    // Now hides once it is there: focus moves to the tape first, so it is never lost.
    if (doc.activeElement === now) tape.focus({ preventScroll: true });
    gestureStart ??= win.sceneIndex;
    options.onIntent?.(index);
    settle(index);
  };
  tape.addEventListener('pointerdown', tapeDown);
  week.addEventListener('pointerdown', weekDown);
  for (const node of [tape, week]) { node.addEventListener('pointermove', move); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', cancel); node.addEventListener('lostpointercapture', cancel); }
  for (const node of [tape, week]) node.addEventListener('wheel', wheel, { passive: false });
  tape.addEventListener('keydown', key);
  week.addEventListener('keydown', chipKey);
  week.addEventListener('click', chipClick);
  now.addEventListener('click', toNow);
  const resized = new view.ResizeObserver(() => { if (!destroyed) build(); });
  resized.observe(week);

  return {
    update(nextFrames, selectedFrame, nextDisabled = false, tail = [], link = false) {
      if (destroyed) return;
      const nextIndex = nextFrames.findIndex(frame => frame.id === selectedFrame), same = win.sameFrames(nextFrames, tail, link);
      const built = same && nextDisabled === win.disabled && track.childElementCount > 0;
      const busy = drag !== null || motion !== 0 || owed || pending !== 0, own = nextIndex >= 0 && nextIndex === win.sceneIndex;
      // The scene echoing the tape's own choice, at rest or mid-gesture: the tape already shows where the pilot is going.
      if (built && own && (busy || nextIndex === win.selectedIndex)) { warm(); return; }
      // The tape's own hour with something else redrawn around it (the outlook's days, its link): the gesture goes on and commits at its end.
      const keep = busy && own && !nextDisabled && nextFrames.length === win.frames.length && nextFrames.every((frame, index) => frame.id === win.frames[index]!.id && frame.validTime === win.frames[index]!.validTime);
      // Anything else is another control's choice, and it wins over a gesture in progress.
      if (!keep) drop();
      if (!same) { win.setFrames(nextFrames); win.setOutlook(tail, () => { if (!destroyed && win.syncDays()) build(); }, link); }
      win.sceneIndex = nextIndex;
      win.disabled = nextDisabled;
      if (!same) win.syncDays();
      if (keep) { build(); return; }
      // Another control chose the hour (a key, the card, a link): the tape glides there.
      if (built && nextIndex >= 0) { settle(nextIndex, null); return; }
      win.selectedIndex = nextIndex;
      needleMs = win.framesMs[nextIndex] ?? win.framesMs[0] ?? 0;
      build();
      warm();
    },
    cancelGesture() {
      // A coast or a wheel still coming to rest is a gesture too: its hour is on the map and not yet committed.
      if (destroyed || !drag && !owed) return null;
      const state = { changed: owed };
      drop();
      // Back to the hour the map shows.
      settle(win.sceneIndex, null);
      return state;
    },
    setTimeZone(next) {
      if (destroyed || !win.setTimeZone(next)) return;
      win.syncDays();
      build();
      warm();
    },
    setMapCenter(latitude, longitude) { if (!destroyed && win.setCenter(latitude, longitude)) build(); },
    setReadiness(ready, total, loading = false) {
      if (destroyed) return;
      // Shown while any hour is still on its way, never as an empty line.
      const share = total ? String(Math.max(0.06, Math.min(1, ready / total))) : '1';
      // A transform on the hairline itself: a step restyles nothing else and lays nothing out.
      css(readyLine, 'transform', `scaleX(${share})`);
      host.toggleAttribute('data-loading', total > 0 && (ready < total || loading));
    },
    setHighlightedDays(days) { if (!destroyed) { highlighted = days; for (const chip of chips) chip.toggleAttribute('data-charted', !!days?.includes(chip.dataset.day ?? '')); } },
    setShowing(showing) { if (!destroyed) { text(note, showing); note.toggleAttribute('hidden', !showing); } },
    setStars(stars) { if (!destroyed) { paint = stars; told = true; repaint(); } },
    rewarm() { if (!destroyed) warm(); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stop();
      if (pending) view.cancelAnimationFrame(pending);
      view.clearTimeout(wheelRest);
      view.clearTimeout(warmTimer);
      view.clearTimeout(nowTimer);
      doc.removeEventListener('visibilitychange', seen);
      resized.disconnect();
      host.replaceChildren();
    }
  };
}
