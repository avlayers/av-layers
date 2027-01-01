import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { SiteSearch } from '../features/sites/site-search-box';
import { createDismissStack } from '../app/dismiss-stack';
import { installShortcuts } from '../app/shortcuts';
import type { PreviewStore } from '../stores/app-store';
import type { PreviewCommands } from '../app/preview-commands';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { sunriseSunsetInRange } from '@av/solar';
import { createClock } from './clock';
import type { TimelineLink } from '../features/timeline/timeline-types';

const HOUR = 3_600_000, DAY0 = Date.UTC(2026, 5, 1), PX_PER_HOUR = 18, CENTRE = 195;
/** A week chip's press point: chips sit 50 px apart from 16 px in. */
const chipX = (index: number) => 16 + index * 50 + 20;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(DAY0 + 10.5 * HOUR); });
afterEach(() => { vi.useRealTimers(); });

const GFS: TimelineLink = { name: 'GFS', outlook: true };
/**
 * The Clock on five days of hourly frames, with frames and timers stepped by hand. `onSelect` answers as the app does:
 * it takes the hour and echoes it through `update`.
 */
function world(options: { link?: TimelineLink; hours?: number; tail?: number; hourly?: number; lane?: number; needle?: number; selected?: number; centre?: [number, number]; zone?: string; start?: number } = {}) {
  const window = new Window({ url: 'http://localhost/' }), doc = window.document as unknown as Document;
  let clock = 1000, ids = 0, selected = options.selected ?? 30, link = options.link ?? null, refuse = false;
  const frames = new Map<number, (time: number) => void>(), timers = new Map<number, { at: number; run(): void }>();
  Object.assign(window, {
    requestAnimationFrame: (run: (time: number) => void) => { frames.set(++ids, run); return ids; },
    cancelAnimationFrame: (id: number) => { frames.delete(id); },
    setTimeout: (run: () => void, ms = 0) => { timers.set(++ids, { at: clock + ms, run }); return ids; },
    clearTimeout: (id: number) => { timers.delete(id); },
    ResizeObserver: class { observe() {} disconnect() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  });
  Object.defineProperty(window, 'performance', { value: { now: () => clock }, configurable: true });
  const element = window.HTMLElement.prototype as unknown as HTMLElement;
  Object.defineProperties(element, {
    clientWidth: { configurable: true, get(this: HTMLElement) { return this.classList.contains('ck-tape') ? 390 : this.closest('[data-link]') ? 0 : options.lane ?? 40; } },
    offsetWidth: { configurable: true, get: () => 46 },
    offsetLeft: { configurable: true, get(this: HTMLElement) { return this.classList.contains('ck-chip') ? 16 + [...this.parentElement!.querySelectorAll('.ck-chip')].indexOf(this) * 50 : this.classList.contains('ck-needle') ? (options.needle ?? CENTRE) - 1 : 0; } }
  });
  element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 50 }) as DOMRect;
  element.setPointerCapture = () => { if (refuse) { refuse = false; throw new Error('NotFoundError'); } };
  const host = doc.createElement('div');
  doc.body.append(host);
  const list = Array.from({ length: options.hours ?? 120 }, (_, index) => ({ id: `f${index}`, validTime: new Date((options.start ?? DAY0) + index * HOUR).toISOString() }));
  const calls: string[] = [], warmed: number[][] = [], opened: string[] = [], outlooked: string[] = [];
  /** The outlook's hours past the map's last, as the app passes them once a place is open. */
  const tail = Array.from({ length: options.tail ?? 0 }, (_, index) => ({ id: `t${index}`, validTime: new Date(DAY0 + (list.length + index) * HOUR).toISOString() }));
  let shown: readonly { id: string; validTime: string }[] = list;
  const show = (index: number, disabled = false) => { selected = index; timeline.update(shown, shown[index]!.id, disabled, tail, link, options.hourly); };
  const timeline = createClock(host, {
    timeZone: options.zone ?? 'UTC',
    ...options.centre && { latitude: options.centre[0], longitude: options.centre[1] },
    onSelect(index, history) { calls.push(`${index}:${history}`); show(index); },
    onLinkDay(day, chip) { opened.push(chip.outlook ? day : `${chip.name} ${day}`); },
    onOutlookDay(day) { outlooked.push(day); },
    preview: { prefer: (indices: readonly number[]) => { warmed.push([...indices]); } }
  });
  show(selected);
  const tape = host.querySelector<HTMLElement>('.ck-tape')!, week = host.querySelector<HTMLElement>('.ck-week')!, track = host.querySelector<HTMLElement>('.ck-track')!;
  const tick = (ms = 16) => {
    clock += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= clock) { timers.delete(id); timer.run(); }
    const due = [...frames.values()];
    frames.clear();
    for (const run of due) run(clock);
  };
  const run = (ms: number) => { for (let time = 0; time < ms; time += 16) tick(); };
  const pointer = (target: HTMLElement, type: string, x: number, id = 1) => {
    const event = new window.PointerEvent(type, { pointerId: id, clientX: x, button: 0, bubbles: true });
    Object.defineProperty(event, 'timeStamp', { value: clock });
    target.dispatchEvent(event as unknown as Event);
  };
  /** A drag along the tape (or `on` the week bar); `hold` rests before the release, so it settles and does not coast. */
  const drag = (from: number, to: number, steps = 12, hold = 120, on = tape) => {
    pointer(on, 'pointerdown', from);
    for (let step = 1; step <= steps; step++) { tick(); pointer(on, 'pointermove', from + (to - from) * step / steps); }
    run(hold);
    pointer(on, 'pointerup', to);
  };
  run(400);
  calls.length = 0;
  return {
    host,
    doc, window, timeline, track, calls, warmed, opened, outlooked, tape, week, tick, run, pointer, drag, show,
    /** The app redraws the hour it holds with the Clock's link changed, as it does when the device goes offline. */
    redraw: () => { link = link ? null : GFS; show(selected); },
    /** The app disables the Clock on the hour it holds, as when the forecast expires. */
    disable: () => show(selected, true),
    /** Another run's frames arrive: the same ids a day later. */
    nextRun: () => { shown = list.map(frame => ({ id: frame.id, validTime: new Date(Date.parse(frame.validTime) + 24 * HOUR).toISOString() })); show(selected); },
    /** The browser refuses the next pointer capture. */
    refuseCapture: () => { refuse = true; },
    key: (name: string) => tape.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }) as unknown as Event),
    wheel: (deltaY: number, on = tape) => on.dispatchEvent(Object.assign(new window.Event('wheel', { bubbles: true, cancelable: true }), { deltaX: 0, deltaY }) as unknown as Event),
    /** Hours from the first frame to the needle. */
    needle: () => -Number(/translate3d\((-?[\d.]+)px/.exec(track.style.transform)![1]) / PX_PER_HOUR,
    read: () => host.querySelector('.ck-time')!.textContent,
    now: host.querySelector<HTMLButtonElement>('.ck-now')!,
    chips: () => [...host.querySelectorAll<HTMLElement>('.ck-chip')],
    gliding: () => frames.size,
    selected: () => selected
  };
}

