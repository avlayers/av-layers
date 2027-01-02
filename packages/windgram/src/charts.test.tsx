// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PointFrame } from '@av/client';
import { fixture, forecastOf, merged, point } from '~tests/windgram-harness.ts';
import { UNKNOWN_AIRSPACE, type ChartAirspace } from './airspace-limit.ts';
import { mountChart, type Cursor, type MountedChart } from './charts.tsx';
import { heightText, scaleOf, sky, sounding } from '@av/charts';
import { drawingText } from '@av/sky/svg';
import { launchRelief } from './launch-relief.ts';
import { createPointView } from './view.ts';

const W = 390, H = 390, HOURS = [14, 15, 16, 17, 18, 38, 40, 42], TIME_ZONE = 'America/New_York';
const { build, sample, profile } = fixture(HOURS), frames = merged({ sample, profile });
const viewOf = createPointView(build, point, TIME_ZONE, Date.parse(frames[0]!.validTime));
const seen = (over: { frames?: readonly PointFrame[]; airspace?: readonly ChartAirspace[]; above?: boolean; altitude?: number } = {}) => {
  const loaded = over.frames ?? frames;
  return viewOf({
    loaded: new Map(loaded.map(frame => [frame.id, frame])), isSettled: () => true, loading: false,
    hours: forecastOf(build, point, loaded, { timeZone: TIME_ZONE }).hours, units: 'metric',
    launch: { name: 'Ridge', altitude: over.altitude ?? 1600, wind: 0b10 }, airspace: over.airspace ?? [], relief: null, above: over.above ?? false,
    bestDay: null, changes: new Map(), shown: ['2026-10-30', '2026-10-31'],
  });
};
const view = seen(), noon = view.timeOf(frames[2]!.validTime), day = Math.floor(noon / 24);

let host: HTMLElement, status: HTMLElement, cursor: Cursor, chart: MountedChart;
const actions = { pick: vi.fn(), step: vi.fn(), openDay: vi.fn(), showDays: vi.fn(), moved: vi.fn() };
const draw = (over: Partial<Parameters<MountedChart['draw']>[0]> = {}) => chart.draw({ view, t: noon, shown: { from: day, span: 1 }, w: W, h: H, dark: false, ...over });
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  status = document.body.appendChild(document.createElement('p'));
  cursor = { z: null, above: false };
  chart = mountChart('windgram', host, () => status, cursor, actions);
});
afterEach(() => { chart.dispose(); document.body.replaceChildren(); vi.resetAllMocks(); });

const drawing = () => host.querySelector('.wg-drawing')!;
const values = () => host.querySelector('.values')!.textContent;
const pointer = (type: string, x: number, y: number, over: PointerEventInit = {}, target: Element = drawing()) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: 'mouse', clientX: x, clientY: y, ...over }));
const zone = (name: string): ChartAirspace => ({ tag: 'CTA', name, kind: 'ctl', cls: 'D', floor: { m: 2400, text: '2,400 m' }, ceiling: null });
const chips = () => [...drawing().querySelectorAll<SVGElement>('[data-act^="zone:"]')];
const keyOn = (hit: Element, key: string, repeat = false) =>
  hit.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, repeat }));
const tap = (target: Element, x = 200, y = 150) => { pointer('pointerdown', x, y, {}, target); pointer('pointerup', x, y, {}, target); };

it('paints the days once while a finger scrubs, and picks each hour once', () => {
  actions.pick.mockImplementation((t: number) => draw({ t }));
  draw();
  const still = drawing().querySelector('.sky-days')!, before = still.innerHTML, now = () => drawing().querySelector('.sky-now')!.innerHTML, first = now();
  const changes = new MutationObserver(() => undefined);
  changes.observe(still, { subtree: true, childList: true, attributes: true, characterData: true });
  pointer('pointerdown', 60, 150);
  for (let x = 70; x <= 380; x += 10) pointer('pointermove', x, 150);
  expect(changes.takeRecords()).toEqual([]);
  pointer('pointerup', 380, 150);
  expect(drawing().querySelector('.sky-days')).toBe(still);
  expect(still.innerHTML).toBe(before);
  expect(now()).not.toBe(first);
  const picked = actions.pick.mock.calls.map(([t]) => t as number);
  expect(new Set(picked).size).toBe(picked.length);
  expect(new Set(picked.map(t => view.frameAt(t)).filter(Boolean)).size).toBeGreaterThan(2);
});

