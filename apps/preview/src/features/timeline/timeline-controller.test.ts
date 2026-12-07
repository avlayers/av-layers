import { afterEach, expect, it, vi, type Mock } from 'vitest';
import { buildDayScale, coarseSpanFractions, dayHatchFractions, minuteToX, nearestFrameIndexForDay } from './day-scale';
import { solarMinuteBounds, solarRibbonStops } from './solar-day';
import { createCompactTimeline, type CompactTimelineOptions } from './timeline-controller';
import type { TimelineFrame } from './timeline-model';

class ClassList {
  private readonly tokens = new Set<string>();
  add(...tokens: string[]): void { for (const token of tokens) this.tokens.add(token); }
  contains(token: string): boolean { return this.tokens.has(token); }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.tokens.has(token);
    if (next) this.tokens.add(token); else this.tokens.delete(token);
    return next;
  }
}
/** The DOM surface the timeline touches: tree, classes, attributes, layout boxes and focus. */
class Element extends EventTarget {
  children: Element[] = [];
  readonly classList = new ClassList();
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  parentNode: Element | null = null;
  className = ''; type = ''; tabIndex = -1; disabled = false; scrollLeft = 0; scrollWidth = 0; clientWidth = 0;
  style: Record<string, string> & { setProperty?(name: string, value: string): void } = Object.defineProperty({}, 'setProperty', { value(this: Record<string, string>, name: string, value: string) { this[name] = value; } });
  offsetLeft = 0; offsetWidth = 36; offsetHeight = 20; width = 0; height = 0;
  #text = '';
  constructor(readonly tag: string) { super(); }
  get textContent(): string { return this.children.length ? this.children.map(child => child.textContent).join('') : this.#text; }
  set textContent(value: string) { this.#text = value; this.children = []; }
  get ownerDocument(): Document { return doc; }
  getBoundingClientRect(): { left: number; width: number; top: number; height: number } {
    return { left: this.offsetLeft - (this.parentNode?.scrollLeft ?? 0), width: this.offsetWidth, top: 0, height: this.offsetHeight };
  }
  getContext(): object | null { return this.tag === 'canvas' ? { clearRect() {}, tag: this } : null; }
  append(...nodes: Element[]): void { for (const node of nodes) { node.parentNode = this; this.children.push(node); } }
  replaceChildren(...nodes: Element[]): void { for (const child of this.children) child.parentNode = null; this.children = []; this.append(...nodes); }
  removeChild(node: Element): void { this.children = this.children.filter(child => child !== node); node.parentNode = null; }
  remove(): void { this.parentNode?.removeChild(this); }
  setAttribute(name: string, value: string): void { this.attributes.set(name, String(value)); }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string): void { this.attributes.delete(name); }
  hasAttribute(name: string): boolean { return this.attributes.has(name); }
  toggleAttribute(name: string, on: boolean): boolean { if (on) this.attributes.set(name, ''); else this.attributes.delete(name); return on; }
  contains(node: Element): boolean { return this === node || this.children.some(child => child.contains(node)); }
  focus(): void { doc.activeElement = this; }
}
class Document extends EventTarget {
  elements: Element[] = [];
  activeElement: Element | null = null;
  visibilityState: DocumentVisibilityState = 'visible';
  createElement(tag: string): Element { const element = new Element(tag); this.elements.push(element); return element; }
}
let doc: Document;

const all = (element: Element): Element[] => [element, ...element.children.flatMap(all)];
const hasClass = (element: Element, name: string) => element.className.split(/\s+/).includes(name);
function byClass(root: Element, name: string): Element {
  const element = all(root).find(candidate => hasClass(candidate, name) || candidate.classList.contains(name));
  if (!element) throw new Error(`Missing .${name}`);
  return element;
}
const named = (root: Element, name: string) => all(root).filter(element => hasClass(element, name));
const text = (root: Element, name: string) => byClass(root, name).textContent;
const labels = (root: Element, name = 'ct-tick') => named(root, name).map(element => element.textContent);
const moons = (root: Element) => named(root, 'ct-moon').length;
const hidden = (element: Element) => element.getAttribute('hidden');
const click = (element: Element) => element.dispatchEvent(new Event('click'));
function key(element: Element, value: string): Event {
  const event = new Event('keydown', { cancelable: true });
  Object.defineProperty(event, 'key', { value });
  element.dispatchEvent(event);
  return event;
}
function pointer(element: Element, type: string, clientX: number, pointerId = 1, pointerType?: string): void {
  const event = new Event(type);
  Object.defineProperties(event, { clientX: { value: clientX }, button: { value: 0 }, pointerId: { value: pointerId }, ...(pointerType ? { pointerType: { value: pointerType } } : {}) });
  element.dispatchEvent(event);
}
const touch = (element: Element, type: string, clientX: number) => pointer(element, type, clientX, 7, 'touch');
const ALL_TICKS = ['00', '03', '06', '09', '12', '15', '18', '21', '24'];
const hourFrames = (hours: number[], day = '2026-11-14') => hours.map(hour => ({ id: `h${hour}`, validTime: `${day}T${String(hour).padStart(2, '0')}:00:00Z` }));

type Mounted = ReturnType<typeof mount>;
/** Mounts a timeline; `view` stands in for `document.defaultView` (animation frames, media queries). */
function mount(options: Partial<CompactTimelineOptions> = {}, view?: object) {
  doc = new Document();
  if (view) Object.defineProperty(doc, 'defaultView', { value: view });
  const host = doc.createElement('div'), onSelect: Mock<CompactTimelineOptions['onSelect']> = vi.fn();
  const timeline = createCompactTimeline(host as unknown as HTMLElement, { onSelect, ...options });
  const root = host.children[0]!;
  return { host, root, onSelect, timeline, track: byClass(root, 'ct-track'), frames: [] as TimelineFrame[], flush: () => {} };
}
/**
 * Runs `;`-separated steps: `down|move|up|cancel X [pointerId]` on `target` (default the track), `flush` (animation frames),
 * `key K` on the track, `day N` (click day button N), `select ID` (outside update of `t.frames`), `destroy`.
 */
function play(t: Mounted, script: string, target = t.track): void {
  for (const step of script.split(/;\s*/)) {
    const [verb, arg = '', id] = step.split(' ');
    if (['down', 'move', 'up', 'cancel'].includes(verb!)) pointer(target, verb === 'cancel' ? 'pointercancel' : `pointer${verb}`, Number(arg), id ? Number(id) : 1);
    else if (verb === 'flush') t.flush();
    else if (verb === 'key') key(t.track, arg);
    else if (verb === 'day') click(named(t.root, 'ct-day')[Number(arg)]!);
    else if (verb === 'select') t.timeline.update(t.frames, arg);
    else if (verb === 'destroy') t.timeline.destroy();
    else throw new Error(`Unknown step ${step}`);
  }
}
const frames: TimelineFrame[] = [
  { id: 'a', validTime: '2026-11-13T18:00:00Z' },
  { id: 'b', validTime: '2026-11-13T21:00:00Z' },
  { id: 'c', validTime: '2026-11-14T00:00:00Z' }
];
afterEach(() => { vi.useRealTimers(); });

it('chooses the nearest frame on a target day and keeps ties stable', () => {
  expect(nearestFrameIndexForDay(hourFrames([3, 10, 16, 22]), [0, 1, 2, 3], 'UTC', 12, 0)).toBe(1);
  expect(nearestFrameIndexForDay(hourFrames([10, 14]), [0, 1], 'UTC', 12, 0)).toBe(0);
  expect(nearestFrameIndexForDay(frames, [0, 1, 2], 'UTC', 21, 36)).toBe(1);
  expect(nearestFrameIndexForDay(frames, [0, 1, 2], 'UTC', 1, 12)).toBe(2);
  expect(nearestFrameIndexForDay(frames, [], 'UTC', 12, 0)).toBe(-1);
});
it('snaps a coarse gap to the nearest frame and marks the span', () => {
  const hourly = hourFrames([12, 13, 14, 15, 18, 21]), indices = hourly.map((_, index) => index);
  expect([[13, 20], [16, 30], [17, 45]].map(([hour, minute]) => nearestFrameIndexForDay(hourly, indices, 'UTC', hour!, minute!))).toEqual([1, 3, 4]);
  expect(coarseSpanFractions(hourly, indices, 'UTC')).toEqual([{ start: 15 / 24, end: 18 / 24 }, { start: 18 / 24, end: 21 / 24 }]);
  expect(dayHatchFractions(hourly, indices, 'UTC')).toEqual([{ start: 0, end: 12 / 24 }, { start: 21 / 24, end: 1 }]);
  expect(coarseSpanFractions(frames, [0, 1], 'UTC')).toEqual([{ start: 18 / 24, end: 21 / 24 }]);
  expect(dayHatchFractions(frames, [], 'UTC')).toEqual([]);
});
function luminance(hex: string): number {
  const channel = (index: number) => Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
/** UTC ms of local midnight on `day` at UTC-5 (the map center's fixed offset). */
const localMidnight = (day: string) => Date.parse(`${day}T00:00:00Z`) + 300 * 60_000;
it('brightens the ribbon at midday and keeps the sunrise and sunset limbs dim', () => {
  const start = localMidnight('2026-11-16'), stops = solarRibbonStops(38.7, -78.4, start, start + 86_400_000)!;
  const bright = stops.reduce((best, stop) => luminance(stop.color) > luminance(best.color) ? stop : best);
  expect(bright.at).toBeGreaterThan(45);
  expect(bright.at).toBeLessThan(58);
  expect(bright.color).toBe('#fff7d6');
  const limb = (from: number, to: number) => Math.max(...stops.filter(stop => stop.at >= from && stop.at <= to).map(stop => luminance(stop.color)));
  expect(limb(26, 34)).toBeLessThan(luminance(bright.color) * 0.55);
  expect(limb(68, 76)).toBeLessThan(luminance(bright.color) * 0.55);
});
it('places a morning color stop for a map-center local day', () => {
  const start = localMidnight('2026-11-13'), stops = solarRibbonStops(37.54, -77.46, start, start + 86_400_000);
  expect(stops?.[0]).toMatchObject({ at: 0 });
  expect(stops?.at(-1)).toMatchObject({ at: 100 });
  expect(stops?.map(stop => stop.at)).toEqual([...(stops ?? [])].map(stop => stop.at).sort((left, right) => left - right));
  expect(stops?.find(stop => stop.at >= 20 && stop.at <= 40 && stop.color !== stops[0]?.color)).toBeTruthy();
  const polar = solarRibbonStops(78, 15, Date.parse('2025-12-21T12:00:00Z'), Date.parse('2025-12-21T12:00:00Z') + 86_400_000);
  expect(polar?.every(stop => stop.color === polar[0]?.color)).toBe(true);
  expect(solarRibbonStops(Number.NaN, 0, start, start + 1)).toBeNull();
});

it('renders local days, the outlined day, and the local-plus-UTC clock', () => {
  const { root, timeline, track } = mount();
  timeline.update(frames, 'b');
  const days = named(root, 'ct-day');
  expect(days.map(day => [day.textContent, day.getAttribute('aria-pressed') === 'true', day.getAttribute('aria-pressed')])).toEqual([['Fri 13', true, 'true'], ['Sat 14', false, 'false']]);
  expect(text(root, 'ct-time')).toBe('21:00 (21:00 UTC)');
  expect(track.getAttribute('aria-valuetext')).toBe('Nov 13, 21:00 (21:00 UTC)');
  expect(track.getAttribute('aria-valuenow')).toBe('1');
  expect(labels(root)).toEqual(ALL_TICKS);
  timeline.destroy();
});
it('keeps the neutral ribbon until a map center arrives and ignores a small pan', () => {
  const { root, onSelect, timeline } = mount();
  timeline.update(frames, 'b');
  const ribbon = byClass(root, 'ct-ribbon');
  expect([ribbon.style.background, byClass(root, 'ct-track').hasAttribute('data-empty')]).toEqual(['', true]);
  timeline.setMapCenter(37.54, -77.46);
  const painted = ribbon.style.background;
  expect(painted).toContain('#fff7d6');
  expect(byClass(root, 'ct-track').hasAttribute('data-empty')).toBe(false);
  timeline.setMapCenter(37.541, -77.464);
  expect(ribbon.style.background).toBe(painted);
  expect(text(root, 'ct-time')).toBe('21:00 (21:00 UTC)');
  expect(onSelect).not.toHaveBeenCalled();
  timeline.destroy();
});
it('labels hours from a fixed offset and regroups without changing the selected frame', () => {
  vi.useFakeTimers();
  const { root, onSelect, timeline } = mount({ timeZone: 'Etc/GMT+5' });
  timeline.update(frames, 'a');
  expect(labels(root, 'ct-day')).toEqual(['Fri 13']);
  expect(text(root, 'ct-time')).toBe('13:00 (18:00 UTC)');
  timeline.setTimeZone('UTC');
  expect(onSelect).not.toHaveBeenCalled();
  expect(labels(root, 'ct-day')).toEqual(['Fri 13', 'Sat 14']);
  expect(text(root, 'ct-time')).toBe('18:00 (18:00 UTC)');
  timeline.destroy();
});
it('selects a day at the current hour, snaps the track, and keeps rail keys inside the day', () => {
  const t = mount(), { root, onSelect, timeline, track } = t;
  timeline.update(frames, 'a');
  click(named(root, 'ct-day')[1]!);
  expect(onSelect).toHaveBeenLastCalledWith(2, 'push');
  expect(named(root, 'ct-day')[1]!.getAttribute('aria-pressed') === 'true').toBe(true);
  timeline.update(frames, 'a');
  track.offsetWidth = 100;
  play(t, 'down 90');
  expect(onSelect).toHaveBeenLastCalledWith(1, 'none');
  play(t, 'move 90');
  expect(onSelect).toHaveBeenCalledTimes(2);
  play(t, 'up 90');
  expect(onSelect).toHaveBeenLastCalledWith(1, 'push');
  // Rail keys stay inside the selected day (Fri 13: frames 0 and 1).
  expect(key(track, 'ArrowRight').defaultPrevented).toBe(true);
  expect(onSelect).toHaveBeenCalledTimes(3);
  key(track, 'Home');
  expect(onSelect).toHaveBeenLastCalledWith(0, 'replace');
  expect(doc.activeElement).toBe(track);
  key(track, 'End');
  expect(onSelect).toHaveBeenLastCalledWith(1, 'replace');
  timeline.destroy();
});
it('hatches a gap day and the hours outside a partial day', () => {
  const t = mount(), { root, onSelect, timeline, track } = t;
  const partial = [{ id: 'early', validTime: '2026-11-13T12:00:00Z' }, { id: 'late', validTime: '2026-11-13T18:00:00Z' }, { id: 'after', validTime: '2026-11-15T15:00:00Z' }];
  timeline.update(partial, 'late');
  const days = named(root, 'ct-day');
  expect(days.map(day => day.textContent)).toEqual(['Fri 13', 'Sat 14', 'Sun 15']);
  expect([days[1]!.disabled, days[1]!.hasAttribute('data-unavailable'), days[1]!.getAttribute('aria-label')]).toEqual([true, true, 'Sat 14, unavailable']);
  click(days[1]!);
  expect(onSelect).not.toHaveBeenCalled();
  click(days[2]!);
  expect(onSelect).toHaveBeenLastCalledWith(2, 'push');
  expect(days[2]!.getAttribute('aria-pressed') === 'true').toBe(true);
  timeline.update(partial, 'late');
  expect(named(root, 'ct-hatch').map(hatch => [hatch.style.left, hatch.style.width])).toEqual([['0%', '50%'], ['75%', '25%']]);
  expect(named(root, 'ct-coarse').map(shade => [shade.style.left, shade.style.width])).toEqual([['50%', '25%']]);
  track.offsetWidth = 240;
  play(t, 'down 150');
  expect(onSelect).toHaveBeenLastCalledWith(0, 'none');
  play(t, 'up 150');
  timeline.destroy();
});

/** 24 hourly frames over the local day 2026-11-16 at UTC-5, mounted at the map center with a 480 px track, showing 16:00. */
function localNight(options: Partial<CompactTimelineOptions> = {}) {
  const start = localMidnight('2026-11-16'), place = solarMinuteBounds(37.54, -77.46, '2026-11-16', -300)!;
  const hourly = Array.from({ length: 24 }, (_, hour) => ({ id: `h${hour}`, validTime: new Date(start + hour * 3_600_000).toISOString() }));
  const t = mount({ timeZone: 'Etc/GMT+5', latitude: 37.54, longitude: -77.46, ...options });
  t.track.offsetWidth = 480;
  t.frames = hourly;
  t.timeline.update(hourly, 'h16');
  const scale = buildDayScale(480, place, 16 * 60), evening = scale.segments.find(segment => segment.kind === 'evening')!;
  return { ...t, start, place, hourly, dayX: minuteToX(scale, 16 * 60), nightX: (evening.x0 + evening.x1) / 2 };
}
it('folds both nights during daylight and opens only the night that contains the selection', () => {
  const bounds = { sunrise: 7 * 60, sunset: 17 * 60 };
  const folded = buildDayScale(400, bounds, 16 * 60);
  expect(folded.linear).toBe(false);
  expect(folded.segments.filter(segment => segment.folded).map(segment => segment.kind)).toEqual(['morning', 'evening']);
  expect(folded.segments[0]!.x1 - folded.segments[0]!.x0).toBe(28);
  expect(folded.segments.at(-1)!.x1).toBe(400);
  const evening = buildDayScale(400, bounds, 19 * 60), segment = (kind: string) => evening.segments.find(each => each.kind === kind)!;
  expect(evening.segments.filter(each => each.folded).map(each => each.kind)).toEqual(['morning']);
  expect(segment('evening').x1).toBeGreaterThan(segment('day').x1);
  expect(buildDayScale(400, null, 16 * 60).linear).toBe(true);
  expect(buildDayScale(120, bounds, 12 * 60).linear).toBe(true);
  expect(buildDayScale(120, { sunrise: 0.4, sunset: 17 * 60 }, 12 * 60).linear).toBe(false);
  const shortMorning = buildDayScale(400, { sunrise: 0.4, sunset: 17 * 60 }, 12 * 60);
  expect(shortMorning.segments.map(each => each.kind)).toEqual(['day', 'evening']);
  expect(shortMorning.segments[0]!.start).toBe(0);
  expect(minuteToX(shortMorning, 0)).toBe(0);
  const shortEvening = buildDayScale(400, { sunrise: 7 * 60, sunset: 1440 - 0.4 }, 12 * 60);
  expect(shortEvening.segments.map(each => each.kind)).toEqual(['morning', 'day']);
  expect(shortEvening.segments.at(-1)!.end).toBe(1440);

  const t = localNight(), { root, onSelect, timeline, place, hourly } = t;
  expect(place.sunset).toBeGreaterThan(16 * 60);
  expect(place.sunrise).toBeLessThan(16 * 60);
  const ticks = labels(root);
  expect(moons(root)).toBe(2);
  for (const hidden of ['00', '03', '21']) expect(ticks).not.toContain(hidden);
  expect(ticks).toContain('12');
  expect(ticks.every(label => Number(label) * 60 >= place.sunrise && Number(label) * 60 <= place.sunset)).toBe(true);
  play(t, 'select h21');
  expect(moons(root)).toBe(1);
  expect(labels(root)).not.toContain('21');
  play(t, 'select h16; down 10');
  const selected = onSelect.mock.calls.at(-1)![0];
  const chosen = new Date(Date.parse(hourly[selected]!.validTime) - 300 * 60_000);
  expect(chosen.getUTCHours() * 60 + chosen.getUTCMinutes()).toBeLessThan(place.sunrise);
  play(t, 'move 10');
  expect(onSelect.mock.calls.at(-1)?.[0]).toBe(selected);
  play(t, 'up 10');
  timeline.destroy();
});
it.each([
  ['keeps the folded scale steady while a drag crosses into the night', false],
  ['keeps the folded scale when the app echoes the scrubbed frame', true]
])('%s', (_name, echo) => {
  const t = localNight(echo ? { onSelect(index) { t.timeline.update(t.hourly, t.hourly[index]!.id); } } : {});
  play(t, `down ${t.dayX}`);
  expect(moons(t.root)).toBe(2);
  play(t, `move ${t.nightX}`);
  expect(moons(t.root)).toBe(2);
  play(t, `up ${t.nightX}`);
  expect(moons(t.root)).toBe(1);
  t.timeline.destroy();
});
it('drops a frozen drag scale when the frames or map center change, and keeps it across a resize', () => {
  const t = localNight(), { root, onSelect, timeline, track, place, hourly, nightX } = t;
  play(t, `down ${t.dayX}; move ${nightX}`);
  expect(moons(root)).toBe(2);
  track.offsetWidth = 640;
  play(t, `move ${nightX}`);
  expect(moons(root)).toBe(2);
  onSelect.mockClear();
  timeline.update(hourly.map(frame => ({ ...frame, validTime: new Date(Date.parse(frame.validTime) + 1000).toISOString() })), 'h21');
  expect(moons(root)).toBe(1);
  play(t, `up ${nightX}`);
  expect(onSelect.mock.calls.some(call => call[1] === 'push')).toBe(false);
  const daylightX = minuteToX(buildDayScale(640, place, 16 * 60), 16 * 60);
  play(t, `select h16; down ${daylightX}`);
  expect(moons(root)).toBe(2);
  timeline.setMapCenter(78, 15);
  expect(labels(root)).toContain('00');
  play(t, `up ${daylightX}`);
  timeline.destroy();
});
it('keeps a polar day on the linear hour scale', () => {
  expect(solarMinuteBounds(78, 15, '2025-12-21', 0)).toBeNull();
  const { root, timeline, track } = mount({ timeZone: 'UTC', latitude: 78, longitude: 15 });
  track.offsetWidth = 480;
  timeline.update([{ id: 'noon', validTime: '2025-12-21T12:00:00Z' }], 'noon');
  expect(moons(root)).toBe(0);
  expect(labels(root)).toEqual(ALL_TICKS);
  timeline.destroy();
});
it('records a scrub that starts with no selection', () => {
  const t = mount();
  t.timeline.update(frames, null);
  t.track.offsetWidth = 240;
  play(t, 'down 200; up 200');
  expect(t.onSelect.mock.calls.some(call => call[1] === 'push')).toBe(true);
  t.timeline.destroy();
});
it('does not record a scrub when the timeline is disabled before release', () => {
  const t = mount();
  t.timeline.update(frames, 'a');
  t.track.offsetWidth = 100;
  play(t, 'down 90');
  expect(t.onSelect).toHaveBeenLastCalledWith(1, 'none');
  t.timeline.update(frames, 'b', true);
  play(t, 'up 90');
  expect(t.onSelect.mock.calls.some(call => call[1] === 'push')).toBe(false);
  t.timeline.destroy();
});

const hours = hourFrames([0, 6, 12, 18]);
/** A 240 px timeline over `hours` showing h0, whose animation frames run only on `flush`. */
function animated(options: Partial<CompactTimelineOptions> = {}) {
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  const view = Object.assign(new EventTarget(), {
    requestAnimationFrame(callback: FrameRequestCallback) { const id = ++nextId; callbacks.set(id, callback); return id; },
    cancelAnimationFrame(id: number) { callbacks.delete(id); }
  });
  const t = mount(options, view);
  t.frames = hours;
  t.timeline.update(hours, 'h0');
  t.track.offsetWidth = 240;
  t.flush = () => { const pending = [...callbacks.values()]; callbacks.clear(); for (const callback of pending) callback(16); };
  return { ...t, callbacks };
}
/** 24 hourly UTC frames on 2026-11-16, viewed at UTC-5 from the map center with h21 (an open evening) selected. */
function openNight(t: Mounted) {
  const hourly = hourFrames(Array.from({ length: 24 }, (_, hour) => hour), '2026-11-16');
  t.timeline.setMapCenter(37.54, -77.46);
  t.timeline.setTimeZone('Etc/GMT+5');
  t.timeline.update(hourly, 'h21');
  t.frames = hourly;
  t.track.offsetWidth = 480;
}
// aria-valuenow counts within the selected local day, which starts at h5 in Etc/GMT+5.
const localHour = (t: Mounted) => Number(t.track.getAttribute('aria-valuenow')) + 5;

type Animated = ReturnType<typeof animated> & { onIntent: Mock };
/** A check between steps: the exact onSelect calls, queued animation frames, aria-valuenow, clock text, or onIntent calls. */
type Check = { calls?: [number, string][]; queued?: number; now?: string; time?: string; intents?: number[][] };
type Step = string | Check | ((t: Animated) => unknown);
const echo: Step = t => t.onSelect.mockImplementation(index => t.timeline.update(t.frames, t.frames[index]!.id));
const once = (action: (t: Animated) => unknown): Step => t => t.onSelect.mockImplementationOnce(() => action(t));
const intent = (action: (t: Animated) => unknown): Step => t => t.onIntent.mockImplementation(() => action(t));
const T18 = '18:00 (18:00 UTC)';
const dragRows: { name: string; steps: Step[]; timers?: boolean; intent?: boolean }[] = [
  { name: 'coalesces drag scene work while immediately moving the playhead',
    steps: ['down 0; move 60; move 120; move 180', { time: T18, calls: [], queued: 1 }, 'flush', { calls: [[3, 'none']] }, 'up 180', { calls: [[3, 'none'], [3, 'push']] }] },
  { name: 'preserves the pending playhead across unchanged scene updates',
    steps: ['down 0; move 180; select h0', { time: T18 }, 'flush', { calls: [[3, 'none']] }, 'select h18; up 180', { calls: [[3, 'none'], [3, 'push']] }] },
  { name: 'commits the newest release position and cancels its queued scene update', steps: ['down 0; move 60; up 120', { calls: [[2, 'push']], queued: 0 }, 'flush', { calls: [[2, 'push']] }] },
  { name: 'restores the starting scene without a history entry when a drag returns',
    steps: ['down 0; move 180; flush; move 0; up 0', { calls: [[3, 'none'], [0, 'replace']] }, 'flush', { calls: [[3, 'none'], [0, 'replace']] }] },
  { name: 'replaces restored starting scene after a previously delivered drag frame', steps: ['down 0; move 60; flush; move 0; up 0', { calls: [[1, 'none'], [0, 'replace']] }] },
  ...['up', 'cancel'].map(end => ({ name: `replaces a changed gesture returned to start before RAF on pointer${end}`,
    steps: [`down 0; move 60; move 0; ${end} 0`, { calls: [[0, 'replace']], queued: 0 }, 'flush', { calls: [[0, 'replace']] }] as Step[] })),
  { name: 'invalidates a queued drag when the frame axis changes', steps: ['down 0; move 180', t => t.timeline.update(hours.slice(0, 3), 'h0'), { queued: 0 }, 'move 120; up 120; flush', { calls: [] }] },
  ...([['selection', 'select h6'], ['frames', t => t.timeline.update(hours.map((frame, index) => index === 1 ? { ...frame, validTime: '2026-11-14T07:00:00Z' } : frame), 'h0')],
    ['disabled', t => t.timeline.update(hours, 'h0', true)]] as [string, Step][]).map(([change, step]) => ({
    name: `invalidates pending drag and release after external ${change} change`, steps: ['down 0; move 180', step, { queued: 0 }, 'up 120; flush', { calls: [] }] })),
  { name: 'does not select for an unchanged click or invalidated external update', steps: ['down 0; up 0; down 0; move 60; select h12; up 60; flush', { calls: [] }] },
  { name: 'lets an immediate keyboard selection supersede a queued drag', steps: ['down 0; move 180; key End', { calls: [[3, 'replace']], queued: 0 }, 'up 60; flush', { calls: [[3, 'replace']] }] },
  { name: 'cancels queued drag work on destruction', steps: ['down 0; move 180; destroy', { queued: 0 }, 'flush', { calls: [] }] },
  { name: 'ignores a second pointer and commits the first pointer position', steps: ['down 0; move 60; down 180 2; move 180 2; up 180 2', { now: '1' }, 'up 60', { calls: [[1, 'push']] }, 'flush'] },
  { name: 'lets a day pick and a key supersede pending drag work', timers: true, steps: ['down 0; move 180; day 0', { calls: [[3, 'push']] }, 'up 60', { queued: 0 },
    'flush', t => { t.timeline.update(hours.slice(0, 2), 'h0'); t.onSelect.mockClear(); }, 'down 0; move 60; key Home', { calls: [[0, 'replace']] }, 'up 60; flush', { calls: [[0, 'replace']] }] },
  ...[['day', 'day 0', 'push'], ['key', 'key End', 'replace']].map(([kind, control, history]) => ({ name: `commits same-frame ${kind} selection after a drag scene was delivered`,
    steps: [`down 0; move 180; flush; ${control}; up 60`, { calls: [[3, 'none'], [3, history]] }] as Step[] })),
  ...[['day', 'day 0'], ['key', 'key End']].map(([kind, control]) => {
    let calls = 0;
    return { name: `does not select again on release when ${kind} supersedes drag`, timers: true,
      steps: [`down 0; move 60; flush; ${control}`, t => { calls = t.onSelect.mock.calls.length; }, 'up 60; flush', t => expect(t.onSelect).toHaveBeenCalledTimes(calls)] as Step[] };
  }),
  { name: 'recognizes synchronous scene echoes and preserves a pending playhead on old scene updates',
    steps: [echo, 'down 0; move 60; flush; move 180', t => t.timeline.update(hours.map(frame => ({ ...frame })), 'h6'), { time: T18 }, 'flush; up 180', { calls: [[1, 'none'], [3, 'none'], [3, 'push']] }] },
  { name: 'pushes the final scene after a synchronous RAF echo', steps: [echo, 'down 0; move 60; flush; up 60', { calls: [[1, 'none'], [1, 'push']] }] },
  { name: 'does not seek a pointercancel coordinate and permits reentrant RAF scheduling',
    // A cancelled gesture keeps its last frame and replaces the history entry.
    steps: [once(t => play(t, 'move 120')), 'down 0; move 60; flush', { queued: 1 }, 'flush; cancel 180', { calls: [[1, 'none'], [2, 'none'], [2, 'replace']] }] },
  { name: 'does not disturb state after final onSelect causes destroy', steps: [once(t => t.timeline.destroy()), 'down 0; up 60', { calls: [[1, 'push']] }, 'flush'] },
  { name: 'does not disturb state after final onSelect causes disable', steps: [once(t => t.timeline.update(hours, 'h6', true)), 'down 0; up 60', { calls: [[1, 'push']] }, 'flush'] },
  { name: 'does not disturb state after final onSelect causes external', steps: [once(t => play(t, 'select h12')), 'down 0; up 60', { calls: [[1, 'push']] }, { now: '2' }, 'flush'] },
  { name: 'does not disturb state after final onSelect causes new gesture',
    steps: [once(t => play(t, 'down 120')), 'down 0; up 60', { calls: [[1, 'push']] }, 'up 120', { calls: [[1, 'push'], [2, 'push']] }, 'flush', { calls: [[1, 'push'], [2, 'push']] }] },
  { name: 'announces each changed drag intent before coalesced scene delivery', intent: true, steps: ['down 60; move 60; move 120; move 120', { intents: [[1], [2]], calls: [] }, 'flush', { calls: [[2, 'none']] },
    'up 180', { intents: [[1], [2], [3]], calls: [[2, 'none'], [3, 'push']] }] },
  ...([['destroy', t => t.timeline.destroy()], ['disable', t => t.timeline.update(hours, 'h0', true)], ['cancel', t => t.timeline.cancelGesture()]] as [string, (t: Animated) => unknown][]).map(([action, call]) => ({
    name: `stops the gesture when onIntent synchronously calls ${action}`, intent: true, steps: [intent(call), 'down 60; up 120; flush', { intents: [[1]], queued: 0, calls: [] }] as Step[] })),
  { name: 'does not commit release when onIntent invalidates the gesture', intent: true, steps: [intent(t => t.timeline.cancelGesture()), 'down 0; up 120; flush', { intents: [[2]], calls: [], now: '0' }] },
  { name: 'does not let a reentrant release invalidate a newly started gesture', intent: true,
    steps: [t => t.onIntent.mockImplementationOnce(() => { t.timeline.cancelGesture(); play(t, 'down 180'); }), 'down 0; up 120', { intents: [[2], [3]], queued: 1 }, 'up 180; flush', { calls: [[3, 'push']] }] }
];
it.each(dragRows.map(row => [row.name, row] as const))('%s', (_name, { steps, timers, intent }) => {
  if (timers) vi.useFakeTimers();
  const onIntent = vi.fn(), t: Animated = { ...animated(intent ? { onIntent } : {}), onIntent };
  for (const step of steps) {
    if (typeof step === 'string') play(t, step);
    else if (typeof step === 'function') step(t);
    else {
      if (step.calls) expect(t.onSelect.mock.calls).toEqual(step.calls);
      if (step.intents) expect(onIntent.mock.calls).toEqual(step.intents);
      if (step.queued !== undefined) expect(t.callbacks.size).toBe(step.queued);
      if (step.now) expect(t.track.getAttribute('aria-valuenow')).toBe(step.now);
      if (step.time) expect(text(t.root, 'ct-time')).toBe(step.time);
    }
  }
  t.timeline.destroy();
});

it('reuses timeline decorations and labels throughout a drag', () => {
  const t = animated(), { root, onSelect, callbacks } = t;
  play(t, 'down 0');
  const ticks = [...byClass(root, 'ct-ticks').children], label = byClass(root, 'ct-time-local'), created = doc.elements.length;
  for (let index = 0; index < 100; index++) play(t, `move ${index % 2 ? 180 : 60}`);
  expect(doc.elements.length).toBe(created);
  expect(byClass(root, 'ct-ticks').children).toEqual(ticks);
  expect(byClass(root, 'ct-time-local')).toBe(label);
  expect(text(root, 'ct-time')).toBe(T18);
  expect(callbacks.size).toBe(1);
  expect(onSelect).not.toHaveBeenCalled();
  play(t, 'flush');
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(3, 'none');
  play(t, 'up 180; destroy');
});
it('skips unchanged frame updates and active-gesture scene echoes', () => {
  const t = animated(), { track, timeline } = t;
  const created = doc.elements.length, measure = vi.spyOn(track, 'getBoundingClientRect');
  for (let index = 0; index < 100; index++) timeline.update(hours.map(frame => ({ ...frame })), 'h0');
  expect(doc.elements.length).toBe(created);
  expect(measure).not.toHaveBeenCalled();
  play(t, 'down 0; move 60');
  const dragged = doc.elements.length;
  measure.mockClear();
  play(t, 'select h0');
  expect(measure).not.toHaveBeenCalled();
  expect(doc.elements.length).toBe(dragged);
  expect(track.getAttribute('aria-valuenow')).toBe('1');
  play(t, 'flush; up 60; destroy');
});
it.each([
  ['does not re-seek a repeated release coordinate after opening a folded night', 10],
  ['ignores subpixel movement on release after opening a folded night', 10.5]
])('%s', (_name, release) => {
  const t = animated();
  openNight(t);
  play(t, 'down 10');
  const selected = localHour(t);
  if (release === 10) expect(selected).not.toBe(21);
  if (release === 10) expect(moons(t.root)).toBe(1);
  if (release !== 10) play(t, `move ${release}`);
  play(t, `up ${release}`);
  expect(t.onSelect.mock.calls).toEqual([[selected, 'push']]);
  play(t, 'flush; destroy');
});
it('preserves the frozen night scale across old scene updates and synchronous echoes', () => {
  const t = animated(), { root } = t;
  openNight(t);
  t.onSelect.mockImplementation(index => t.timeline.update(t.frames, t.frames[index]!.id));
  const scale = buildDayScale(480, solarMinuteBounds(37.54, -77.46, '2026-11-16', -300), 16 * 60);
  const evening = scale.segments.find(segment => segment.kind === 'evening')!, nightX = (evening.x0 + evening.x1) / 2;
  play(t, `down ${minuteToX(scale, 16 * 60)}; move ${nightX}; select h21`);
  expect(moons(root)).toBe(2);
  play(t, 'flush');
  expect(moons(root)).toBe(2);
  play(t, `up ${nightX}`);
  expect(moons(root)).toBe(1);
  t.timeline.destroy();
});
it('cancels a pending gesture before an external selection of the acknowledged scene', () => {
  const t = animated(), { track, timeline, onSelect, callbacks } = t;
  play(t, 'down 0; move 60; flush; move 180; select h6');
  expect(track.getAttribute('aria-valuenow')).toBe('3');
  timeline.cancelGesture();
  expect(track.getAttribute('aria-valuenow')).toBe('1');
  expect(text(t.root, 'ct-time')).toBe('06:00 (06:00 UTC)');
  expect(callbacks.size).toBe(0);
  play(t, 'select h6; up 180; flush');
  expect(onSelect.mock.calls).toEqual([[1, 'none']]);
  timeline.cancelGesture();
  timeline.destroy();
  timeline.cancelGesture();
});
it('returns cancellation state based on the acknowledged scene without completing', () => {
  const t = animated(), { track, timeline, onSelect } = t;
  expect(timeline.cancelGesture()).toBeNull();
  play(t, 'down 0');
  expect(timeline.cancelGesture()).toEqual({ changed: false, delivered: false });
  play(t, 'down 0; move 60');
  expect(timeline.cancelGesture()).toEqual({ changed: true, delivered: false });
  play(t, 'flush');
  expect(onSelect).not.toHaveBeenCalled();
  play(t, 'down 0; move 60; flush; move 120');
  expect(timeline.cancelGesture()).toEqual({ changed: true, delivered: true });
  expect(track.getAttribute('aria-valuenow')).toBe('1');
  play(t, 'up 120; flush');
  expect(onSelect.mock.calls).toEqual([[1, 'none']]);
  timeline.destroy();
  expect(timeline.cancelGesture()).toBeNull();
});
it('cancels an obsolete Auto-like result before the next drag scene is delivered', async () => {
  let generation = 0, resolve!: () => void;
  const t = animated({ onIntent: () => { generation++; } }), requested = generation;
  const result = new Promise<void>(done => { resolve = done; }).then(() => { if (requested === generation) play(t, 'select h6'); });
  play(t, 'down 0; move 180');
  resolve();
  await result;
  expect(t.track.getAttribute('aria-valuenow')).toBe('3');
  expect(t.onSelect).not.toHaveBeenCalled();
  play(t, 'flush');
  expect(t.onSelect.mock.calls).toEqual([[3, 'none']]);
  play(t, 'up 180; destroy');
});

it('tracks pointer arbitrarily across sparse 3-hour intervals while dragging and snaps playhead to selected hour on release', () => {
  const t = mount(), { root, onSelect, timeline, track } = t;
  const [playhead, ghost, loupe] = ['ct-playhead', 'ct-snap-ghost', 'ct-loupe'].map(name => byClass(root, name)) as [Element, Element, Element];
  track.offsetWidth = 240; // 10 px per hour on the linear 24 h scale
  timeline.update(hourFrames([9, 12, 15, 18]), 'h12');
  expect([playhead.style.left, hidden(ghost), hidden(loupe)]).toEqual(['50%', '', '']);
  // Press at 12:00 and drag into the 3-hour gap at 13:12.
  play(t, 'down 120; move 132');
  expect(root.hasAttribute('data-scrubbing')).toBe(true);
  expect([playhead.style.left, hidden(ghost), ghost.style.left, hidden(loupe), loupe.textContent]).toEqual(['55%', null, '50%', null, 'Sat 14 · 12:00']);
  expect(onSelect).not.toHaveBeenCalled();
  // Past the midpoint (14:00) the nearest frame flips to h15 while the playhead stays under the finger.
  play(t, 'move 140');
  expect([playhead.style.left, ghost.style.left, loupe.textContent]).toEqual(['58.3%', '62.5%', 'Sat 14 · 15:00']);
  expect(onSelect).toHaveBeenLastCalledWith(2, 'none');
  // Into the hatched tail at 22:00.
  play(t, 'move 220');
  expect([playhead.style.left, ghost.style.left, loupe.textContent]).toEqual(['91.7%', '75%', 'Sat 14 · 18:00']);
  // Release: the playhead jumps to the selected 18:00 frame and the loupe and ghost hide.
  play(t, 'up 220');
  expect(root.hasAttribute('data-scrubbing')).toBe(false);
  expect([playhead.style.left, hidden(ghost), hidden(loupe)]).toEqual(['75%', '', '']);
  expect(onSelect).toHaveBeenLastCalledWith(3, 'push');
  timeline.destroy();
});
it('shows overview readiness on the track', () => {
  const { root, timeline } = mount(), progress = byClass(root, 'ct-progress');
  timeline.update(frames, 'a');
  timeline.setReadiness?.(10, 40, true);
  expect(hidden(progress)).toBeNull();
  expect(byClass(root, 'ct-progress-bar').style.transform).toBe('scaleX(0.25)');
  timeline.setReadiness?.(40, 40, false);
  expect(hidden(progress)).toBe('');
  timeline.destroy();
});
it('highlights multi-day window pills cleanly and clears them when closed', () => {
  const { root, timeline } = mount();
  const multiDay = [{ id: 'f12', validTime: '2026-11-13T12:00:00Z' }, { id: 's12', validTime: '2026-11-15T12:00:00Z' }, { id: 'm12', validTime: '2026-11-16T12:00:00Z' }];
  timeline.update(multiDay, 'f12');
  const days = named(root, 'ct-day'), inWindow = () => days.map(day => day.hasAttribute('data-in-window'));
  expect(days.map(day => day.dataset.day)).toEqual(['2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16']);
  // Only available days receive .is-in-window; the unavailable Sat 14 gap does not.
  timeline.setHighlightedDays?.(['2026-11-13', '2026-11-14', '2026-11-15']);
  expect(inWindow()).toEqual([true, false, true, false]);
  // One outline spans the shown days, gap included.
  const frame = byClass(root, 'ct-day-frame'), placed = () => [hidden(frame), frame.style['--frame-start'], frame.style['--frame-span'], frame.style['--day-count']];
  expect(placed()).toEqual([null, '0', '3', '4']);
  timeline.update(multiDay, 's12');
  expect(inWindow()).toEqual([true, false, true, false]);
  timeline.setHighlightedDays?.(['2026-11-15']);
  expect(placed()).toEqual([null, '2', '1', '4']);
  timeline.setHighlightedDays?.(null);
  expect(inWindow()).toEqual([false, false, false, false]);
  expect(hidden(frame)).toBe('');
  timeline.destroy();
});

const comparison: TimelineFrame[] = [
  { id: 'd1-14', validTime: '2026-11-13T14:00:00Z' },
  { id: 'd2-03', validTime: '2026-11-14T03:00:00Z' },
  { id: 'd2-15', validTime: '2026-11-14T15:00:00Z' },
  { id: 'd3-14', validTime: '2026-11-15T14:00:00Z' },
  { id: 'd3-15', validTime: '2026-11-15T15:00:00Z' }
];
/** A UTC timeline over `comparison` showing `selected`, with day buttons laid out 60 px apart. */
function days(selected = 'd1-14', options: Partial<CompactTimelineOptions> = {}, view?: object) {
  const t = mount({ timeZone: 'UTC', ...options }, view);
  t.frames = comparison;
  t.timeline.update(comparison, selected);
  const buttons = named(t.root, 'ct-day');
  buttons.forEach((button, index) => { button.offsetLeft = index * 60; button.offsetWidth = 56; });
  return { ...t, row: byClass(t.root, 'ct-days'), buttons };
}
const slide = (t: ReturnType<typeof days>, script: string) => play(t, script, t.row);
const note = (root: Element) => byClass(root, 'ct-note');

it('keeps the comparison hour across a sparse day', () => {
  const { buttons, onSelect, timeline } = days();
  click(buttons[1]!);
  expect(onSelect).toHaveBeenLastCalledWith(2, 'push');
  timeline.update(comparison, 'd2-15');
  click(buttons[2]!);
  expect(onSelect).toHaveBeenLastCalledWith(3, 'push');
  timeline.destroy();
});
it('keeps the second repeated DST hour when its own day is picked again', () => {
  const { root, onSelect, timeline } = mount({ timeZone: 'America/New_York' });
  timeline.update([{ id: 'first-01', validTime: '2026-11-01T05:00:00Z' }, { id: 'second-01', validTime: '2026-11-01T06:00:00Z' }], 'second-01');
  click(named(root, 'ct-day')[0]!);
  expect(onSelect).not.toHaveBeenCalled();
  timeline.destroy();
});
it('moves a focused day to the next day at the same hour, not the next frame', () => {
  const { buttons, onSelect, timeline } = days();
  buttons[0]!.focus();
  key(buttons[0]!, 'ArrowRight');
  expect(onSelect).toHaveBeenLastCalledWith(2, 'push');
  timeline.destroy();
});
it('keeps an hour drag inside the selected day', () => {
  const t = days('d2-15');
  t.track.offsetWidth = 240;
  play(t, 'down 200; move 230; move 250; move 270; move 300; move 340; up 340');
  expect(t.onSelect.mock.calls.every(([index]) => index === 1 || index === 2)).toBe(true);
  t.timeline.destroy();
});
it('drags across days at the comparison hour, then commits once and swallows the click', () => {
  const t = days(), { root, onSelect, buttons } = t;
  slide(t, 'down 20; move 24');
  expect(onSelect).not.toHaveBeenCalled();
  slide(t, 'move 80');
  expect(onSelect).toHaveBeenLastCalledWith(2, 'none');
  expect(note(root).textContent).toBe('Nearest to 14:00');
  slide(t, 'move 140');
  expect(onSelect).toHaveBeenLastCalledWith(3, 'none');
  slide(t, 'move 900; up 900');
  expect(onSelect).toHaveBeenLastCalledWith(3, 'push');
  expect(onSelect.mock.calls.filter(([, history]) => history !== 'none')).toHaveLength(1);
  click(buttons[2]!);
  expect(onSelect).toHaveBeenCalledTimes(3);
  expect(hidden(note(root))).toBe('');
  t.timeline.destroy();
});
it('returns to the starting frame when a day drag comes back, with no new history entry', () => {
  const t = days('d2-03');
  slide(t, 'down 80; move 140');
  expect(t.onSelect).toHaveBeenLastCalledWith(3, 'none');
  slide(t, 'move 80; up 80');
  expect(t.onSelect).toHaveBeenLastCalledWith(1, 'replace');
  t.timeline.destroy();
});
it('leaves a day press under 6px to the click and drops a day drag on a zone change', () => {
  const t = days(), { onSelect, timeline } = t;
  slide(t, 'down 70; move 74; up 74');
  click(t.buttons[1]!);
  expect(onSelect.mock.calls).toEqual([[2, 'push']]);
  play(t, 'select d2-15');
  slide(t, 'down 80; move 140');
  timeline.setTimeZone('Asia/Tokyo');
  // The frame the drag put on screen is committed, so the URL follows the map.
  expect(onSelect.mock.calls.slice(-2)).toEqual([[3, 'none'], [3, 'replace']]);
  slide(t, 'up 140');
  expect(onSelect.mock.calls.at(-1)).toEqual([3, 'replace']);
  timeline.destroy();
});
it('resets the comparison hour when the rail or an outside selection moves the time', () => {
  const t = days(), { root, buttons } = t;
  click(buttons[1]!);
  play(t, 'select d2-15');
  expect(note(root).textContent).toBe('Nearest to 14:00');
  play(t, 'select d2-03');
  expect(hidden(note(root))).toBe('');
  click(buttons[2]!);
  expect(t.onSelect).toHaveBeenLastCalledWith(3, 'push');
  t.timeline.destroy();
});
it('puts the on-screen hour ahead of the comparison note while it loads', () => {
  const t = days(), { root, timeline } = t;
  click(t.buttons[1]!);
  play(t, 'select d2-15');
  timeline.setShowing?.('Showing Fri 14:00 · loading');
  expect(note(root).textContent).toBe('Showing Fri 14:00 · loading');
  timeline.setShowing?.('');
  expect(note(root).textContent).toBe('Nearest to 14:00');
  timeline.destroy();
});

it('dims the selected time while the requested hour lies outside the frames', () => {
  const { root, timeline } = days();
  timeline.setStale?.(true);
  expect(root.hasAttribute('data-stale')).toBe(true);
  timeline.setStale?.(false);
  expect(root.hasAttribute('data-stale')).toBe(false);
  timeline.destroy();
});

/** `days()` with day previews drawn in the state `state(index)` returns. */
function previews(state: (index: number) => 'ready' | 'pending' | 'unavailable' = () => 'ready') {
  const draw = vi.fn((index: number, _target: unknown, _width: number, _height: number) => state(index)), prefer = vi.fn();
  const t = days('d1-14', { preview: { draw: draw as never, prefer } });
  t.timeline.refreshPreviews?.();
  return { ...t, draw, prefer, loupe: byClass(t.root, 'ct-day-loupe') };
}
it('draws each day card at its comparison-hour frame and asks for those frames first', () => {
  const { buttons, timeline, draw, prefer } = previews(index => index === 3 ? 'pending' : 'ready');
  expect(draw.mock.calls.map(([index]) => index)).toEqual(expect.arrayContaining([0, 2, 3]));
  expect(prefer).toHaveBeenLastCalledWith([0, 2, 3]);
  expect(buttons.map(button => button.classList.contains('has-thumb'))).toEqual([true, true, true]);
  expect(buttons[2]!.getAttribute('aria-busy') === 'true').toBe(true);
  timeline.destroy();
});
it('keeps plain date buttons when the source has no preview', () => {
  const t = previews(() => 'unavailable');
  expect(t.buttons.some(button => button.classList.contains('has-thumb'))).toBe(false);
  slide(t, 'down 70');
  expect(hidden(t.loupe)).toBe('');
  t.timeline.destroy();
});
it('shows the enlarged preview only once a press slides, follows it across days, and closes on release', () => {
  const t = previews(), title = byClass(t.root, 'ct-day-loupe-title');
  slide(t, 'down 80');
  expect(hidden(t.loupe)).toBe('');
  slide(t, 'move 88');
  expect(title.textContent).toBe('Sat 14 Nov · 15:00');
  t.draw.mockClear();
  slide(t, 'move 140');
  expect(title.textContent).toBe('Sun 15 Nov · 14:00');
  expect(t.draw.mock.calls.some(([index, , width]) => index === 3 && width === 36)).toBe(true);
  slide(t, 'up 140');
  expect(hidden(t.loupe)).toBe('');
  t.timeline.destroy();
});
it('shows the start day in the enlarged preview when a drag slides back onto it', () => {
  const t = previews();
  slide(t, 'down 80; move 20');
  expect(text(t.root, 'ct-day-loupe-title')).toMatch(/^Fri 13 Nov/);
  t.timeline.destroy();
});
/** Day previews under a `matchMedia` whose answer `matches(query)` decides; `media.matches` can flip mid-drag. */
function mediaPreviews(matches: (query: string) => boolean) {
  const media = { matches: false };
  const t = days('d1-14', { preview: { draw: (() => 'ready') as never, prefer: vi.fn() } }, { matchMedia: (query: string) => { media.matches = matches(query); return media; } });
  return { ...t, media, loupe: byClass(t.root, 'ct-day-loupe') };
}
it.each([
  ['an upright phone', (query: string) => query.includes('(max-width: 760px)')],
  ['a phone in landscape', (query: string) => query.includes('(max-height: 560px)')]
])('keeps the enlarged preview closed on %s', (_name, matches) => {
  const { row, timeline, onSelect, loupe } = mediaPreviews(matches);
  touch(row, 'pointerdown', 80);
  touch(row, 'pointermove', 140);
  expect(hidden(loupe)).toBe('');
  expect(onSelect).toHaveBeenCalled();
  timeline.destroy();
});
it('shows the enlarged preview on larger screens and closes it when the screen shrinks mid-drag', () => {
  const t = mediaPreviews(() => false);
  slide(t, 'down 80; move 88');
  expect(hidden(t.loupe)).toBeNull();
  t.media.matches = true;
  slide(t, 'move 140');
  expect(hidden(t.loupe)).toBe('');
  t.timeline.destroy();
});
it('ends a day press released off the timeline, so the rail works again', () => {
  const t = previews(), { timeline } = t;
  slide(t, 'down 80');
  expect(timeline.cancelGesture()).not.toBeNull();
  slide(t, 'down 80');
  pointer(doc as unknown as Element, 'pointerup', 80);
  expect(timeline.cancelGesture()).toBeNull();
  expect(t.onSelect).not.toHaveBeenCalled();
  timeline.destroy();
});
it('drops only the click that trails a day drag, not a later keyboard pick', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
  const t = days(), { onSelect } = t;
  slide(t, 'down 20; move 80; up 80');
  const calls = onSelect.mock.calls.length;
  now.mockReturnValue(5_000);
  click(t.buttons[2]!);
  expect(onSelect.mock.calls.length).toBe(calls + 1);
  now.mockRestore();
  t.timeline.destroy();
});
it('moves the hour on a touch only once the finger slides or lifts', () => {
  const { onSelect, timeline, track } = days('d3-14');
  track.offsetWidth = 480;
  touch(track, 'pointerdown', 470);
  touch(track, 'pointermove', 472);
  expect(onSelect).not.toHaveBeenCalled();
  touch(track, 'pointerup', 472);
  expect(onSelect).toHaveBeenLastCalledWith(4, 'push');
  timeline.destroy();
});
it('opens the enlarged preview on touch only once the drag starts, and Escape closes just the preview', () => {
  const t = previews(), { row, buttons, loupe } = t;
  touch(row, 'pointerdown', 80);
  expect(hidden(loupe)).toBe('');
  touch(row, 'pointermove', 140);
  expect(hidden(loupe)).toBeNull();
  touch(row, 'pointerup', 140);
  expect(key(buttons[0]!, 'Escape').defaultPrevented).toBe(false);
  slide(t, 'down 80; move 140');
  expect(key(buttons[1]!, 'Escape').defaultPrevented).toBe(true);
  expect(hidden(loupe)).toBe('');
  t.timeline.destroy();
});
it('keeps every other day on its nearest valid frame while the rail scrubs the selected day', () => {
  vi.useFakeTimers();
  const t = previews(), { root, timeline, prefer, draw, track } = t;
  play(t, 'select d2-03');
  timeline.refreshPreviews?.();
  track.offsetWidth = 480;
  const badges = () => named(root, 'ct-day-thumb-time').map(badge => hidden(badge) === null ? badge.textContent : '');
  expect(prefer).toHaveBeenLastCalledWith([0, 1, 3]);
  expect(badges()).toEqual(['14:00', '', '14:00']);
  prefer.mockClear();
  draw.mockClear();
  play(t, 'down 470; move 472');
  // Cards follow the scrubbed hour, each to a frame of its own day; preparation waits for the release.
  const drawn = new Set(draw.mock.calls.map(([index]) => index));
  expect([drawn.has(2), drawn.has(4), drawn.has(3)]).toEqual([true, true, false]);
  expect(prefer).not.toHaveBeenCalled();
  vi.advanceTimersByTime(200);
  expect(prefer).toHaveBeenLastCalledWith([0, 2, 4]);
  play(t, 'up 472');
  expect(prefer).toHaveBeenLastCalledWith([0, 2, 4]);
  expect(badges()).toEqual(['14:00', '', '']);
  timeline.destroy();
});
