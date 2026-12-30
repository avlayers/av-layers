// @vitest-environment happy-dom
import { signal } from '@preact/signals';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Turnpoint } from '@av/client/route/model';
import * as routeFai from './route-fai';
import { destination, scoreRoute, type FaiMapOverlay } from './route-fai';
import { dragDurationReadout, installXc, RouteXcCard, xcDurationReadout, type XcDurationInput, type XcDurationReadout } from './route-xc-card';

let container: HTMLDivElement | null = null;

afterEach(() => {
  if (container) {
    render(null, container);
    container.remove();
    container = null;
  }
});

function mount(node: preact.VNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  render(node, container);
  return container;
}

function StatefulCard({ points, units, duration }: { points: readonly Turnpoint[]; units: 'metric' | 'imperial'; duration: XcDurationReadout }) {
  const [open, setOpen] = useState(false);
  return <RouteXcCard points={points} units={units} duration={duration} open={open} onToggle={() => setOpen(v => !v)} />;
}

describe('RouteXcCard', () => {
  it('starts collapsed showing only distance (and FAI tag when valid), then reveals km-based points and duration on dropdown', async () => {
    const origin: Turnpoint = { lat: 46.5, lon: 7.9 };
    const [lon1, lat1] = destination(origin, 0, 20_000);
    const [lon2, lat2] = destination(origin, Math.PI / 3, 20_000);
    const faiPts: Turnpoint[] = [origin, { lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 }, origin];

    const root = mount(<StatefulCard points={faiPts} units="imperial" duration={{ text: '3:00' }} />);
    const toggle = root.querySelector<HTMLButtonElement>('.route-xc-head')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(root.querySelector('.route-xc-val')?.textContent).toBe('37.3 mi');
    expect(root.querySelector('.route-xc-tag')?.textContent).toBe('FAI');
    expect(root.querySelector('#route-xc-details')).toBeNull();
    // Must never reuse RouteStrip's semantic classes.
    expect(root.querySelector('.route-verdict, .route-distance, .route-times')).toBeNull();

    toggle.click();
    await Promise.resolve();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const labels = [...root.querySelectorAll('.route-xc-body .route-xc-lbl')];
    const values = [...root.querySelectorAll('.route-xc-body .route-xc-val')];
    expect(labels).toHaveLength(2);
    expect(values).toHaveLength(2);
    expect(labels[0]!.textContent).toContain('Points');
    expect(labels[0]!.textContent).toContain('1.6 pt/km · Closed FAI');
    expect(values[0]!.textContent).toBe('96.0 pt');
    expect(labels[1]!.textContent).toBe('Duration');
    expect(values[1]!.textContent).toBe('3:00');
  });

  it('shows exact forecast status (loading, blocked/unknown, or still-air drag estimate)', () => {
    const pts: Turnpoint[] = [{ lat: 38.9, lon: -77.3 }, { lat: 38.9, lon: -77.1 }];
    const root = mount(<RouteXcCard points={pts} units="metric" duration={{ text: '—' }} open onToggle={() => {}} />);
    expect(root.querySelectorAll('.route-xc-body .route-xc-val')[1]?.textContent).toBe('—');

    render(<RouteXcCard points={pts} units="metric" duration={{ text: '…' }} open onToggle={() => {}} />, root);
    expect(root.querySelectorAll('.route-xc-body .route-xc-val')[1]?.textContent).toBe('…');

    const drag = dragDurationReadout(20_000, 20);
    render(<RouteXcCard points={pts} units="metric" duration={drag} open onToggle={() => {}} />, root);
    expect(root.querySelectorAll('.route-xc-body .route-xc-val')[1]?.textContent).toBe('≈1:00');
    expect(root.querySelectorAll('.route-xc-body .route-xc-lbl')[1]?.textContent).toContain('Still air');
  });

  it('displays scored triangle perimeter rather than raw entry-leg polyline distance on 5-point triangles', () => {
    const launch: Turnpoint = { lat: 46.35, lon: 7.9 };
    const tp1: Turnpoint = { lat: 46.5, lon: 7.9 };
    const [lon2, lat2] = destination(tp1, 0, 20_000);
    const [lon3, lat3] = destination(tp1, Math.PI / 3, 20_000);
    const pts: Turnpoint[] = [launch, tp1, { lat: lat2, lon: lon2 }, { lat: lat3, lon: lon3 }, tp1];
    const root = mount(<RouteXcCard points={pts} units="metric" duration={{ text: '2:40' }} open onToggle={() => {}} />);
    // Scored triangle perimeter is ~60.0 km (96.0 pt at 1.6x), omitting the ~16.7 km entry leg
    expect(root.querySelector('.route-xc-head .route-xc-val')?.textContent).toBe('60.0 km');
    expect(root.querySelector('.route-xc-body .route-xc-val')?.textContent).toBe('96.0 pt');
  });
});