it('uses the first day tap to dismiss launch search and the next to choose the day', async () => {
  const { doc, window, timeline, week, chips, calls, pointer } = world();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', window);
  const rail = doc.createElement('div'), controller = new AbortController();
  doc.body.appendChild(rail);
  const popovers = createDismissStack(doc, controller.signal);
  installShortcuts({
    root: doc.body, signal: controller.signal, store: { view: {} } as PreviewStore, commands: {} as PreviewCommands, popovers,
    point: { isOpen: () => false, back() {} }, stepFrame: () => false
  });
  try {
    await act(() => render(h(SiteSearch, {
      units: 'metric', disabled: false, onPrepare: async () => true, onFind: () => [], onMarks: () => null, onLocate() {}, onOpen() {}
    }), rail));
    await act(() => rail.querySelector<HTMLButtonElement>('#site-search-open')!.click());
    expect(popovers.depth).toBe(1);
    const tap = async () => {
      await act(() => pointer(chips()[3]!, 'pointerdown', chipX(3)));
      pointer(week, 'pointerup', chipX(3));
      return week.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }) as unknown as Event);
    };
    expect(await tap()).toBe(false);
    expect(popovers.depth).toBe(0);
    expect(calls).toEqual([]);
    expect(await tap()).toBe(true);
    expect(calls).toEqual(['78:push']);
  } finally {
    controller.abort();
    render(null, rail);
    timeline.destroy();
    vi.unstubAllGlobals();
    window.close();
  }
});

it('shows scrubbed hours uncommitted and commits the release once', () => {
  const clock = world();
  clock.drag(CENTRE, CENTRE - 10 * PX_PER_HOUR);
  clock.run(1200);
  expect(clock.calls.slice(0, -1).every(call => call.endsWith(':none'))).toBe(true);
  expect(clock.calls.at(-1)).toBe('40:push');
  expect(clock.calls.filter(call => !call.endsWith(':none'))).toHaveLength(1);
  expect([clock.selected(), clock.read(), clock.needle()]).toEqual([40, '16:00', 40]);
});

it('scrubs from the week bar as from the tape: a right-to-left drag goes later, at the same scale', () => {
  const tape = world(), week = world();
  tape.drag(CENTRE, CENTRE - 10 * PX_PER_HOUR);
  week.drag(CENTRE, CENTRE - 10 * PX_PER_HOUR, 12, 120, week.week);
  tape.run(1200);
  week.run(1200);
  expect([week.selected(), week.read(), week.needle(), week.calls.at(-1)]).toEqual([tape.selected(), tape.read(), tape.needle(), tape.calls.at(-1)]);
  expect(week.selected()).toBe(40);
});

it('moves the week bar no further on its first move past slop than the finger went', () => {
  const clock = world();
  clock.pointer(clock.week, 'pointerdown', CENTRE);
  clock.tick();
  clock.pointer(clock.week, 'pointermove', CENTRE - 11);
  expect(clock.needle()).toBeCloseTo(30 + 11 / PX_PER_HOUR, 5);
  expect(clock.selected()).toBe(30);
});

it('coasts after a flick on the week bar, and commits a week drag that comes back as a replace', () => {
  const flick = world();
  flick.drag(CENTRE, CENTRE - 60, 6, 0, flick.week);
  flick.run(3000);
  expect(flick.selected()).toBeGreaterThan(30 + Math.round(60 / PX_PER_HOUR) + 1);
  const back = world();
  back.pointer(back.week, 'pointerdown', CENTRE);
  for (const x of [150, 100, 150, CENTRE]) { back.tick(); back.pointer(back.week, 'pointermove', x); }
  back.run(150);
  back.pointer(back.week, 'pointerup', CENTRE);
  back.run(800);
  expect(back.calls.at(-1)).toBe('30:replace');
});

it('takes the day a sloppy week tap pressed, not the one it lifted over', () => {
  const clock = world();
  // 8 px, under the 10 px slop: pressed on day 2's chip near its right edge, lifted over day 3's.
  clock.pointer(clock.week, 'pointerdown', 160);
  clock.tick();
  clock.pointer(clock.week, 'pointermove', 168);
  clock.pointer(clock.week, 'pointerup', 168);
  expect(clock.calls).toEqual(['54:push']);
});

it('scrubs a week drag that ends over the link chip, and opens no GFS outlook', async () => {
  const clock = world({ link: GFS });
  await vi.dynamicImportSettled();
  const link = clock.chips().findIndex(chip => 'link' in chip.dataset);
  clock.drag(chipX(link) - 40, chipX(link), 8, 120, clock.week);
  clock.run(1200);
  expect(clock.opened).toEqual([]);
  expect(clock.selected()).toBeLessThan(30);
});

it('scrubs from a wheel over the week bar as over the tape', () => {
  const tape = world(), week = world();
  tape.wheel(100);
  week.wheel(100, week.week);
  tape.run(400);
  week.run(400);
  expect(week.selected()).toBe(tape.selected());
  expect(week.selected()).toBeGreaterThan(30);
});

it('commits a scrub that returns to its hour as a replace, and a still tap as nothing', () => {
  const clock = world();
  clock.pointer(clock.tape, 'pointerdown', CENTRE);
  for (const x of [150, 100, 150, CENTRE]) { clock.tick(); clock.pointer(clock.tape, 'pointermove', x); }
  clock.run(150);
  clock.pointer(clock.tape, 'pointerup', CENTRE);
  clock.run(800);
  expect(clock.calls.at(-1)).toBe('30:replace');
  clock.calls.length = 0;
  clock.pointer(clock.tape, 'pointerdown', CENTRE);
  clock.pointer(clock.tape, 'pointerup', CENTRE);
  clock.run(400);
  expect(clock.calls).toEqual([]);
});