it('holds the heights and the forecast under a finger, and takes the new ones when it lifts', () => {
  const higher = seen({ frames: frames.map(frame => ({ ...frame, layers: { ...frame.layers, 'usable-lift-msl': { ...frame.layers['usable-lift-msl']!, value: 4200 } } })) });
  draw();
  const art = () => drawing().querySelector('.sky-days')!.innerHTML, before = art(), said = status.textContent;
  pointer('pointerdown', 150, 150);
  pointer('pointermove', 180, 150);
  draw({ view: higher });
  expect(art()).toBe(before);
  // The values are read out once, after the drag.
  expect(status.textContent).toBe(said);
  pointer('pointerup', 180, 150);
  expect(art()).not.toBe(before);
  expect(status.textContent).not.toBe(said);
});

it('lets the page scroll with a finger that moves up or down', () => {
  // A shape in the drawing has no touch-action of its own: the property is not inherited.
  const style = vi.spyOn(window, 'getComputedStyle').mockImplementation(element => ({ touchAction: element === drawing() ? 'pan-y' : 'auto' }) as CSSStyleDeclaration);
  draw();
  const touch = { pointerType: 'touch' }, shape = drawing().querySelector('.sky-days path')!;
  pointer('pointerdown', 150, 150, touch, shape);
  pointer('pointermove', 152, 190, touch);
  pointer('pointermove', 260, 190, touch);
  pointer('pointerup', 260, 190, touch);
  expect(actions.pick).not.toHaveBeenCalled();
  expect(cursor.z).toBeNull();
  pointer('pointerdown', 150, 150, touch, shape);
  pointer('pointermove', 260, 152, touch);
  pointer('pointerup', 260, 152, touch);
  expect(actions.pick).toHaveBeenCalled();
  style.mockRestore();
});

it('opens a day when two fingers spread, and goes back to the days when they pinch', () => {
  const two = (from: number, to: number) => {
    const finger = (type: string, id: number, x: number) => pointer(type, x, 150, { pointerId: id, pointerType: 'touch', isPrimary: id === 1 });
    finger('pointerdown', 1, 60); finger('pointerdown', 2, 60 + from); finger('pointermove', 2, 60 + to); finger('pointerup', 1, 60); finger('pointerup', 2, 60 + to);
  };
  draw({ shown: { from: day, span: 2 } });
  two(60, 70);
  expect(actions.openDay).not.toHaveBeenCalled();
  two(60, 100);
  expect(actions.openDay).toHaveBeenCalledExactlyOnceWith(day);
  draw();
  two(100, 60);
  expect(actions.showDays).toHaveBeenCalledOnce();
  expect(actions.pick).not.toHaveBeenCalled();
});

it('writes the name of an airspace that is tapped on the values line, until the next tap', () => {
  draw({ view: seen({ airspace: [zone('Auckland CTA')] }) });
  const plain = values(), chip = chips()[0]!;
  tap(chip);
  expect(values()).toBe('Auckland CTA, from 2400 m MSL');
  expect(status.textContent).toContain('Auckland CTA');
  tap(drawing(), 200, 380);
  expect(values()).toBe(plain);
  tap(chip);
  host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(values()).toBe(plain);
});

it.each(['windgram', 'sounding'] as const)('keeps the %s controls focused and named across time, height and size changes', kind => {
  chart.dispose();
  chart = mountChart(kind, host, () => status, cursor, actions);
  const name = 'CTA <1> &amp; "north"', airspace = [zone(name)];
  const redraw = (w: number) => draw({ view: seen({ airspace, above: cursor.above }), w, t: noon + 1 });
  draw({ view: seen({ airspace }) });
  const axis = () => drawing().querySelector<SVGElement>('[data-act=above]')!;
  const scale = axis(), chip = chips()[0]!;
  for (const hit of [scale, chip]) {
    expect(hit.closest('svg')!.getAttribute('role')).toBe('group');
    expect(hit.closest('[aria-hidden=true]')).toBeNull();
    expect([hit.getAttribute('role'), hit.getAttribute('tabindex')]).toEqual(['button', '0']);
  }
  // The launch page probes both edges of a 44 px touch target.
  expect(Number(scale.getAttribute('width'))).toBeGreaterThanOrEqual(44);
  expect(scale.getAttribute('aria-label')).toBe('Heights MSL');
  expect(chip.getAttribute('aria-label')).toBe(`${name}, from 2400 m MSL`);
  scale.focus();
  keyOn(scale, 'Enter');
  keyOn(scale, 'Enter', true);
  redraw(530);
  expect(actions.moved).toHaveBeenCalledOnce();
  expect(axis()).toBe(scale);
  expect(document.activeElement).toBe(scale);
  expect(scale.getAttribute('aria-label')).toBe('Heights AGL');
  keyOn(scale, ' ');
  expect(cursor.above).toBe(false);
  expect(actions.moved).toHaveBeenCalledTimes(2);
  chip.focus();
  redraw(510);
  expect(chips()[0]).toBe(chip);
  expect(document.activeElement).toBe(chip);
  const plate = drawing().querySelector('.zone-plate')!;
  for (const attr of ['x', 'y', 'width', 'height', 'rx'])
    expect(Number(chip.getAttribute(attr))).toBeCloseTo(Number(plate.getAttribute(attr)), 1);
  keyOn(chip, ' ');
  expect(values()).toBe(chip.getAttribute('aria-label'));
  keyOn(chip, 'Escape');
  expect(values()).not.toContain(name);
  chip.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  expect(values()).toContain(name);
  draw();
  expect(document.activeElement).toBe(host);
});