const baseDuration = (over: Partial<XcDurationInput> = {}): XcDurationInput => ({
  dragDistanceM: null,
  speedKmh: 20,
  unavailable: false,
  pending: false,
  loading: false,
  blocked: false,
  durationMs: 3_600_000,
  approximate: false,
  groundSpeed: false,
  ...over
});

describe('xcDurationReadout', () => {
  it('enforces forecast-honesty parity across drag, unavailable, blocked, loading, approximate, and ground-speed states', () => {
    expect(xcDurationReadout(baseDuration({ dragDistanceM: 20_000 }))).toEqual({ text: '≈1:00', note: 'Still air' });
    expect(xcDurationReadout(baseDuration({ unavailable: true }))).toEqual({ text: '—' });
    expect(xcDurationReadout(baseDuration({ pending: true, loading: true }))).toEqual({ text: '…' });
    expect(xcDurationReadout(baseDuration({ pending: true, loading: false }))).toEqual({ text: '—' });
    expect(xcDurationReadout(baseDuration({ blocked: true }))).toEqual({ text: '—' });
    expect(xcDurationReadout(baseDuration({ durationMs: null }))).toEqual({ text: '—' });
    expect(xcDurationReadout(baseDuration())).toEqual({ text: '1:00' });
    expect(xcDurationReadout(baseDuration({ approximate: true }))).toEqual({ text: '≈1:00' });
    expect(xcDurationReadout(baseDuration({ groundSpeed: true }))).toEqual({ text: '0:50–1:15' });
    expect(xcDurationReadout(baseDuration({ approximate: true, groundSpeed: true }))).toEqual({ text: '≈0:50–1:15' });
  });
});

describe('installXc drag performance and FAI score reuse', () => {
  it('reuses faiOverlay score for both dragDistanceM and RouteXcCard without redundant scoreRoute calls', () => {
    const origin: Turnpoint = { lat: 46.5, lon: 7.9 };
    const [lon1, lat1] = destination(origin, 0, 20_000);
    const [lon2, lat2] = destination(origin, Math.PI / 3, 20_000);
    const basePts: Turnpoint[] = [origin, { lat: lat1, lon: lon1 }, { lat: lat2, lon: lon2 }, origin];
    const [lon2b, lat2b] = destination(origin, Math.PI / 3, 25_000);
    const dragPts: Turnpoint[] = [origin, { lat: lat1, lon: lon1 }, { lat: lat2b, lon: lon2b }, origin];
    const expectedDragDistanceM = scoreRoute(dragPts).totalDistanceM;

    let overlay: FaiMapOverlay | null = null;
    const setData = vi.fn();
    const fakeMap = {
      getSource: (id: string) => id === 'av-route-fai' ? { setData } : undefined,
      getLayer: () => undefined,
      addSource: vi.fn(),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      removeSource: vi.fn()
    };
    const points = signal<readonly Turnpoint[]>(basePts);
    const preview = signal<readonly Turnpoint[] | null>(null);
    const complete = signal(null);
    const failed = signal<'forecast' | 'terrain' | null>(null);
    const view = { forecast: signal({ expired: false }), intent: signal({ units: 'metric' as const }) };
    const flown = signal(null);
    const loading = signal(false);
    const speedKmh = signal(20);
    const stepHours = signal<number | undefined>(1);
    const open = signal(true);

    const scoreSpy = vi.spyOn(routeFai, 'scoreRoute');
    try {
      const Overlay = installXc(
        { setFai: o => { overlay = o; } },
        points, preview, complete, failed, view, flown, loading, speedKmh, stepHours, open,
        () => null,
        () => ({ unforecast: 0, unknownEnd: false })
      );

      // Initial render caches basePts score; subsequent map update still writes GeoJSON and keeps the same cached score.
      const root = mount(<Overlay />);
      const baseScore = overlay!.score(basePts);
      overlay!.update(fakeMap as never, basePts);
      expect(setData).toHaveBeenCalledTimes(1);
      expect(overlay!.score(basePts)).toBe(baseScore);
      expect(scoreSpy).not.toHaveBeenCalled();

      // Simulating a drag frame: route-editor calls faiOverlay.update(map, dragPts) then sets preview signal.
      // RouteXcOverlay reuses the cached score for both dragDistanceM and RouteXcCard (zero scoreRoute calls in route-xc-card).
      scoreSpy.mockClear();
      overlay!.update(fakeMap as never, dragPts);
      const dragScore = overlay!.score(dragPts);
      preview.value = [...dragPts];
      render(<Overlay />, root);
      expect(setData).toHaveBeenCalledTimes(2);
      expect(overlay!.score(dragPts)).toBe(dragScore);
      expect(scoreSpy).not.toHaveBeenCalled();
      expect(root.querySelectorAll('.route-xc-body .route-xc-lbl')[1]?.textContent).toContain('Still air');
      expect(root.querySelectorAll('.route-xc-body .route-xc-val')[1]?.textContent).toBe(dragDurationReadout(expectedDragDistanceM, 20).text);
    } finally {
      scoreSpy.mockRestore();
    }
  });
});