it('commits a tapped day at the same clock time and glides there once, and a press stops the glide', () => {
  const clock = world();
  clock.pointer(clock.week, 'pointerdown', chipX(3));
  clock.pointer(clock.week, 'pointerup', chipX(3));
  expect(clock.calls).toEqual(['78:push']);
  expect(clock.gliding()).toBe(1);
  clock.run(64);
  clock.pointer(clock.tape, 'pointerdown', CENTRE);
  const held = clock.needle();
  clock.run(160);
  expect(clock.needle()).toBe(held);
  clock.pointer(clock.tape, 'pointerup', CENTRE);
  clock.run(1500);
  // The tape rests on the hour it was caught at, and the map follows it there.
  expect(clock.selected()).toBe(Math.round(held));
  expect(clock.needle()).toBe(clock.selected());
});

it('commits a scrub back to the hour a link chip was pressed at, and each key press', async () => {
  const clock = world({ link: GFS });
  // The outlook chips load with their own code.
  await vi.dynamicImportSettled();
  const link = clock.chips().findIndex(chip => 'link' in chip.dataset);
  expect(link).toBeGreaterThan(0);
  clock.pointer(clock.week, 'pointerdown', chipX(link));
  clock.pointer(clock.week, 'pointerup', chipX(link));
  expect(clock.opened).toHaveLength(1);
  // Another control moves the hour on, then the pilot scrubs back.
  clock.show(33);
  clock.run(700);
  clock.drag(CENTRE, CENTRE + 3 * PX_PER_HOUR);
  clock.run(1200);
  expect(clock.calls.at(-1)).toBe('30:push');
  expect([clock.selected(), clock.read()]).toEqual([30, '06:00']);
  clock.calls.length = 0;
  for (const key of ['ArrowRight', 'ArrowUp', 'ArrowDown']) { clock.key(key); clock.run(700); }
  expect(clock.calls).toEqual(['31:replace', '32:replace', '31:replace']);
});

it('takes a wheel still coming to rest into the drag that follows', () => {
  const clock = world();
  clock.wheel(100);
  clock.tick();
  clock.tick();
  clock.pointer(clock.tape, 'pointerdown', CENTRE);
  for (let step = 1; step <= 20; step++) { clock.tick(); clock.pointer(clock.tape, 'pointermove', CENTRE - step * 8); }
  clock.run(200);
  expect(clock.calls.every(call => call.endsWith(':none'))).toBe(true);
  // The finger holds the tape against a wheel.
  const held = clock.needle();
  clock.wheel(500);
  clock.tick();
  expect(clock.needle()).toBe(held);
  clock.pointer(clock.tape, 'pointerup', CENTRE - 160);
  clock.run(1200);
  expect(clock.calls.filter(call => !call.endsWith(':none'))).toEqual([`${clock.selected()}:push`]);
  expect(clock.needle()).toBe(clock.selected());
});

it('gives way to another control: its hour ends a coast and nothing more is committed', () => {
  const clock = world();
  clock.drag(CENTRE, 120, 5, 0);
  clock.run(64);
  const coasting = clock.needle();
  clock.tick();
  expect(clock.needle()).toBeGreaterThan(coasting);
  clock.show(60);
  const mark = clock.calls.length;
  clock.run(1500);
  expect(clock.calls.slice(mark)).toEqual([]);
  expect([clock.needle(), clock.read()]).toEqual([60, '12:00']);
  // The next scrub starts from that hour.
  clock.drag(CENTRE, CENTRE + 2 * PX_PER_HOUR);
  clock.run(1200);
  expect(clock.calls.at(-1)).toBe('58:push');
});

it('reports a coast as a gesture to cancel, and a finished one as none', () => {
  const clock = world();
  clock.drag(CENTRE, 120, 5, 0);
  clock.run(64);
  expect(clock.timeline.cancelGesture()).toEqual({ changed: true });
  const mark = clock.calls.length;
  clock.run(1500);
  expect(clock.calls.slice(mark)).toEqual([]);
  expect(clock.needle()).toBe(clock.selected());
  expect(clock.timeline.cancelGesture()).toBeNull();
});

it('keeps a drag through a redraw of its own hour, and commits it', () => {
  const clock = world(), before = clock.chips()[0]!;
  clock.pointer(clock.tape, 'pointerdown', CENTRE);
  for (let step = 1; step <= 8; step++) {
    clock.tick();
    clock.pointer(clock.tape, 'pointermove', CENTRE - step * PX_PER_HOUR);
    if (step === 4) { clock.tick(); clock.redraw(); }
  }
  // The tape was drawn again under the finger.
  expect(before.isConnected).toBe(false);
  clock.run(120);
  clock.pointer(clock.tape, 'pointerup', CENTRE - 8 * PX_PER_HOUR);
  clock.run(1200);
  expect(clock.calls.filter(call => !call.endsWith(':none'))).toEqual(['38:push']);
  expect([clock.selected(), clock.needle()]).toEqual([38, 38]);
});

it('ends a held drag when another control takes the hour', () => {
  const clock = world();
  clock.pointer(clock.tape, 'pointerdown', CENTRE);
  for (let step = 1; step <= 4; step++) { clock.tick(); clock.pointer(clock.tape, 'pointermove', CENTRE - step * PX_PER_HOUR); }
  clock.tick();
  clock.show(60);
  const mark = clock.calls.length;
  clock.pointer(clock.tape, 'pointermove', 0);
  clock.run(700);
  clock.pointer(clock.tape, 'pointerup', 0);
  clock.run(700);
  expect(clock.calls.slice(mark)).toEqual([]);
  expect([clock.selected(), clock.needle()]).toEqual([60, 60]);
});

it.each(['disable', 'nextRun'] as const)('ends a held drag on %s, with nothing committed', change => {
  const clock = world();
  clock.pointer(clock.tape, 'pointerdown', CENTRE);
  for (let step = 1; step <= 4; step++) { clock.tick(); clock.pointer(clock.tape, 'pointermove', CENTRE - step * PX_PER_HOUR); }
  clock.tick();
  clock[change]();
  const mark = clock.calls.length;
  clock.pointer(clock.tape, 'pointermove', 0);
  clock.run(300);
  clock.pointer(clock.tape, 'pointerup', 0);
  clock.run(700);
  expect(clock.calls.slice(mark)).toEqual([]);
});