it('ignores a changed target, a cancelled tap and the click after a pointer release', () => {
  const a = zone('A'), b = zone('B');
  draw({ view: seen({ airspace: [a, b, b] }) });
  const first = chips()[0]!;
  expect(new Set(chips().map(hit => hit.dataset.act)).size).toBe(3);
  first.focus();
  pointer('pointerdown', 200, 150, {}, first);
  draw({ view: seen({ airspace: [b, a] }) });
  expect(chips()[1]).toBe(first);
  expect(document.activeElement).toBe(first);
  pointer('pointerup', 200, 150, {}, chips()[0]!);
  pointer('pointerdown', 200, 150, {}, first);
  draw({ view: seen({ airspace: [b] }) });
  pointer('pointerup', 200, 150, {}, chips()[0]!);
  expect(values()).not.toContain('from 2400');
  expect(actions.pick).not.toHaveBeenCalled();
  const axis = drawing().querySelector('[data-act=above]')!;
  pointer('pointerdown', 12, 80, {}, axis);
  pointer('pointercancel', 12, 80, {}, axis);
  pointer('pointerup', 12, 80, {}, axis);
  expect(cursor.above).toBe(false);
  tap(axis, 12, 80);
  axis.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  expect(cursor.above).toBe(true);
  expect(actions.moved).toHaveBeenCalledOnce();
});

it.each(['windgram', 'sounding'] as const)('keeps the %s ring under the finger while the page can scroll', kind => {
  chart.dispose();
  chart = mountChart(kind, host, () => status, cursor, actions);
  draw();
  const grip = () => drawing().querySelector<SVGCircleElement>('circle[data-grip]')!;
  const ring = grip();
  expect(ring.closest('[aria-hidden=true]')).toBeNull();
  expect(ring.getAttribute('r')).toBe('20');
  const before = ring.getAttribute('cy');
  cursor.z = 2600;
  draw({ t: noon + 1, w: 500 });
  expect(grip()).toBe(ring);
  expect(ring.getAttribute('cy')).not.toBe(before);
  const visible = drawing().querySelector('circle.cursor')!;
  for (const name of ['cx', 'cy']) expect(Number(ring.getAttribute(name))).toBeCloseTo(Number(visible.getAttribute(name)), 1);
  const style = vi.spyOn(window, 'getComputedStyle').mockReturnValue({ touchAction: 'pan-y' } as CSSStyleDeclaration);
  const touch = { pointerType: 'touch' };
  pointer('pointerdown', 165, 165, touch, ring);
  pointer('pointermove', 165, 220, touch);
  pointer('pointerup', 165, 220, touch);
  expect(cursor.z).not.toBe(2600);
  expect(actions.moved).toHaveBeenCalledOnce();
  expect(grip()).toBe(ring);
  style.mockRestore();
});

it('opens a day only after two chart taps, including when pointer capture directs clicks to the host', () => {
  draw({ view: seen({ airspace: [zone('CTA')] }), shown: { from: day, span: 3 } });
  const axis = drawing().querySelector('[data-act=above]')!;
  const twice = (first: Element, second = first) => {
    const click = (type: string, detail: number) => host.dispatchEvent(new MouseEvent(type, { bubbles: true, detail, clientX: 90, clientY: 140 }));
    tap(first); click('click', 1);
    tap(second); click('click', 2); click('dblclick', 2);
  };
  twice(axis);
  expect(actions.moved).toHaveBeenCalledTimes(2);
  expect(cursor.above).toBe(false);
  twice(chips()[0]!);
  expect(values()).toContain('CTA');
  expect(actions.pick).not.toHaveBeenCalled();
  twice(axis, drawing());
  expect(actions.openDay).not.toHaveBeenCalled();
  twice(drawing());
  expect(actions.openDay).toHaveBeenCalledExactlyOnceWith(day);
});

