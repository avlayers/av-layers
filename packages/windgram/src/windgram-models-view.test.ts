import { expect, it, vi } from 'vitest';
import { renderPointWindgram, type PointCompareView } from './point-windgram.ts';
import { resolveStitchedDayWindow } from './point-view-mode.ts';
import { FakeElement, fixture, point, visit } from './windgram-test-fixture.ts';

function panel(compare?: PointCompareView, viewMode?: '1d' | '3d') {
  // Four days of daylight hours at a point in New York's zone.
  const { build, sample, profile, forecast } = fixture([14, 16, 18, 20, 38, 40, 42, 44, 62, 64, 66, 68, 86, 88, 90], 15);
  const frames = profile.frames.map((frame, i) => ({ ...frame, layers: { ...frame.layers, ...sample.frames[i]!.layers } }));
  const days = [...new Set(forecast(frames).hours.map(hour => hour.validAt.slice(0, 10)))];
  const head = new FakeElement('head');
  const owner = {
    head,
    getElementById: (id: string) => head.children.find(child => child.id === id) ?? null,
    createElement: (tag: string) => new FakeElement(tag, owner as unknown as Document),
    defaultView: Object.assign(new EventTarget(), { getComputedStyle: () => ({ maxHeight: '300px' }) })
  };
  const root = owner.createElement('div'), onViewModeChange = vi.fn();
  const render = () => renderPointWindgram(root as unknown as HTMLElement, { frames }, build, { point, frameId: frames[0]!.id, unitSystem: 'metric', onFrame: vi.fn(), onViewModeChange, compare, viewMode });
  const update = render();
  const find = (predicate: (el: FakeElement) => boolean) => visit(root).find(predicate)!;
  const button = (view: string) => find(el => el.getAttribute('data-point-view') === view);
  return {
    update, render, onViewModeChange, button, days, frames,
    chart: find(el => el.className === 'av-windgram-host'), models: find(el => el.className === 'av-windgram-compare')
  };
}

const compareView = (open = false) => {
  let isOpen = open;
  return { isOpen: () => isOpen, show: vi.fn(() => { isOpen = true; }), close: vi.fn(() => { isOpen = false; }) } satisfies PointCompareView;
};

it('has no Models button without a comparison', () => {
  expect(panel().button('models').hidden).toBe(true);
});

it('swaps the chart for the comparison of the 3-day window and back', () => {
  const compare = compareView(), view = panel(compare, '1d'), win = resolveStitchedDayWindow(view.days, { focusDayKey: view.days[0] });
  expect(view.button('models').hidden).toBe(false);
  expect(view.models.hidden).toBe(true);
  view.button('models').dispatchEvent(new Event('click'));
  // Models reads the 3-day window but keeps 1-Day as the pilot's day view.
  expect(view.onViewModeChange).not.toHaveBeenCalled();
  expect(compare.show).toHaveBeenLastCalledWith(view.models, win.windowDays, 'America/New_York');
  expect([view.chart.hidden, view.models.hidden]).toEqual([true, false]);
  expect(view.button('models').ariaPressed).toBe('true');
  expect(view.button('3d').ariaPressed).toBe('false');
  // The stepper moves the compared window.
  find(view, '›').dispatchEvent(new Event('click'));
  expect(compare.show).toHaveBeenLastCalledWith(view.models, view.days.slice(1, 4), 'America/New_York');
  view.button('3d').dispatchEvent(new Event('click'));
  expect(compare.close).toHaveBeenCalledOnce();
  expect(view.onViewModeChange).toHaveBeenCalledExactlyOnceWith('3d');
  expect([view.chart.hidden, view.models.hidden]).toEqual([false, true]);
  expect(view.button('3d').ariaPressed).toBe('true');
});

it('reopens on the Models view the comparison says is open', () => {
  const compare = compareView(true), view = panel(compare, '3d');
  expect(compare.show).toHaveBeenCalledOnce();
  expect(view.chart.hidden).toBe(true);
  // Redrawing the same panel keeps it open.
  view.render();
  expect(compare.close).not.toHaveBeenCalled();
  expect(view.chart.hidden).toBe(true);
  // The host closing it, for a day view picked with a shortcut, brings the chart back on the next redraw.
  compare.close();
  view.render();
  expect([view.chart.hidden, view.models.hidden]).toEqual([false, true]);
});

function find(view: ReturnType<typeof panel>, text: string): FakeElement {
  return visit(view.chart.parent!).find(el => el.textContent === text)!;
}

it('keeps 1-Day as the way back from Models on a one-day run', async () => {
  const { buildPointPanel } = await import('./point-panel-dom.ts');
  const owner = { createElement: (tag: string) => new FakeElement(tag, owner as unknown as Document) };
  const root = owner.createElement('div');
  const parts = buildPointPanel(owner as unknown as Document, root as unknown as HTMLElement, 'x', false, true);
  expect([parts.modeButtons.get('1d')!.hidden, parts.modeButtons.get('3d')!.hidden, parts.compareBtn.hidden]).toEqual([false, true, false]);
});