it('starts no drag on a press the browser will not capture', () => {
  const clock = world();
  clock.refuseCapture();
  clock.pointer(clock.tape, 'pointerdown', CENTRE);
  for (let step = 1; step <= 4; step++) { clock.tick(); clock.pointer(clock.tape, 'pointermove', CENTRE - step * PX_PER_HOUR); }
  clock.run(300);
  expect([clock.calls, clock.needle()]).toEqual([[], 30]);
  clock.drag(CENTRE, CENTRE - 2 * PX_PER_HOUR);
  clock.run(1200);
  expect(clock.calls.at(-1)).toBe('32:push');
});

it('holds its place when the app redraws the map\'s hour during a wheel', () => {
  const clock = world();
  clock.wheel(100);
  clock.tick();
  expect(clock.calls).toEqual(['32:none']);
  clock.wheel(100);
  const at = clock.needle();
  clock.show(32);
  clock.tick();
  expect(clock.needle()).toBe(at);
  clock.run(400);
  expect(clock.calls.at(-1)).toBe('33:push');
  expect(clock.needle()).toBe(33);
});

it('lets a key pressed after a wheel finish its own glide', () => {
  const clock = world();
  clock.wheel(100);
  clock.tick();
  clock.key('PageDown');
  clock.run(1500);
  expect(clock.calls.filter(call => !call.endsWith(':none'))).toEqual(['56:replace']);
  expect(clock.needle()).toBe(56);
});

it('keeps the map\'s clock time for a day pressed while the tape glides', () => {
  const clock = world();
  clock.key('PageDown');
  clock.run(64);
  clock.pointer(clock.week, 'pointerdown', chipX(3));
  clock.pointer(clock.week, 'pointerup', chipX(3));
  clock.run(1500);
  expect(clock.calls).toEqual(['54:replace', '78:push']);
  expect(clock.needle()).toBe(78);
});

it('keeps the keyboard on a focused day across a redraw', () => {
  const clock = world(), chip = clock.chips()[2]!;
  chip.focus();
  clock.redraw();
  expect(chip.isConnected).toBe(false);
  expect((clock.doc.activeElement as HTMLElement).dataset.day).toBe(chip.dataset.day);
});

it('warms each day at the selected clock time once the tape rests', () => {
  const clock = world();
  expect(clock.warmed.at(-1)).toEqual([6, 30, 54, 78, 102]);
  clock.drag(CENTRE, CENTRE - 2 * PX_PER_HOUR);
  const during = clock.warmed.length;
  clock.run(1200);
  expect(clock.warmed.length).toBeGreaterThan(during);
  expect(clock.warmed.at(-1)).toEqual([8, 32, 56, 80, 104]);
});

it('lets a restored Glide pin subscribe before the first forecast and across empty runs', () => {
  const host = new Window().document.createElement('div') as unknown as HTMLElement;
  const clock = createClock(host, { onSelect: vi.fn(), timeZone: 'UTC' });
  const row = host.querySelector('.ck-cells');
  expect(row).not.toBeNull();
  for (const id of ['a', 'b']) {
    clock.update([], null);
    expect(host.querySelector('.ck-cells')).toBe(row);
    expect(row!.childElementCount).toBe(0);
    clock.update([{ id, validTime: '2026-06-01T12:00:00Z' }], id);
    expect(host.querySelector('.ck-cells')).toBe(row);
    expect(row!.querySelector('.ck-cell[data-index="0"]')).not.toBeNull();
  }
  clock.destroy();
});

it('keeps the chosen day\'s hours as the cells glide marks, one row that outlives a redraw', () => {
  const clock = world();
  const row = clock.host.querySelector('.ck-cells')!, indices = () => [...row.querySelectorAll<HTMLElement>('.ck-cell[data-index]')].map(cell => Number(cell.dataset.index));
  expect(indices()).toEqual(Array.from({ length: 24 }, (_, hour) => 24 + hour));
  clock.show(6);
  clock.run(2000);
  expect(indices()).toEqual(Array.from({ length: 24 }, (_, hour) => hour));
  clock.redraw();
  expect(clock.host.querySelector('.ck-cells')).toBe(row);
  expect(indices()).toEqual(Array.from({ length: 24 }, (_, hour) => hour));
});

it('ends a drag whose release never arrived', () => {
  const clock = world();
  clock.pointer(clock.tape, 'pointerdown', CENTRE);
  for (let step = 1; step <= 4; step++) {
    clock.tick();
    clock.pointer(clock.tape, 'pointermove', CENTRE - step * PX_PER_HOUR);
    // Another finger's cancel is not this drag's.
    clock.pointer(clock.tape, 'pointercancel', 0, 2);
  }
  clock.run(100);
  clock.pointer(clock.tape, 'lostpointercapture', CENTRE - 4 * PX_PER_HOUR);
  clock.run(800);
  expect(clock.calls.at(-1)).toBe('34:replace');
  clock.pointer(clock.tape, 'pointermove', 0);
  clock.run(400);
  expect([clock.selected(), clock.needle()]).toEqual([34, 34]);
});

it('goes to the hour in progress and keeps focus when Now hides', () => {
  const clock = world();
  expect(clock.now.disabled).toBe(false);
  clock.now.focus();
  clock.now.click();
  clock.run(1500);
  expect(clock.calls).toEqual(['10:push']);
  expect(clock.now.disabled).toBe(true);
  expect(clock.doc.activeElement).toBe(clock.tape);
});

it('names the next model on Auto\'s link chip and opens its day', async () => {
  const clock = world({ link: { name: 'ICON-CH2', outlook: false } });
  await vi.dynamicImportSettled();
  const chip = clock.chips().find(item => 'link' in item.dataset)!;
  expect([chip.textContent, chip.title]).toEqual(['ICON-CH2 ›', 'Open this day in ICON-CH2']);
  expect(chip.getAttribute('aria-label')).toBe('ICON-CH2 from Sat');
  chip.dispatchEvent(new clock.window.MouseEvent('click', { bubbles: true, detail: 0 }) as unknown as Event);
  expect(clock.opened).toEqual([`ICON-CH2 ${chip.dataset.day}`]);
});