it('keeps labels in serialized art and actions only in mounted controls', () => {
  const shown = { from: day, span: 1 } as const;
  const view = seen({ airspace: [zone('A & B')] });
  const size = { t: noon, z: 1600, w: W, h: H };
  const { still, now } = sky(view, { ...size, open: 1, shown, change: null });
  for (const art of [drawingText(still) + (now ? drawingText(now) : ''), drawingText(sounding(view, size))]) {
    expect(art).not.toContain('data-act=');
    expect(art).not.toContain('data-grip=');
    expect(art).toContain('data-hold="A &amp; B, from 2400 m MSL"');
  }
  draw({ view, shown });
  expect(drawing().querySelectorAll('[data-act]')).toHaveLength(2);
  expect(drawing().querySelector('[aria-hidden=true] [data-act]')).toBeNull();
});

it('says on the values line that airspace did not load', () => {
  draw();
  expect(values()).not.toContain('Airspace');
  draw({ view: seen({ airspace: [UNKNOWN_AIRSPACE] }) });
  expect(values()).toMatch(/Airspace \?$/);
  expect(status.textContent).toMatch(/Airspace \?$/);
});

it('draws the ground around a launch as its hill, and a plain slope where a part is unknown', async () => {
  // The launch faces north, where the ground falls 100 m per km.
  const falling = (points: readonly { lat: number }[]) => Float32Array.from(points, ({ lat }) => 1000 - (lat - point.lat) * 11_100);
  const { signal } = new AbortController(), load = (z: (points: readonly { lat: number }[]) => Float32Array) => launchRelief(point, points => Promise.resolve(z(points)), signal);
  const hill = (relief: Awaited<ReturnType<typeof load>>) => viewOf({
    loaded: new Map(), isSettled: () => true, loading: false, hours: [], units: 'metric', launch: { name: 'Ridge', altitude: 1000, wind: 0b10 },
    airspace: [], relief, above: false, bestDay: null, changes: new Map(), shown: ['2026-10-30', '2026-10-30'],
  }).place;
  const relief = await load(falling), { front, back } = hill(relief);
  const heightAt = (cut: typeof front, x: number) => cut.reduce((near, one) => Math.abs(one[0] - x) < Math.abs(near[0] - x) ? one : near)[1];
  expect([-3000, -1000].map(x => heightAt(front, x))).toEqual([expect.closeTo(700, -1), expect.closeTo(900, -1)]);
  expect(heightAt(back, 900)).toBeGreaterThan(1050);
  expect(hill(null).front).toHaveLength(2);
  expect(await load(points => falling(points).fill(NaN, 0, 1))).toBeNull();
});

const finger = (type: string, id: number, x: number, target: Element = drawing()) => pointer(type, x, 150, { pointerId: id, pointerType: 'touch', isPrimary: id === 1 }, target);

it('takes taps after two fingers of which one lifted beside the chart', () => {
  draw({ shown: { from: day, span: 2 } });
  finger('pointerdown', 1, 60); finger('pointerdown', 2, 120); finger('pointermove', 2, 220);
  expect(actions.openDay).toHaveBeenCalledOnce();
  draw();
  finger('pointerup', 1, 60);
  // The second finger's drawing is gone, so that its end reaches only the page.
  finger('pointerup', 2, 220, document.body);
  finger('pointerdown', 1, 330); finger('pointerup', 1, 330);
  expect(actions.pick).toHaveBeenCalledOnce();
});

it('takes the new forecast when a second finger ends a drag', () => {
  draw();
  finger('pointerdown', 1, 150); finger('pointermove', 1, 190);
  draw({ view: seen({ airspace: [UNKNOWN_AIRSPACE] }) });
  expect(values()).not.toContain('Airspace');
  finger('pointerdown', 2, 260);
  expect(values()).toContain('Airspace');
});

it('keeps the name of an airspace while the mouse is on its chip', () => {
  draw({ view: seen({ airspace: [zone('Auckland CTA')] }) });
  const chip = chips()[0]!;
  tap(chip);
  pointer('pointermove', 201, 151, {}, chip);
  expect(values()).toContain('Auckland CTA');
  pointer('pointermove', 120, 300);
  expect(values()).not.toContain('Auckland CTA');
});

