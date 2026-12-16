import { afterEach, expect, it, vi, type Mock } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { outlookShiftKit, type PinnedBuild } from '@av/client';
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
  closest(selector: string): Element | null {
    if (selector !== '[data-outlook]') throw new Error(`Unsupported selector ${selector}`);
    return this.dataset.outlook !== undefined ? this : this.parentNode?.closest(selector) ?? null;
  }
  get nextElementSibling(): Element | null { const siblings = this.parentNode?.children ?? []; return siblings[siblings.indexOf(this) + 1] ?? null; }
  get lastElementChild(): Element | null { return this.children.at(-1) ?? null; }
  get previousElementSibling(): Element | null { const siblings = this.parentNode?.children ?? []; return siblings[siblings.indexOf(this) - 1] ?? null; }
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
const labels = (root: Element, name: string) => named(root, name).map(element => element.textContent);
const hidden = (element: Element) => element.getAttribute('hidden');
function key(element: Element, value: string): Event {
  const event = new Event('keydown', { cancelable: true });
  Object.defineProperty(event, 'key', { value });
  element.dispatchEvent(event);
  return event;
}
function pointer(element: Element, type: string, clientX: number, pointerId = 1, pointerType?: string, clientY = 0): void {
  const event = new Event(type);
  Object.defineProperties(event, { clientX: { value: clientX }, clientY: { value: clientY }, button: { value: 0 }, pointerId: { value: pointerId }, ...(pointerType ? { pointerType: { value: pointerType } } : {}) });
  element.dispatchEvent(event);
}
const touch = (element: Element, type: string, clientX: number, clientY = 0) => pointer(element, type, clientX, 7, 'touch', clientY);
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
 * `key K` on the track, `select ID` (outside update of `t.frames`), `destroy`.
 */