it('opens GFS from the link chip of a day the map only half covers, by pointer and by key', async () => {
  // The map ends at 13:00 on the fifth day: that day keeps its chip and the link chip names the same day.
  const clock = world({ link: GFS, hours: 110 });
  await vi.dynamicImportSettled();
  const chips = clock.chips(), link = chips.findIndex(chip => 'link' in chip.dataset);
  expect(chips[link]!.dataset.day).toBe(chips[link - 1]!.dataset.day);
  clock.pointer(clock.week, 'pointerdown', chipX(link));
  clock.pointer(clock.week, 'pointerup', chipX(link));
  expect(clock.opened).toEqual(['2026-06-05']);
  chips[link]!.dispatchEvent(new clock.window.MouseEvent('click', { bubbles: true, detail: 0 }) as unknown as Event);
  expect(clock.opened).toHaveLength(2);
  expect(clock.calls.filter(call => !call.endsWith(':none'))).toEqual([]);
  // On the day the link shares with its own chip: one tab stop, and the day's own chip is the current one.
  clock.show(100); clock.run(700);
  const shared = clock.chips();
  expect(shared[link - 1]!.getAttribute('aria-current')).toBe('date');
  expect(shared.filter(chip => chip.tabIndex === 0)).toHaveLength(1);
  expect(shared[link]!.hasAttribute('aria-current')).toBe(false);
});

it('steps a key pressed mid-glide from the hour already chosen', () => {
  const clock = world();
  clock.tape.focus();
  clock.key('PageDown');
  clock.run(150);
  clock.key('ArrowRight');
  clock.run(1200);
  expect(clock.calls).toEqual(['54:replace', '55:replace']);
  expect(clock.selected()).toBe(55);
  clock.calls.length = 0;
  clock.key('PageDown'); clock.run(120); clock.key('PageDown'); clock.run(1200);
  expect(clock.selected()).toBe(103);
});

it('takes no key, chip or focus while it is off, and says so', () => {
  const clock = world();
  clock.disable();
  expect([clock.tape.getAttribute('aria-disabled'), clock.tape.tabIndex]).toEqual(['true', -1]);
  expect(clock.chips().every(chip => (chip as HTMLButtonElement).disabled)).toBe(true);
  expect(clock.now.disabled).toBe(true);
  clock.chips()[3]!.dispatchEvent(new clock.window.MouseEvent('click', { bubbles: true, detail: 0 }) as unknown as Event);
  clock.key('ArrowRight');
  clock.run(700);
  expect(clock.calls).toEqual([]);
  clock.show(30);
  expect([clock.tape.getAttribute('aria-disabled'), clock.tape.tabIndex]).toEqual(['false', 0]);
});

it('paints new stars onto the tape as built: a pan changes them twice and rebuilds nothing', () => {
  const clock = world();
  const palette = { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null }, parts = () => [...clock.host.querySelectorAll<HTMLElement>('.ck-day, .ck-ribbon, .ck-chip, .ck-lane')];
  const built = parts(), lane = clock.host.querySelector<HTMLElement>('.ck-chip[data-day="2026-06-02"] .ck-lane')!, ribbon = clock.host.querySelector<HTMLElement>('.ck-ribbon')!;
  clock.timeline.setStars({ stars: new Map<string, number | 'hazard'>([['f30', 3.5], ['f31', 'hazard']]), palette, state: 'ready' });
  expect(parts().every((part, index) => part === built[index])).toBe(true);
  expect([lane.style.backgroundImage.includes('#444'), lane.querySelectorAll('.ck-hazard').length, ribbon.querySelectorAll('.ck-hazard').length, clock.host.dataset.stars]).toEqual([true, 1, 1, 'ready']);
  clock.timeline.setStars({ stars: new Map(), palette, state: 'loading' });
  expect(parts().every((part, index) => part === built[index])).toBe(true);
  expect([lane.style.backgroundImage, lane.childElementCount, ribbon.childElementCount, clock.tape.getAttribute('aria-busy'), clock.host.dataset.stars]).toEqual(['', 0, 0, 'true', 'loading']);
});

it('repaints beside the outlook link, whose hidden lane never has a width', () => {
  const clock = world({ link: GFS }), built = clock.chips();
  clock.timeline.setStars({ stars: new Map([['f30', 3.5]]), palette: { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null }, state: 'ready' });
  expect(clock.chips().every((chip, index) => chip === built[index])).toBe(true);
});

it('writes nothing when told what it already shows', async () => {
  const clock = world({ link: GFS });
  const paint = { stars: new Map<string, number | 'hazard'>([['f30', 3.5], ['f31', 'hazard']]), palette: { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null }, state: 'ready' as const };
  const tell = () => { clock.timeline.setStars(paint); clock.timeline.setShowing('Cloud 14:00'); clock.timeline.setReadiness(4, 10, true); clock.show(30); };
  tell(); clock.run(700);
  const records: MutationRecord[] = [], observer = new clock.window.MutationObserver(list => { records.push(...list as unknown as MutationRecord[]); });
  observer.observe(clock.host as never, { subtree: true, childList: true, attributes: true, characterData: true });
  expect(clock.host.querySelectorAll('.ck-hazard').length).toBeGreaterThan(1);
  tell();
  await Promise.resolve();
  observer.disconnect();
  expect(records.map(record => `${record.type} ${record.attributeName ?? ''} ${(record.target as Element).className ?? ''}`)).toEqual([]);
});

it('marks a storm-risk hour beside its stars in a kept slot, and a hazard hour by its hazard alone', () => {
  const clock = world();
  const palette = { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null };
  const stars = clock.host.querySelector('.ck-stars')!, glyph = stars.querySelector('.ck-storm')!;
  clock.timeline.setStars({
    stars: new Map<string, number | 'hazard'>([['f30', 0.5], ['f31', 'hazard']]),
    cautions: new Map([['f30', 'gusts']]),
    storms: new Set(['f30', 'f31']), palette, state: 'ready'
  });
  expect(stars.hasAttribute('data-storm')).toBe(true);
  expect(stars.hasAttribute('data-caution')).toBe(true);
  expect(stars.querySelector('.ck-storm')).toBe(glyph);
  expect(stars.textContent).toBe('½★');
  // The tape and the day's lane mark the rated storm hour over its colour (unhatched for caution); the hazard hour keeps its hatch alone.
  const ribbon = clock.host.querySelector('.ck-ribbon')!, lane = clock.host.querySelector('.ck-chip[data-day="2026-06-02"] .ck-lane')!;
  expect([ribbon, lane].map(el => [el.querySelectorAll('.ck-storm-hours').length, el.querySelectorAll('.ck-hazard').length])).toEqual([[1, 1], [1, 1]]);
  expect(clock.tape.getAttribute('aria-valuetext')).toBe('Tue 2, 06:00 UTC, ½ stars, gusts, storm risk');
  clock.key('ArrowRight'); clock.run(700);
  expect(stars.hasAttribute('data-storm')).toBe(false);
  expect(stars.hasAttribute('data-caution')).toBe(false);
  expect(stars.textContent).toBe('⚠');
  expect(stars.querySelector('.ck-storm')).toBe(glyph);
  clock.timeline.setStars({ stars: new Map<string, number | 'hazard'>([['f31', 2]]), palette, state: 'ready' });
  expect(stars.hasAttribute('data-storm')).toBe(false);
  expect(ribbon.querySelector('.ck-storm-hours')).toBeNull();
  expect(clock.tape.getAttribute('aria-valuetext')).toBe('Tue 2, 07:00 UTC, 2 stars');
});