it('tells unknown lift from none at launch, and a storm at every height', () => {
  const layers = (values: object) => frames.map(frame => ({ ...frame, layers: { ...frame.layers, ...values } }));
  const cell = (value: number | null, status = 'valid') => ({ ...frames[0]!.layers['usable-lift-msl']!, value, status });
  const none = { 'usable-lift-msl': cell(null, 'no-usable-lift'), 'usable-lift-agl': cell(0, 'no-usable-lift') };
  const read = (values: object) => { draw({ view: seen({ frames: layers(values) as never }) }); return host.querySelector('.values')!.textContent!; };
  expect(read(none)).not.toMatch(/Thermals/);
  expect(read({ 'thermal-velocity': cell(null, 'unavailable') })).toMatch(/Thermals \?/);
  expect(status.textContent).toMatch(/Thermals \?/);
  const storm = { ...none, 'storm-level': cell(2) };
  expect(read(storm)).toContain('Thunderstorm');
  cursor.z = 3000;
  expect(read(storm)).toContain('Thunderstorm');
  expect(status.textContent).toContain('Thunderstorm');
});

it('speaks the lift and what the heights count from, and draws the climb of the selected hour', () => {
  draw();
  expect(status.textContent).toMatch(/^Fri 30 12:00, Top of lift [\d,]+ m, climb [\d.]+ m\/s, [\d,]+ m MSL, Wind \? km\/h, /);
  for (const t of [noon, noon + 1]) {
    draw({ t });
    const { climb } = view.hourAt(t)!.lift, chips = [...drawing().querySelectorAll('.climb-number')].map(text => text.textContent);
    expect(chips).toContain(view.format.climb(climb!));
  }
});

it('keeps the focus in the chart when a day is opened with the keyboard', () => {
  draw({ shown: { from: day, span: 2 } });
  host.querySelector<HTMLElement>('.wg-day')!.focus();
  host.querySelector<HTMLElement>('.wg-day')!.click();
  expect(document.activeElement).toBe(host);
});

it.each(['windgram', 'sounding'] as const)('steps the %s up and down by 100 m to the ends of its scale, and leaves modified arrows to the browser', kind => {
  chart.dispose();
  chart = mountChart(kind, host, () => status, cursor, actions);
  draw();
  const press = (key: string, over: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over });
    host.dispatchEvent(event);
    return event.defaultPrevented;
  };
  for (const mod of ['altKey', 'ctrlKey', 'metaKey']) for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) expect(press(key, { [mod]: true })).toBe(false);
  expect([cursor.z, actions.moved.mock.calls.length, actions.step.mock.calls.length]).toEqual([null, 0, 0]);
  /** The heights the cursor takes, from the launch until it stops at `end`. */
  const walk = (key: string, end: number) => {
    const heights = [cursor.z ?? view.spot.alt];
    while (heights.at(-1) !== end) {
      expect(press(key)).toBe(true);
      heights.push(cursor.z!);
    }
    expect(press(key)).toBe(true);
    expect(cursor.z).toBe(end);
    return heights.slice(1, -1).map((z, i) => z - heights[i]!);
  };
  const { lo, hi } = scaleOf(view), top = view.factsAt(noon)!.top!;
  expect(lo < view.spot.alt && view.spot.alt < top && top < hi).toBe(true);
  // Through the top of lift and the cloud without a stop, to the top of the scale and down to its bottom.
  expect(new Set([...walk('ArrowUp', hi), ...walk('ArrowDown', lo)])).toEqual(new Set([100, -100]));
});

it('reads the Sounding at the top of lift with End and at launch with Home, without a pointer', () => {
  chart.dispose();
  chart = mountChart('sounding', host, () => status, cursor, actions);
  draw();
  const press = (key: string) => host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const top = view.factsAt(noon)!.top!;
  press('End');
  expect(cursor.z).toBe(top);
  expect(host.querySelector('.values b')!.textContent).toBe(`${heightText(view, top)} m MSL`);
  expect(status.textContent).toMatch(/°.*°/);
  expect(actions.pick).not.toHaveBeenCalled();
  press('Home');
  expect(cursor.z).toBeNull();
  // Without lift, End stays at launch.
  draw({ view: { ...view, factsAt: () => null } });
  press('End');
  expect(cursor.z).toBeNull();
});

it('prints no temperature at a launch more than 1,000 m below the model\'s ground', () => {
  const ground = view.hourAt(noon)!.ground, warmth = (altitude: number) => {
    draw({ view: seen({ altitude }) });
    return host.querySelector('.values')!.textContent!.includes('Temperature');
  };
  expect(warmth(ground - 400)).toBe(true);
  expect(warmth(ground - 1100)).toBe(false);
});
