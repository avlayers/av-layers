// @vitest-environment happy-dom
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { afterEach, describe, expect, it } from 'vitest';
import type { Turnpoint } from '@av/client/route/model';
import { destination } from './route-fai';
import { dragDurationReadout, RouteXcCard, xcDurationReadout, type XcDurationInput, type XcDurationReadout } from './route-xc-card';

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