it('speaks the hour with its stars or hazard, and an empty run as no time', () => {
  const clock = world();
  const palette = { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null };
  clock.timeline.setStars({ stars: new Map<string, number | 'hazard'>([['f30', 3.5], ['f31', 'hazard']]), palette, state: 'ready' });
  expect(clock.tape.getAttribute('aria-valuetext')).toBe('Tue 2, 06:00 UTC, 3½ stars');
  expect(clock.host.querySelector('.ck-stars')!.textContent).toBe('3½★');
  clock.key('ArrowRight'); clock.run(700);
  expect(clock.tape.getAttribute('aria-valuetext')).toBe('Tue 2, 07:00 UTC, hazard');
  expect(clock.host.querySelector('.ck-stars')!.textContent).toBe('⚠');
  clock.timeline.setStars({ stars: new Map<string, number | 'hazard'>([['f31', 1]]), palette, state: 'ready' });
  expect(clock.tape.getAttribute('aria-valuetext')).toBe('Tue 2, 07:00 UTC, 1 star');
  clock.timeline.setStars({ stars: new Map<string, number | 'hazard'>([['f30', 3.5], ['f31', 'hazard']]), palette, state: 'ready' });
  clock.key('ArrowRight'); clock.run(700);
  expect(clock.tape.getAttribute('aria-valuetext')).toBe('Tue 2, 08:00 UTC');
  clock.timeline.setStars({ stars: new Map(), palette, state: 'loading' });
  expect(clock.tape.getAttribute('aria-busy')).toBe('true');
  clock.timeline.update([], null);
  expect([clock.tape.getAttribute('aria-valuetext'), clock.tape.getAttribute('aria-valuenow'), clock.tape.getAttribute('aria-disabled')]).toEqual(['No forecast time', '0', 'true']);
});