function play(t: Mounted, script: string, target = t.track): void {
  for (const step of script.split(/;\s*/)) {
    const [verb, arg = '', id] = step.split(' ');
    if (['down', 'move', 'up', 'cancel'].includes(verb!)) pointer(target, verb === 'cancel' ? 'pointercancel' : `pointer${verb}`, Number(arg), id ? Number(id) : 1);
    else if (verb === 'flush') t.flush();
    else if (verb === 'key') key(t.track, arg);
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
  { name: 'returns to the starting frame on Escape, even after a press delivered its frame', steps: ['down 120; flush; key Escape', { calls: [[2, 'none'], [0, 'replace']] }, 'up 120; flush', { calls: [[2, 'none'], [0, 'replace']] }] },
  { name: 'cancels queued drag work on destruction', steps: ['down 0; move 180; destroy', { queued: 0 }, 'flush', { calls: [] }] },
  { name: 'ignores a second pointer and commits the first pointer position', steps: ['down 0; move 60; down 180 2; move 180 2; up 180 2', { now: '1' }, 'up 60', { calls: [[1, 'push']] }, 'flush'] },
  { name: 'lets a key supersede pending drag work', steps: ['down 0; move 60; key Home', { calls: [[0, 'replace']] }, 'up 60; flush', { calls: [[0, 'replace']] }] },
  { name: 'commits same-frame key selection after a drag scene was delivered', steps: ['down 0; move 180; flush; key End; up 60', { calls: [[3, 'none'], [3, 'replace']] }] },
  ...[['key', 'key End']].map(([kind, control]) => {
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
  const hours = [...byClass(root, 'ct-cells').children], label = byClass(root, 'ct-time-local'), created = doc.elements.length;
  for (let index = 0; index < 100; index++) play(t, `move ${index % 2 ? 180 : 60}`);
  expect(doc.elements.length).toBe(created);
  expect(byClass(root, 'ct-cells').children).toEqual(hours);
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
it('cancels a pending gesture before an external selection of the acknowledged scene', () => {
  const t = animated(), { track, timeline, onSelect, callbacks } = t;
  play(t, 'down 0; move 60; flush; move 180; select h6');
  expect(track.getAttribute('aria-valuenow')).toBe('3');
  timeline.cancelGesture();
  expect(track.getAttribute('aria-valuenow')).toBe('1');
  expect(text(t.root, 'ct-time')).toBe('06:00 (06:00 UTC)');
  // A narrow screen shows the short form, which leaves out whole-hour minutes.
  expect((byClass(t.root, 'ct-time-utc') as unknown as HTMLElement).dataset.short).toBe('06Z');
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

it('selects the nearest hour while dragging and parks the dot on that hour', () => {
  const t = mount(), { root, onSelect, timeline, track } = t;
  const [playhead, loupe] = ['ct-playhead', 'ct-loupe'].map(name => byClass(root, name)) as [Element, Element];
  track.offsetWidth = 240; // 10 px per hour on the linear 24 h scale
  timeline.update(hourFrames([9, 12, 15, 18]), 'h12');
  expect([playhead.style.left, hidden(loupe)]).toEqual(['50%', '']);
  // Press at 12:00 and drag to 13:12, still nearer 12:00 than 15:00.
  play(t, 'down 120; move 132');
  expect(root.hasAttribute('data-scrubbing')).toBe(true);
  expect([playhead.style.left, hidden(loupe), loupe.textContent, loupe.style.left]).toEqual(['50%', null, 'Sat 14 · 12:00', '132px']);
  expect(onSelect).not.toHaveBeenCalled();
  // 14:00 is nearer 15:00. The dot moves onto that hour.
  play(t, 'move 140');
  expect([playhead.style.left, loupe.textContent]).toEqual(['62.5%', 'Sat 14 · 15:00']);
  expect(onSelect).toHaveBeenLastCalledWith(2, 'none');
  // 22:00 is nearer 18:00.
  play(t, 'move 220');
  expect([playhead.style.left, loupe.textContent]).toEqual(['75%', 'Sat 14 · 18:00']);
  play(t, 'up 220');
  expect(root.hasAttribute('data-scrubbing')).toBe(false);
  expect([playhead.style.left, hidden(loupe)]).toEqual(['75%', '']);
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

/** Three UTC days of 3-hourly frames (no map centre, so each day spans its whole 24 h) on a 400 px rail with `selected` shown. */
const week = (['2026-11-13', '2026-11-14', '2026-11-15'] as const).flatMap(day => [0, 3, 6, 9, 12, 15, 18, 21].map(hour => ({ id: `${day.slice(8)}-${hour}`, validTime: `${day}T${String(hour).padStart(2, '0')}:00:00Z` })));
function weekRail(selected = '13-12', options: Partial<CompactTimelineOptions> = {}, view?: object) {
  const t = mount(options, view);
  const days = byClass(t.root, 'ct-days');
  days.offsetWidth = 400;
  t.track.offsetWidth = 400;
  t.frames = week;
  t.timeline.update(week, selected);
  return { ...t, days };
}
const chips = (root: Element) => named(root, 'ct-chip');
const id = (t: Mounted, call = t.onSelect.mock.calls.at(-1)) => call ? t.frames[call[0]]!.id : null;

it('lays one chip per day and the hours of the selected day', () => {
  const { root, timeline, track } = weekRail();
  expect(labels(root, 'ct-chip')).toEqual(['Fri 13', 'Sat 14', 'Sun 15']);
  expect(chips(root).map(chip => chip.dataset.selected)).toEqual(['', undefined, undefined]);
  expect(chips(root).every(chip => chip.style.width === undefined)).toBe(true);
  expect(labels(root, 'ct-cell')).toEqual(['00', '03', '06', '09', '12', '15', '18', '21']);
  expect(text(root, 'ct-time')).toBe('12:00 (12:00 UTC)');
  expect([track.getAttribute('aria-valuemin'), track.getAttribute('aria-valuemax'), track.getAttribute('aria-valuenow')]).toEqual(['0', '23', '4']);
  timeline.destroy();
});

it('scrubs days from the chips at the clock minute where the press began, and keeps the hour row on its day', () => {
  const t = weekRail(), { timeline } = t;
  play(t, 'down 20; move 200', t.days);
  expect(id(t)).toBe('14-12');
  play(t, 'move 380; up 380', t.days);
  expect(t.onSelect.mock.calls.at(-1)).toEqual([week.findIndex(frame => frame.id === '15-12'), 'push']);
  expect(chips(t.root).map(chip => chip.dataset.selected)).toEqual([undefined, undefined, '']);
  // An hour drag on Sunday stays on Sunday.
  play(t, 'down 200; move 20; up 20');
  expect(id(t)).toBe('15-0');
  timeline.destroy();
});

it('keeps every day chip the same width when another day is pressed', () => {
  const t = weekRail();
  const before = chips(t.root).map(chip => chip.style.width);
  play(t, 'down 345; up 345', t.days);
  expect(id(t)).toBe('15-12');
  expect(chips(t.root).map(chip => chip.style.width)).toEqual(before);
  t.timeline.destroy();
});

it('moves the hour on a touch only once it slides 4 px or lifts as a tap, and abandons a press slid upward', () => {
  const t = weekRail(), { track, onSelect } = t;
  touch(track, 'pointerdown', 345); touch(track, 'pointermove', 347);
  expect(onSelect).not.toHaveBeenCalled();
  touch(track, 'pointerup', 347);
  expect(id(t)).toBe('13-21');
  onSelect.mockClear();
  touch(track, 'pointerdown', 345, 100); touch(track, 'pointermove', 346, 70); touch(track, 'pointerup', 346, 70);
  expect(onSelect).not.toHaveBeenCalled();
  t.timeline.destroy();
});

it('steps keys across days like the app shortcuts, and Home and End within the day', () => {
  const t = weekRail('13-21'), { track } = t;
  expect(key(track, 'ArrowRight').defaultPrevented).toBe(true);
  expect(id(t)).toBe('14-0');
  key(track, 'PageDown');
  expect(id(t)).toBe('15-0');
  key(track, 'ArrowDown');
  expect(id(t)).toBe('14-21');
  key(track, 'Home');
  expect(id(t)).toBe('14-0');
  key(track, 'End');
  expect(t.onSelect.mock.calls.at(-1)).toEqual([week.findIndex(frame => frame.id === '14-21'), 'replace']);
  expect(doc.activeElement).toBe(track);
  t.timeline.destroy();
});

it('paints star colours per hour, hatches hazards and clears stale values and accessibility during loading', () => {
  const { root, timeline } = weekRail();
  const stars = new Map<string, number | 'hazard' | null>([['14-9', 2], ['14-12', 3.5], ['14-15', 5], ['13-12', 'hazard'], ['15-9', 4.5], ['15-12', 'hazard'], ['15-15', 4.5]]);
  timeline.setStars?.({ stars, palette: { colors: ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)'], hatch: 'var(--hatch)' }, state: 'ready' });
  const lane = byClass(chips(root)[1]!, 'ct-lane');
  expect(lane.style.background).toContain('var(--s4)');
  expect(lane.style.background).toContain('var(--s5)');
  expect(named(root, 'ct-hazard')).toHaveLength(2);
  const noon = named(root, 'ct-cell').find(cell => cell.dataset.index === '4')!;
  expect([noon.dataset.hazard, noon.style['--swatch-bg']]).toEqual(['', 'var(--hatch)']);
  expect(byClass(root, 'ct-track').getAttribute('aria-valuetext')).toMatch(/, hazard$/);
  expect(byClass(root, 'ct-cells').hasAttribute('data-stale')).toBe(false);
  timeline.setStars?.({ stars, palette: { colors: ['a'], hatch: null }, state: 'loading' });
  expect(byClass(root, 'ct-cells').hasAttribute('data-stale')).toBe(true);
  expect(byClass(root, 'ct-days').hasAttribute('data-stale')).toBe(true);
  expect(named(root, 'ct-hazard')).toHaveLength(0);
  expect(byClass(root, 'ct-track').getAttribute('aria-valuetext')).not.toMatch(/hazard|stars/);
  expect(byClass(root, 'ct-track').getAttribute('aria-busy')).toBe('true');
  timeline.setStars?.(null);
  expect(named(root, 'ct-lane')).toEqual([]);
  timeline.destroy();
});

it('breaks point windows at missed steps and clears them on loading or close', () => {
  const { root, timeline } = weekRail();
  const stars = new Map([['13-9', 3], ['13-12', 4], ['13-15', 3]]);
  const windowSteps = new Map([['13-9', 10800000], ['13-12', 10800000], ['13-15', 3600000]]);
  const paint = { stars, windowSteps, palette: { colors: ['a'], hatch: null } };
  timeline.setStars?.({ ...paint, state: 'ready' });
  expect(named(root, 'ct-window')).toHaveLength(2);
  expect(byClass(root, 'ct-track').getAttribute('aria-valuetext')).toContain('3+ star window');
  timeline.setStars?.({ ...paint, state: 'loading' });
  expect(named(root, 'ct-window')).toHaveLength(0);
  timeline.setStars?.(null);
  expect(byClass(root, 'ct-track').getAttribute('aria-valuetext')).not.toContain('window');
  timeline.destroy();
});

it('marks the days the Windgram shows', () => {
  const { root, timeline } = weekRail();
  timeline.setHighlightedDays?.(['2026-11-13', '2026-11-14']);
  expect(chips(root).map(chip => chip.dataset.highlight)).toEqual(['', '', undefined]);
  expect(chips(root)[0]!.dataset.selected).toBe('');
  timeline.setHighlightedDays?.(null);
  expect(chips(root).every(chip => chip.dataset.highlight === undefined)).toBe(true);
  timeline.destroy();
});

it('marks a day without frames and leaves a press there unselected', () => {
  const gap = [{ id: 'f', validTime: '2026-11-13T12:00:00Z' }, { id: 's', validTime: '2026-11-15T12:00:00Z' }];
  const t = mount();
  const days = byClass(t.root, 'ct-days');
  days.offsetWidth = 400;
  t.track.offsetWidth = 400;
  t.frames = gap;
  t.timeline.update(gap, 'f');
  expect(chips(t.root).filter(chip => chip.dataset.empty !== undefined)).toHaveLength(1);
  // Sat, the middle chip, has no hours.
  play(t, 'down 200; up 200', days);
  expect(t.onSelect).not.toHaveBeenCalled();
  play(t, 'down 300; up 300', days);
  expect(id(t)).toBe('s');
  t.timeline.destroy();
});

/** Hourly UTC frames over two days at the equator, so the selected day's nights fold to caps. */
function nights() {
  const hourly = ['2026-03-20', '2026-03-21'].flatMap(day => Array.from({ length: 24 }, (_, hour) => ({ id: `${day.slice(8)}-${hour}`, validTime: `${day}T${String(hour).padStart(2, '0')}:00:00Z` })));
  const t = mount({ timeZone: 'UTC', latitude: 0, longitude: 0 });
  t.track.offsetWidth = 400;
  t.frames = hourly;
  t.timeline.update(hourly, '20-12');
  const caps = named(t.root, 'ct-cap');
  const box = (cap: Element) => ({ left: Number.parseFloat(cap.style.left) / 100 * 400, width: Number.parseFloat(cap.style.width) / 100 * 400 });
  return { ...t, hourly, caps, morning: box(caps[0]!), evening: box(caps.at(-1)!) };
}
const hourOf = (t: Mounted) => Number(id(t)!.split('-')[1]);
const capCount = (root: Element) => named(root, 'ct-cap').length;

it('opens a moon cap onto the night hour nearest daylight, while a drag can pass further into the night', () => {
  const t = nights();
  expect(t.caps).toHaveLength(2);
  play(t, `down ${t.evening.left + t.evening.width / 2}; up ${t.evening.left + t.evening.width / 2}`);
  expect([id(t)!.slice(0, 2), hourOf(t) >= 17 && hourOf(t) <= 19]).toEqual(['20', true]);
  // The selected night hour unfolds that cap.
  expect(capCount(t.root)).toBe(1);
  play(t, 'select 20-12');
  expect(capCount(t.root)).toBe(2);
  play(t, `down ${t.morning.left + 1}; up ${t.morning.left + 1}`);
  expect([id(t)!.slice(0, 2), hourOf(t) >= 5 && hourOf(t) <= 7]).toEqual(['20', true]);
  play(t, 'select 20-12');
  play(t, `down 200; move ${t.evening.left + t.evening.width - 1}`);
  expect(hourOf(t) >= 22).toBe(true);
  play(t, `up ${t.evening.left + t.evening.width - 1}`);
  t.timeline.destroy();
});

it('holds a map centre that arrives mid-press until release', () => {
  const t = nights(), before = capCount(t.root);
  play(t, 'down 200');
  t.timeline.setMapCenter(89.9, 0);
  expect(capCount(t.root)).toBe(before);
  play(t, 'up 200');
  expect(capCount(t.root)).not.toBe(before);
  t.timeline.destroy();
});

/** A rail whose held-press preview draws `ready`, with fake timers and a media query that never hides it. */
function peeking() {
  vi.useFakeTimers();
  const prefer = vi.fn(), source = { draw: () => 'ready' as const, prefer };
  const view = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }), devicePixelRatio: 1 });
  const t = weekRail('13-12', { preview: source }, view);
  return { ...t, prefer, loupe: byClass(t.root, 'ct-day-loupe') };
}

it('previews another day while a touch is held, selects it on lift, and scrubs once it slides', () => {
  const t = peeking(), { loupe, prefer, onSelect } = t;
  touch(t.days, 'pointerdown', 345);
  vi.advanceTimersByTime(449);
  expect(hidden(loupe)).toBe('');
  vi.advanceTimersByTime(1);
  expect(hidden(loupe)).toBeNull();
  expect(prefer.mock.calls.at(-1)![0][0]).toBe(week.findIndex(frame => frame.id === '15-12'));
  expect(onSelect).not.toHaveBeenCalled();
  touch(t.days, 'pointerup', 345);
  expect([hidden(loupe), id(t)]).toEqual(['', '15-12']);
  t.timeline.destroy();

  const s = peeking();
  touch(s.days, 'pointerdown', 345);
  vi.advanceTimersByTime(450);
  touch(s.track, 'pointermove', 340);
  expect(hidden(s.loupe)).toBe('');
  expect(s.onSelect).toHaveBeenCalled();
  touch(s.track, 'pointerup', 340);
  s.timeline.destroy();
});

it('abandons a held preview on Escape, an upward slide, a cancelled gesture or teardown', () => {
  for (const end of ['escape', 'up', 'cancel', 'zone', 'destroy'] as const) {
    const t = peeking(), { track, loupe, onSelect, timeline } = t;
    touch(t.days, 'pointerdown', 345, 100);
    vi.advanceTimersByTime(450);
    expect(hidden(loupe)).toBeNull();
    if (end === 'escape') key(track, 'Escape');
    else if (end === 'up') touch(track, 'pointermove', 345, 60);
    else if (end === 'cancel') timeline.cancelGesture();
    else if (end === 'zone') timeline.setTimeZone('Etc/GMT+5');
    else timeline.destroy();
    expect(hidden(loupe)).toBe('');
    touch(t.days, 'pointerup', 345, 60);
    expect(onSelect).not.toHaveBeenCalled();
    timeline.destroy();
    vi.useRealTimers();
  }
});

it('never peeks at the selected day', () => {
  const t = peeking();
  touch(t.days, 'pointerdown', 90);
  vi.advanceTimersByTime(600);
  expect(hidden(t.loupe)).toBe('');
  t.timeline.destroy();
});

/** GFS 168 h from a Wednesday 9 Dec 2026 run: hourly to 24 h, then 3-hourly; the map ends at 72 h. */
const GFS_HOURS = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 48 }, (_, i) => 27 + i * 3)];
async function outlookRail(cycle: string, timeZone: string, width = 340, options: Partial<CompactTimelineOptions> = {}, view?: object) {
  const start = Date.parse(`2026-12-09T${cycle}:00:00Z`);
  const all = GFS_HOURS.map(hour => ({ id: `f${String(hour).padStart(3, '0')}`, validTime: new Date(start + hour * 3_600_000).toISOString() }));
  const map = all.filter((_, index) => GFS_HOURS[index]! <= 72), tail = all.slice(map.length);
  const onOutlookDay = vi.fn();
  const t = mount({ timeZone, onOutlookDay, ...options }, view);
  const days = byClass(t.root, 'ct-days');
  days.offsetWidth = width;
  t.track.offsetWidth = width;
  t.frames = map;
  t.timeline.update(map, map[0]!.id, false, tail);
  // The outlook code loads with the first tail.
  await vi.dynamicImportSettled();
  return { ...t, days, map, tail, onOutlookDay };
}
const outlookChips = (root: Element) => chips(root).filter(chip => chip.dataset.outlook !== undefined);
/** Dispatches `type` on the day row as if it hit `target` (the row listens; the mock DOM does not bubble). */
function on(days: Element, target: Element, type: string, clientX = 0, pointerType = 'mouse'): Event {
  const event = new Event(type, { cancelable: true });
  Object.defineProperties(event, { target: { value: target }, clientX: { value: clientX }, clientY: { value: 0 }, button: { value: 0 }, pointerId: { value: 1 }, pointerType: { value: pointerType } });
  days.dispatchEvent(event);
  return event;
}

it('adds hollow outlook buttons past the map with two-letter weekdays, named with their day figure', async () => {
  const t = await outlookRail('00', 'Europe/Zurich');
  expect(labels(t.root, 'ct-chip')).toEqual(['We', 'Th', 'Fr', 'Sa', 'Su', 'Mo', 'Tu']);
  // Saturday holds the 01:00 map frame (a stub) and the afternoon tail; the next Wednesday 01:00 is dropped.
  expect(outlookChips(t.root).map(chip => chip.dataset.day)).toEqual(['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15']);
  expect(outlookChips(t.root).every(chip => chip.tag === 'button' && chip.type === 'button' && chip.getAttribute('aria-hidden') === null)).toBe(true);
  expect(chips(t.root).slice(0, 3).every(chip => chip.tag === 'div' && chip.getAttribute('aria-hidden') === 'true')).toBe(true);
  expect(byClass(t.root, 'ct-days').getAttribute('aria-hidden')).toBeNull();
  expect(outlookChips(t.root).map(chip => chip.tabIndex)).toEqual([0, -1, -1, -1]);
  // Each name starts with the chip's visible word, so voice control can say it.
  expect(outlookChips(t.root)[0]!.getAttribute('aria-label')).toBe('Sa, Saturday 12, outlook');
  const stars = new Map<string, number | 'hazard'>(t.tail.map(frame => [frame.id, 2.6]));
  stars.set(t.tail.find(frame => frame.validTime === '2026-12-13T12:00:00.000Z')!.id, 'hazard');
  t.timeline.setStars?.({ stars, palette: { colors: ['a', 'b', 'c', 'd', 'e'], hatch: 'h' }, state: 'ready' });
  expect(outlookChips(t.root).map(chip => chip.getAttribute('aria-label'))).toEqual(['Sa, Saturday 12, outlook, about 3 stars', 'Su, Sunday 13, outlook, hazard', 'Mo, Monday 14, outlook, about 3 stars', 'Tu, Tuesday 15, outlook, about 3 stars']);
  // The outlook lane paints the tail frames' stops faint, and the storm's hatch at full ink.
  expect(byClass(outlookChips(t.root)[1]!, 'ct-lane').style.background).toContain('color-mix(in srgb, c 60%, transparent)');
  expect(named(outlookChips(t.root)[1]!, 'ct-hazard')).toHaveLength(1);
  t.timeline.update(t.map, t.map[0]!.id, true, t.tail);
  expect(outlookChips(t.root).every(chip => chip.disabled)).toBe(true);
  t.timeline.destroy();
});

it('shows the date with a repeated weekday, or the date alone under 40 px', async () => {
  const wide = await outlookRail('00', 'America/Denver');
  expect(labels(wide.root, 'ct-chip')).toEqual(['Tu', 'We', 'Th', 'Fr', 'Sa', 'Su', 'Mo', 'Tu 15']);
  wide.timeline.destroy();
  const narrow = await outlookRail('00', 'America/Denver', 300);
  expect(labels(narrow.root, 'ct-chip').at(-1)).toBe('15');
  narrow.timeline.destroy();
  const desktop = await outlookRail('00', 'America/Denver', 1000);
  expect(labels(desktop.root, 'ct-chip')).toEqual(['Tue 8', 'Wed 9', 'Thu 10', 'Fri 11', 'Sat 12', 'Sun 13', 'Mon 14', 'Tue 15']);
  desktop.timeline.destroy();
});

/** A GFS run of `cycle` as the comparison reads it: frames with their intervals (1 h on the map to 72 h, 3 h past it). */
function gfsRun(cycle: string): PinnedBuild {
  const start = Date.parse(cycle), at = (hour: number) => new Date(start + hour * 3_600_000).toISOString();
  const frames = GFS_HOURS.map(hour => ({ id: `f${String(hour).padStart(3, '0')}`, validTime: at(hour), intervalStart: at(hour - (hour <= 72 ? 1 : 3)), intervalEnd: at(hour) }));
  return { manifest: { cycle, frames, mapFrameCount: GFS_HOURS.filter(hour => hour <= 72).length, method: { id: 'm', hash: 'a' },
    descriptors: { layers: { 'star-rating': { methodId: 'v6' } }, methods: { v6: {} } }, surfaces: [{ kind: 'native', layers: ['star-rating'], coverage: { hash: 'c' } }] } } as unknown as PinnedBuild;
}

it('marks an outlook day whose stars changed since the previous run, in its corner, name and title only', async () => {
  const t = await outlookRail('00', 'Europe/Zurich');
  const now = gfsRun('2026-12-09T00:00:00Z'), was = gfsRun('2026-12-08T18:00:00Z');
  const stars = new Map<string, number | 'hazard'>([...t.map, ...t.tail].map(frame => [frame.id, 2.6]));
  // The 18Z run had Monday 14 at ½★ (3 → 1 whole stars after rounding the best hour), every other hour as now.
  const prior = new Map(was.manifest.frames.map(frame => [frame.id, frame.validTime.startsWith('2026-12-14') ? 0.5 : 2.6] as const));
  const palette = { colors: ['a', 'b', 'c', 'd', 'e'], hatch: 'h' };
  t.timeline.setStars?.({ stars, palette, state: 'loading', previous: { now, build: was, stars: prior, kit: outlookShiftKit } });
  expect(chips(t.root).filter(chip => chip.dataset.shift !== undefined)).toHaveLength(0);
  t.timeline.setStars?.({ stars, palette, state: 'ready', previous: { now, build: was, stars: prior, kit: outlookShiftKit } });
  const marked = chips(t.root).filter(chip => chip.dataset.shift !== undefined);
  // The 18Z run is the day before 00Z's: its weekday says so. The description is the plain title, the change read once.
  expect(marked.map(chip => [chip.dataset.day, chip.dataset.shift, chip.getAttribute('aria-label'), (chip as unknown as HTMLElement).title, chip.getAttribute('aria-description')])).toEqual([
    ['2026-12-14', '↑', 'Mo, Monday 14, outlook, about 3 stars, was 1 star at Tue 18Z', 'Outlook: less certain · 1★ → 3★ since Tue 18Z', 'Outlook: less certain']
  ]);
  // A tap says it is marked, so the Windgram opens where the rail read the change; an unmarked chip's does not.
  on(t.root, marked[0]!, 'click');
  on(t.root, outlookChips(t.root).find(chip => chip.dataset.shift === undefined)!, 'click');
  expect(t.onOutlookDay.mock.calls.map(call => call[1])).toEqual([true, false]);
  expect(outlookChips(t.root).filter(chip => chip.dataset.shift === undefined).every(chip => (chip as unknown as HTMLElement).title === 'Outlook: less certain')).toBe(true);
  // A later paint without the previous run drops the mark.
  t.timeline.setStars?.({ stars, palette, state: 'ready' });
  expect(chips(t.root).some(chip => chip.dataset.shift !== undefined)).toBe(false);
  t.timeline.destroy();
});

it('opens an outlook day on a tap, never selecting a frame or peeking', async () => {
  vi.useFakeTimers();
  const t = await outlookRail('06', 'America/Denver', 400, { preview: { draw: () => 'ready', key: () => 'k', prefer: () => {} } }, { matchMedia: () => ({ matches: false }) });
  const sunday = outlookChips(t.root)[1]!;
  on(t.days, sunday, 'pointerdown', 260, 'touch');
  vi.advanceTimersByTime(1000);
  expect(hidden(byClass(t.root, 'ct-day-loupe'))).toBe('');
  on(t.days, sunday, 'pointerup', 260, 'touch');
  on(t.root, sunday, 'click', 260);
  expect(t.onOutlookDay.mock.calls).toEqual([['2026-12-13', false]]);
  expect(t.onSelect).not.toHaveBeenCalled();
  t.timeline.destroy();
});

it('clamps a day drag to the last chip holding map frames', async () => {
  // Denver 00Z: four map chips (Tu We Th Fr) and four outlook chips, 50 px each.
  const t = await outlookRail('00', 'America/Denver', 400);
  expect(chips(t.root)).toHaveLength(8);
  play(t, 'down 10; move 175', t.days);
  const friday = t.onSelect.mock.calls.at(-1)![0];
  expect(chips(t.root)[3]!.dataset.selected).toBe('');
  play(t, 'move 390; up 390', t.days);
  expect(t.onSelect.mock.calls.at(-1)![0]).toBe(friday);
  expect(chips(t.root)[3]!.dataset.selected).toBe('');
  t.timeline.destroy();
  // Zurich 00Z: the Saturday stub holds the last map frame, so a drag ends there.
  const z = await outlookRail('00', 'Europe/Zurich', 350);
  play(z, 'down 10; move 349; up 349', z.days);
  expect(z.onSelect.mock.calls.at(-1)![0]).toBe(z.map.length - 1);
  expect(chips(z.root)[3]!.dataset.selected).toBe('');
  expect(chips(z.root)[3]!.dataset.outlook).toBe('');
  z.timeline.destroy();
});

it('moves one tab stop between outlook chips with the arrow keys, Home and End, and keeps focus across repaints', async () => {
  const t = await outlookRail('00', 'Europe/Zurich');
  const [first, second] = outlookChips(t.root);
  first!.focus();
  expect(on(t.days, first!, 'keydown').defaultPrevented).toBe(false);
  const press = (target: Element, value: string) => {
    const event = new Event('keydown', { cancelable: true });
    Object.defineProperties(event, { key: { value }, target: { value: target } });
    t.days.dispatchEvent(event);
    return event;
  };
  expect(press(first!, 'ArrowRight').defaultPrevented).toBe(true);
  expect(doc.activeElement).toBe(second);
  expect(outlookChips(t.root).map(chip => chip.tabIndex)).toEqual([-1, 0, -1, -1]);
  // Stars arrive: the chips repaint, and focus and the tab stop stay on Sunday.
  t.timeline.setStars?.({ stars: new Map(), palette: { colors: ['a'], hatch: null }, state: 'ready' });
  expect(doc.activeElement).toBe(outlookChips(t.root)[1]);
  expect(outlookChips(t.root).map(chip => chip.tabIndex)).toEqual([-1, 0, -1, -1]);
  press(outlookChips(t.root)[1]!, 'End');
  expect(doc.activeElement).toBe(outlookChips(t.root)[3]);
  press(outlookChips(t.root)[3]!, 'Home');
  expect(doc.activeElement).toBe(outlookChips(t.root)[0]);
  // At the ends, and on ↑/↓, the key stays on the chip: it never steps the map's hour (the page's shortcuts skip a handled key).
  for (const value of ['ArrowLeft', 'ArrowUp', 'ArrowDown']) expect(press(outlookChips(t.root)[0]!, value).defaultPrevented).toBe(true);
  expect(doc.activeElement).toBe(outlookChips(t.root)[0]);
  press(outlookChips(t.root)[0]!, 'End');
  expect(press(outlookChips(t.root)[3]!, 'ArrowRight').defaultPrevented).toBe(true);
  expect(doc.activeElement).toBe(outlookChips(t.root)[3]);
  expect(t.onSelect).not.toHaveBeenCalled();
  t.timeline.destroy();
});

it('links the afternoon past the map on the day the map ends, and on no other', async () => {
  const link = (root: Element) => byClass(root, 'ct-more');
  // Zurich 00Z: stepping onto the Saturday 01:00 stub.
  const stub = await outlookRail('00', 'Europe/Zurich');
  stub.timeline.update(stub.map, stub.map.at(-1)!.id, false, stub.tail);
  expect([hidden(link(stub.root)), link(stub.root).dataset.day, link(stub.root).textContent]).toEqual([null, '2026-12-12', 'Afternoon: outlook']);
  expect([link(stub.root).getAttribute('aria-label'), (link(stub.root) as unknown as HTMLElement).title]).toEqual(['Afternoon: outlook, Saturday 12', 'Outlook: less certain']);
  // Sized to its label: it starts after the map's hour and may reach the track's end, never past it. The map's last day
  // holds no evening frames, so no night cap follows the link.
  const stubLeft = parseFloat(link(stub.root).style.left!), stubMax = parseFloat(link(stub.root).style.maxWidth!);
  expect(named(stub.root, 'ct-cap').filter(node => parseFloat(node.style.left!) >= stubLeft)).toEqual([]);
  expect(stubLeft).toBeGreaterThan(0);
  expect(stubLeft + stubMax).toBeCloseTo(100, 1);
  on(stub.root, link(stub.root), 'click');
  expect(stub.onOutlookDay.mock.calls).toEqual([['2026-12-12', false]]);
  expect(stub.onSelect).not.toHaveBeenCalled();
  stub.timeline.update(stub.map, stub.map[0]!.id, false, stub.tail);
  expect(hidden(link(stub.root))).toBe('');
  stub.timeline.destroy();
  // Zurich 12Z: Saturday's map ends at 13:00; the link sits after it.
  const part = await outlookRail('12', 'Europe/Zurich');
  part.timeline.update(part.map, part.map.at(-1)!.id, false, part.tail);
  expect([hidden(link(part.root)), link(part.root).dataset.day]).toEqual([null, '2026-12-12']);
  expect(parseFloat(link(part.root).style.left!)).toBeGreaterThan(50);
  expect(parseFloat(link(part.root).style.left!) + parseFloat(link(part.root).style.maxWidth!)).toBeCloseTo(100, 1);
  part.timeline.destroy();
  // Denver 00Z: Friday's map holds its afternoon; only night frames follow it, so no link.
  const night = await outlookRail('00', 'America/Denver', 400);
  night.timeline.update(night.map, night.map.at(-1)!.id, false, night.tail);
  expect(hidden(link(night.root))).toBe('');
  night.timeline.destroy();
});

it('shows two-letter weekdays on a narrow rail with no tail', () => {
  // Five days of hours on a 240 px rail: 48 px a chip.
  const t = mount({ timeZone: 'UTC' });
  byClass(t.root, 'ct-days').offsetWidth = 240;
  t.track.offsetWidth = 240;
  t.frames = Array.from({ length: 100 }, (_, hour) => ({ id: `h${hour}`, validTime: new Date(Date.parse('2026-12-09T01:00:00Z') + hour * 3_600_000).toISOString() }));
  t.timeline.update(t.frames, t.frames[0]!.id, false);
  expect(labels(t.root, 'ct-chip')).toEqual(['We', 'Th', 'Fr', 'Sa', 'Su']);
  expect(hidden(byClass(t.root, 'ct-more'))).toBe('');
  t.timeline.destroy();
});

it('draws the same rail with no tail as before', async () => {
  const t = await outlookRail('00', 'Europe/Zurich');
  t.timeline.update(t.map, t.map[0]!.id, false, []);
  expect(outlookChips(t.root)).toEqual([]);
  expect(labels(t.root, 'ct-chip')).toEqual(['Wed 9', 'Thu 10', 'Fri 11', 'Sat 12']);
  expect(chips(t.root).every(chip => chip.tag === 'div' && chip.getAttribute('aria-hidden') === 'true')).toBe(true);
  t.timeline.destroy();
});

/** An ICON-EU rail in Zurich (Wed 9 Dec, `cycle`Z), with the link to GFS's outlook asked for. */
async function linkRail(cycle: string, width = 340, link = true) {
  const start = Date.parse(`2026-12-09T${cycle}:00:00Z`), onLinkDay = vi.fn();
  const map = getProduct('icon-eu')!.frameHours.map(hour => ({ id: `f${String(hour).padStart(3, '0')}`, validTime: new Date(start + hour * 3_600_000).toISOString() }));
  const t = mount({ timeZone: 'Europe/Zurich', onOutlookDay: vi.fn(), onLinkDay });
  const days = byClass(t.root, 'ct-days');
  days.offsetWidth = width;
  t.track.offsetWidth = width;
  t.frames = map;
  t.timeline.update(map, map[0]!.id, false, [], link);
  await vi.dynamicImportSettled();
  return { ...t, days, map, onLinkDay };
}

it('ends a regional rail in one link chip, after a Saturday the map leaves at 13:00', async () => {
  // ICON-EU Wed 12Z on a 260 px rail: Saturday's map ends at 13:00, so Saturday keeps its chip and the link follows it.
  // The link says where its days come from, never a second `Sa`, and its name starts with that label.
  const t = await linkRail('12', 260);
  expect(labels(t.root, 'ct-chip')).toEqual(['Wed 9', 'Thu 10', 'Fri 11', 'Sat 12', 'GFS']);
  const link = chips(t.root).at(-1)!;
  expect([link.tag, link.type, link.dataset.day, link.dataset.link, link.dataset.outlook, link.tabIndex]).toEqual(['button', 'button', '2026-12-12', '', '', 0]);
  const name = 'GFS: more days from Saturday 12, switches the map to GFS';
  expect([link.getAttribute('aria-label'), (link as unknown as HTMLElement).title]).toEqual([name, name]);
  // The day chips share the row left of the link: a press at 40 px of 122 px over four days is Thursday (of 260 px over
  // five chips it would be Wednesday).
  link.offsetLeft = 122;
  play(t, 'down 40; up 40', t.days);
  expect(t.map[t.onSelect.mock.calls.at(-1)![0] as number]!.validTime.slice(0, 10)).toBe('2026-12-10');
  t.onSelect.mockClear();
  expect(named(link, 'ct-lane')).toEqual([]);
  expect(chips(t.root).slice(0, -1).every(chip => chip.tag === 'div')).toBe(true);
  on(t.root, link, 'click');
  expect(t.onLinkDay.mock.calls).toEqual([['2026-12-12']]);
  expect(t.onSelect).not.toHaveBeenCalled();
  // Off, the link is disabled and a click does nothing.
  t.timeline.update(t.map, t.map[0]!.id, true, [], true);
  expect(chips(t.root).at(-1)!.disabled).toBe(true);
  on(t.root, chips(t.root).at(-1)!, 'click');
  expect(t.onLinkDay).toHaveBeenCalledOnce();
  // Without the link (GFS shown, out of GFS's band, offline, or no outlook yet) the rail is the map's alone.
  t.timeline.update(t.map, t.map[0]!.id, false, [], false);
  expect(labels(t.root, 'ct-chip')).toEqual(['Wed 9', 'Thu 10', 'Fri 11', 'Sat 12']);
  t.timeline.destroy();
  const desktop = await linkRail('18', 1000);
  expect(labels(desktop.root, 'ct-chip')).toEqual(['Wed 9', 'Thu 10', 'Fri 11', 'Sat 12', 'GFS']);
  expect(chips(desktop.root).at(-1)!.getAttribute('aria-label')).toBe('GFS: more days from Sunday 13, switches the map to GFS');
  desktop.timeline.destroy();
});

it('shortens the UTC cue only where the long form wraps out of sight, measuring again once the note hides', () => {
  const t = mount();
  const time = byClass(t.root, 'ct-time'), utc = byClass(t.root, 'ct-time-utc');
  let wraps = true, hidden = false;
  Object.assign(time, { getBoundingClientRect: () => ({ top: 0, bottom: 22, right: 140 }) });
  Object.assign(utc, {
    getClientRects: vi.fn(() => hidden ? [] : [{}]),
    getBoundingClientRect: () => wraps ? { top: 22, right: 80 } : { top: 6, right: 130 }
  });
  t.timeline.update(hours, 'h0');
  expect(time.hasAttribute('data-utc-short')).toBe(true);
  // The note covers the cue while the next day loads; the fit waits for it to hide.
  hidden = true; wraps = false;
  t.timeline.setShowing?.('Showing 06:00');
  const reads = (utc as unknown as { getClientRects: Mock }).getClientRects;
  reads.mockClear();
  t.timeline.update(hourFrames([0, 6], '2026-11-15'), 'h0');
  t.timeline.update(hourFrames([0, 6], '2026-11-15'), 'h6');
  // No layout read while the note is up.
  expect(reads).not.toHaveBeenCalled();
  expect(time.hasAttribute('data-utc-short')).toBe(true);
  hidden = false;
  t.timeline.setShowing?.('');
  expect(time.hasAttribute('data-utc-short')).toBe(false);
  // The fit is kept for the cue on screen: the next paint of the same day reads no layout.
  reads.mockClear();
  t.timeline.update(hourFrames([0, 6], '2026-11-15'), 'h6');
  expect(reads).not.toHaveBeenCalled();
  // A model switch paints no frame meanwhile: a fit of the empty cue must not stand for the real one.
  wraps = true;
  t.timeline.update(hours, 'h0');
  expect(time.hasAttribute('data-utc-short')).toBe(true);
  t.timeline.setShowing?.('Showing 06:00');
  t.timeline.update([], 'h0');
  wraps = false;
  t.timeline.setShowing?.('');
  wraps = true;
  t.timeline.update(hours, 'h0');
  expect(time.hasAttribute('data-utc-short')).toBe(true);
  t.timeline.destroy();
});