it('names a weekday that comes round again by its date', () => {
  const clock = world({ hours: 9 * 24 });
  expect(clock.chips().map(chip => chip.querySelector('.ck-chip-name')!.textContent)).toEqual(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su', '8', '9']);
});

it('marks stars that could not be read, so a blank ribbon is not a poor day', () => {
  const clock = world();
  clock.timeline.setStars({ stars: new Map(), palette: { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null }, state: 'unavailable' });
  expect(clock.host.dataset.stars).toBe('unavailable');
  expect(clock.tape.getAttribute('aria-valuetext')).toBe('Tue 2, 06:00 UTC, stars unavailable');
});

it('keeps Now and the now mark current on a page left open', () => {
  const clock = world();
  clock.show(10); clock.run(700);
  const mark = clock.host.querySelector<HTMLElement>('.ck-nowmark')!, before = mark.style.left;
  expect(clock.now.disabled).toBe(true);
  vi.setSystemTime(DAY0 + 12.5 * HOUR);
  clock.tick(61_000);
  expect(clock.now.disabled).toBe(false);
  expect(mark.style.left).not.toBe(before);
  clock.now.click();
  clock.run(700);
  expect(clock.selected()).toBe(12);
});

it('leaves the now mark alone while the page is hidden, and catches up when it is seen', () => {
  const clock = world();
  clock.show(10); clock.run(700);
  const doc = clock.window.document as unknown as Document, mark = clock.host.querySelector<HTMLElement>('.ck-nowmark')!, before = mark.style.left;
  let hidden = true;
  Object.defineProperty(doc, 'hidden', { get: () => hidden, configurable: true });
  clock.tick(61_000);
  vi.setSystemTime(DAY0 + 12.5 * HOUR);
  clock.tick(10 * 61_000);
  expect(mark.style.left).toBe(before);
  hidden = false;
  doc.dispatchEvent(new clock.window.Event('visibilitychange') as unknown as Event);
  expect(mark.style.left).not.toBe(before);
  expect(clock.now.disabled).toBe(false);
});

it('paints the stars of a day over its lane on the week bar, and keeps the lane under them', () => {
  const clock = world();
  clock.timeline.setStars({ stars: new Map<string, number | 'hazard'>([['f30', 3.5]]), palette: { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null }, state: 'ready' });
  clock.run(50);
  const lanes = [...clock.host.querySelectorAll<HTMLElement>('.ck-lane')], painted = lanes.filter(lane => lane.style.backgroundImage);
  expect(painted.length).toBeGreaterThan(0);
  expect(lanes.every(lane => !lane.style.backgroundColor && !lane.style.background.includes('rgba(0, 0, 0, 0)'))).toBe(true);
});

it('shows the hairline while any hour is still on its way, and never empty', () => {
  const clock = world();
  clock.timeline.setReadiness(0, 10, false);
  expect([clock.host.hasAttribute('data-loading'), clock.host.querySelector<HTMLElement>('.ck-ready')!.style.transform]).toEqual([true, 'scaleX(0.06)']);
  clock.timeline.setReadiness(10, 10, true);
  expect([clock.host.hasAttribute('data-loading'), clock.host.querySelector<HTMLElement>('.ck-ready')!.style.transform]).toEqual([true, 'scaleX(1)']);
  clock.timeline.setReadiness(10, 10, false);
  expect(clock.host.hasAttribute('data-loading')).toBe(false);
});

it('takes back a touch press that slides up off the tape', () => {
  const clock = world();
  const touch = (type: string, x: number, y: number) => {
    const event = new clock.window.PointerEvent(type, { pointerId: 1, pointerType: 'touch', clientX: x, clientY: y, button: 0, bubbles: true });
    clock.tape.dispatchEvent(event as unknown as Event);
  };
  touch('pointerdown', CENTRE + 5 * PX_PER_HOUR, 40);
  touch('pointermove', CENTRE + 5 * PX_PER_HOUR + 2, 10);
  touch('pointerup', CENTRE + 5 * PX_PER_HOUR + 2, 10);
  clock.run(700);
  expect([clock.calls, clock.selected()]).toEqual([[], 30]);
});

it('reads stars that are not known as unavailable only once it has been told', () => {
  const clock = world();
  expect(clock.host.dataset.stars).toBe('loading');
  clock.timeline.setStars(null);
  expect(clock.host.dataset.stars).toBe('unavailable');
  expect(clock.tape.getAttribute('aria-valuetext')).toBe('Tue 2, 06:00 UTC, stars unavailable');
});

it('opens the day\u2019s Windgram from the outlook hours past the map\u2019s last, which the tape paints paler', async () => {
  // The map ends at 13:00 on the fifth day; the outlook has that afternoon.
  const clock = world({ hours: 110, tail: 6 });
  await vi.dynamicImportSettled();
  clock.show(109); clock.run(700);
  clock.calls.length = 0;
  const palette = { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null };
  clock.timeline.setStars({ stars: new Map<string, number | 'hazard'>([['f109', 3], ['t0', 3]]), palette, state: 'ready' });
  const ribbon = clock.host.querySelector<HTMLElement>('.ck-ribbon')!.style.background;
  expect(ribbon).toContain('#333 ');
  expect(ribbon).toContain('color-mix(in srgb, #333 60%, transparent)');
  clock.pointer(clock.tape, 'pointerdown', CENTRE + 4 * PX_PER_HOUR);
  clock.pointer(clock.tape, 'pointerup', CENTRE + 4 * PX_PER_HOUR);
  clock.run(700);
  expect([clock.outlooked, clock.calls, clock.selected()]).toEqual([['2026-06-05'], [], 109]);
  // Past the outlook's last hour a tap is the tape's own: it stays on the last hour.
  clock.pointer(clock.tape, 'pointerdown', CENTRE + 12 * PX_PER_HOUR);
  clock.pointer(clock.tape, 'pointerup', CENTRE + 12 * PX_PER_HOUR);
  clock.run(700);
  expect(clock.outlooked).toHaveLength(1);
});

it('marks the map\u2019s days past its hourly map as outlook, paints them paler, and moves the map from their chips (#1546)', async () => {
  const clock = world({ hours: 120, hourly: 72 });
  await vi.dynamicImportSettled();
  clock.show(30); clock.run(700);
  const chips = [...clock.week.querySelectorAll<HTMLElement>('.ck-chip')];
  expect(chips.map(chip => chip.hasAttribute('data-outlook'))).toEqual([false, false, false, true, true]);
  const palette = { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null };
  clock.timeline.setStars({ stars: new Map<string, number | 'hazard'>([['f30', 3], ['f100', 3]]), palette, state: 'ready' });
  const ribbon = clock.host.querySelector<HTMLElement>('.ck-ribbon')!.style.background;
  expect(ribbon).toContain('#333 ');
  expect(ribbon).toContain('color-mix(in srgb, #333 60%, transparent)');
  clock.calls.length = 0;
  clock.pointer(clock.week, 'pointerdown', chipX(4));
  clock.pointer(clock.week, 'pointerup', chipX(4));
  clock.run(700);
  expect(clock.outlooked).toEqual([]);
  expect(clock.selected()).toBeGreaterThanOrEqual(96);
});

it('names a wide day in full, and keeps the name across a redraw', () => {
  const clock = world({ lane: 150 });
  const names = () => clock.chips().map(chip => chip.querySelector('.ck-chip-name')!.textContent);
  expect(names()).toEqual(['Mon 1', 'Tue 2', 'Wed 3', 'Thu 4', 'Fri 5']);
  // The redraw names them at once, before its frame runs.
  clock.timeline.setStars(null);
  expect(names()).toEqual(['Mon 1', 'Tue 2', 'Wed 3', 'Thu 4', 'Fri 5']);
});

it('reads a tap from the needle where the stylesheet stands it', () => {
  // A wide screen's needle, a third along.
  const clock = world({ needle: 130 });
  clock.pointer(clock.tape, 'pointerdown', 130 + 4 * PX_PER_HOUR);
  clock.pointer(clock.tape, 'pointerup', 130 + 4 * PX_PER_HOUR);
  clock.run(1200);
  expect([clock.calls.at(-1), clock.selected()]).toEqual(['34:push', 34]);
});

describe('with the night folded (Alps, June)', () => {
  const NIGHT_PX = 6, ALPS: [number, number] = [46.5, 8];
  // Day 2's light span on whole hours (sunrise - 1 h to sunset + 1 h), in hours from the first frame.
  const sun = sunriseSunsetInRange(...ALPS, DAY0 + 24 * HOUR, DAY0 + 48 * HOUR)!;
  const light = [Math.floor((sun.sunrise - HOUR - DAY0) / HOUR), Math.ceil((sun.sunset + HOUR - DAY0) / HOUR)] as const;
  const dayPx = (24 - light[1] + light[0]) * NIGHT_PX + (light[1] - light[0]) * PX_PER_HOUR;

  it('drags a daylight hour per 18 px, and a night hour per 6', () => {
    const day = world({ centre: ALPS });
    day.drag(CENTRE, CENTRE - 5 * PX_PER_HOUR);
    day.run(1200);
    expect(day.selected()).toBe(35);
    // From the light span's last hour, one light hour then the whole night to the next light span.
    const night = world({ centre: ALPS, selected: light[1] - 1 });
    const fold = 24 + light[0] - light[1];
    night.drag(CENTRE, CENTRE - PX_PER_HOUR - fold * NIGHT_PX);
    night.run(1200);
    expect(night.selected()).toBe(24 + light[0]);
  });

  it('lands a tap on the folded night on the night hour under it', () => {
    const clock = world({ centre: ALPS, selected: light[1] - 1 });
    clock.pointer(clock.tape, 'pointerdown', CENTRE + PX_PER_HOUR + 2 * NIGHT_PX);
    clock.pointer(clock.tape, 'pointerup', CENTRE + PX_PER_HOUR + 2 * NIGHT_PX);
    clock.run(1200);
    expect(clock.selected()).toBe(light[1] + 2);
  });

  it('paints the tape\'s stars on the folded scale, and labels only the light hours', () => {
    const clock = world({ centre: ALPS });
    const first = light[0];
    clock.timeline.setStars({ stars: new Map<string, number | 'hazard'>([[`f${first}`, 3]]), palette: { colors: ['#111', '#222', '#333', '#444', '#555'], hatch: null }, state: 'ready' });
    // The first light hour's reach: its half before the span on the night's scale, its half after on the day's.
    const day2 = clock.host.querySelectorAll<HTMLElement>('.ck-day')[1]!, at = Number.parseFloat(day2.style.left) + (light[0] - 24) * NIGHT_PX;
    expect(clock.host.querySelector<HTMLElement>('.ck-ribbon')!.style.background).toContain(`#333 ${(at - NIGHT_PX / 2).toFixed(1)}px ${(at + PX_PER_HOUR / 2).toFixed(1)}px`);
    const hours = [...day2.querySelectorAll('.ck-hour')].map(label => Number(label.textContent));
    expect(hours.length).toBeGreaterThan(4);
    expect(hours.every(hour => hour + 24 >= light[0] && hour + 24 <= light[1])).toBe(true);
    expect(Number.parseFloat(day2.style.width)).toBeCloseTo(dayPx, 0);
  });

  it('frames on the week bar what the tape shows, on each day\'s folded lane', () => {
    // Needle at day 2 06:00 mid-tape (195 px); lanes 40 px wide on a 50 px pitch from 16 px.
    const clock = world({ centre: ALPS }), lit = light[0] - 24;
    const needle = dayPx + lit * NIGHT_PX + (6 - lit) * PX_PER_HOUR, lane = (day: number, px: number) => 16 + day * 50 + px / dayPx * 40;
    const ring = clock.host.querySelector<HTMLElement>('.ck-bracket')!;
    expect(Number.parseFloat(ring.style.left)).toBeCloseTo(lane(0, needle - CENTRE), 0);
    expect(Number.parseFloat(ring.style.left) + Number.parseFloat(ring.style.width)).toBeCloseTo(lane(1, needle + CENTRE - dayPx), 0);
  });

  it('goes on from where the tape is when the scale is redrawn under a finger', () => {
    // Pressed on the light span's last hour and dragged into the night: elsewhere that hour is night already.
    const clock = world({ centre: ALPS, selected: light[1] - 1 });
    clock.pointer(clock.tape, 'pointerdown', CENTRE);
    for (let step = 1; step <= 3; step++) { clock.tick(); clock.pointer(clock.tape, 'pointermove', CENTRE - step * 10); }
    const read = clock.tape.getAttribute('aria-valuetext'), shift = () => Number(/translate3d\((-?[\d.]+)px/.exec(clock.track.style.transform)![1]);
    clock.timeline.setMapCenter(-33.9, 18.4);
    clock.tick();
    clock.pointer(clock.tape, 'pointermove', CENTRE - 30);
    expect(clock.tape.getAttribute('aria-valuetext')).toBe(read);
    // And on by the finger's travel on the new scale.
    const before = shift();
    clock.pointer(clock.tape, 'pointermove', CENTRE - 48);
    expect(shift()).toBeCloseTo(before - 18, 5);
  });
});

it('labels local hours and keeps 25 hours on the day the clocks go back', () => {
  // Local midnight on Sun 25 Oct in Zurich, still on summer time.
  const clock = world({ zone: 'Europe/Zurich', start: Date.UTC(2026, 9, 24, 22), selected: 10 });
  const day = clock.host.querySelector<HTMLElement>('.ck-day')!;
  expect(Number.parseFloat(day.style.width)).toBe(25 * PX_PER_HOUR);
  expect([...day.querySelectorAll('.ck-hour')].map(label => label.textContent)).toEqual(['03', '06', '09', '12', '15', '18', '21']);
});

it('skips read-row Intl formatting on sub-hour scrub moves while keeping track motion, index changes, and Now accurate', () => {
  const clock = world();
  const formatToPartsSpy = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
  const formatDesc = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'format')!;
  let formatCalls = 0;
  Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', {
    ...formatDesc,
    get(this: Intl.DateTimeFormat) {
      const fn = formatDesc.get!.call(this) as (date?: Date | number) => string;
      return (date?: Date | number) => { formatCalls++; return fn(date); };
    }
  });
  try {
    // Sub-hour drag moves within the same selected hour (staying under half an hour = 9 px past slop).
    clock.pointer(clock.tape, 'pointerdown', CENTRE);
    clock.tick();
    clock.pointer(clock.tape, 'pointermove', CENTRE - 6);
    clock.tick();
    clock.pointer(clock.tape, 'pointermove', CENTRE - 7);
    clock.tick();
    clock.pointer(clock.tape, 'pointermove', CENTRE - 8);
    expect(clock.selected()).toBe(30);
    expect(clock.needle()).toBeCloseTo(30 + 8 / PX_PER_HOUR, 5);
    expect(formatToPartsSpy).not.toHaveBeenCalled();
    expect(formatCalls).toBe(0);

    // Crossing into the next hour updates the read row and runs the formatters once.
    clock.tick();
    clock.pointer(clock.tape, 'pointermove', CENTRE - PX_PER_HOUR - 4);
    expect(clock.read()).toBe('07:00');
    expect(formatToPartsSpy).toHaveBeenCalledTimes(1);
    expect(formatCalls).toBeGreaterThan(0);

    formatToPartsSpy.mockClear();
    formatCalls = 0;
    // Hold briefly so release settles (instead of coasting) across multiple rAF steps on the same hour.
    clock.run(120);
    clock.pointer(clock.tape, 'pointerup', CENTRE - PX_PER_HOUR - 4);
    clock.run(700);
    expect(clock.selected()).toBe(31);
    expect(clock.needle()).toBe(31);
    expect(formatToPartsSpy).not.toHaveBeenCalled();
    expect(formatCalls).toBe(0);

    // Advancing system time updates Now's disabled state via markNow() without stale caching.
    clock.show(10);
    clock.run(700);
    expect(clock.now.disabled).toBe(true);
    vi.setSystemTime(DAY0 + 12.5 * HOUR);
    clock.tick(61_000);
    expect(clock.now.disabled).toBe(false);
  } finally {
    formatToPartsSpy.mockRestore();
    Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', formatDesc);
  }
});
