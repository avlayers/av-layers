import { Window } from 'happy-dom';
import { render } from 'preact';
import { expect, it, vi } from 'vitest';
import { GlidePanel } from './glide-panel';
import { GLIDE_DEFAULT_SETTINGS } from './glide-settings';
import type { footprint, inspectGlide } from './glide-view';

const baseSettings = { ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0.5, minArrival: 0 };
const baseArea = {
  areaM2: 12.4e6,
  limit: 15_000,
  sw: { lat: 45.9, lon: 5.9 },
  ne: { lat: 46.1, lon: 6.1 },
  image: { width: 1, height: 1, data: new Uint8ClampedArray(4) }
} as unknown as ReturnType<typeof footprint>;

const reachableHit = {
  at: { lat: 46.02, lon: 6.02 },
  groundM: 400,
  missing: '',
  flight: {
    arrival: 250,
    distance: 3200,
    loss: 400,
    path: [
      { lat: 46, lon: 6, distance: 0, altitude: 810, ground: 800 },
      { lat: 46.01, lon: 6.01, distance: 1600, altitude: 680, ground: 550 },
      { lat: 46.02, lon: 6.02, distance: 3200, altitude: 650, ground: 400 }
    ]
  }
} as unknown as ReturnType<typeof inspectGlide>;

const unreachableHit = {
  at: { lat: 46.05, lon: 6.05 },
  groundM: 900,
  missing: 'Out of reach',
  flight: null
} as unknown as ReturnType<typeof inspectGlide>;

function baseProps(overrides: Partial<Parameters<typeof GlidePanel>[0]> = {}): Parameters<typeof GlidePanel>[0] {
  return {
    at: { name: 'North ridge', lat: 46, lon: 6 },
    settings: baseSettings,
    ground: 800,
    mode: 'Forecast',
    pinned: false,
    units: 'metric',
    hit: null,
    status: null,
    returning: false,
    pending: false,
    onForecast: vi.fn(),
    onChange: vi.fn(),
    onClose: vi.fn(),
    onMode: vi.fn(),
    onProbe: vi.fn(),
    onRetry: vi.fn(),
    onRelease: vi.fn(),
    onFit: vi.fn(),
    ...overrides
  };
}

it('shows the chosen launch directly and keeps the wing controls behind one button', async () => {
  const win = new Window();
  vi.stubGlobal('document', win.document);
  const host = document.createElement('div');
  const at = { name: 'North ridge', lat: 46, lon: 6 };
  const onForecast = vi.fn(), onChange = vi.fn();
  try {
    render(<GlidePanel {...baseProps({ at, onForecast, onChange })} />, host);
    expect(host.textContent).toContain(at.name);
    expect([...host.querySelectorAll('.glide-modes button')].map(b => b.textContent)).toEqual(['Still air', 'Forecast']);
    expect(host.querySelector('select, input')).toBeNull();
    host.querySelector<HTMLButtonElement>('[aria-label="Launch forecast"]')!.click();
    expect(onForecast).toHaveBeenCalledWith(at);
    host.querySelector<HTMLButtonElement>('[aria-label="Wing settings"]')!.click();
    await Promise.resolve();
    expect(host.textContent).toContain('1.75 m/s');
    const slider = host.querySelector<HTMLInputElement>('[aria-label="Extra sink"]')!;
    slider.value = '0';
    slider.dispatchEvent(new win.Event('input') as unknown as Event);
    expect(onChange).toHaveBeenCalledWith({ ...baseSettings, extraSinkMs: 0 });
    const minimum = host.querySelector<HTMLInputElement>('[aria-label="Min arrival"]')!;
    minimum.value = '150';
    minimum.dispatchEvent(new win.Event('input') as unknown as Event);
    expect(onChange).toHaveBeenLastCalledWith({ ...baseSettings, minArrival: 150 });
  } finally {
    render(null, host);
    await win.happyDOM.close();
  }
});

it('omits the Pick arrival prompt and keeps legend and reading layout stable across states', async () => {
  const win = new Window();
  vi.stubGlobal('document', win.document);
  const host = document.createElement('div');
  try {
    // Unpinned with area ready: no Pick arrival prompt or .glide-empty, inline limit in legend
    render(<GlidePanel {...baseProps({ at: { lat: 46, lon: 6 }, area: baseArea })} />, host);
    expect(host.textContent).not.toContain('Pick arrival');
    expect(host.querySelector('.glide-empty')).toBeNull();
    expect(host.querySelector('.glide-head strong')!.textContent).toBe('810 m MSL');
    expect(host.querySelector('.glide-key .glide-limit')?.textContent).toContain('15.0 km');

    for (const units of ['metric', 'imperial'] as const) {
      const unit = units === 'metric' ? 'km²' : 'mi²';
      const area = { ...baseArea, areaM2: 1600, missingWind: true };
      render(<GlidePanel {...baseProps({ area, units })} />, host);
      const legend = host.querySelector('.glide-key')!;
      expect(legend.textContent).toContain('Wind gap');
      expect(legend.textContent).toContain(`<0.1 ${unit}`);
      render(<GlidePanel {...baseProps({ area: { ...baseArea, areaM2: 0 }, units })} />, host);
      expect(legend.textContent).not.toContain('Wind gap');
      expect(legend.textContent).toContain(`0.0 ${unit}`);
      expect(legend.textContent).not.toContain('<');
    }

    // Reachable pinned arrival: renders profile inside .glide-section
    const onForecast = vi.fn();
    render(<GlidePanel {...baseProps({ area: baseArea, hit: reachableHit, pinned: true, onForecast })} />, host);
    expect(host.querySelector('.glide-reading .glide-section:not([aria-hidden]) .glide-profile')).not.toBeNull();
    expect(host.querySelector('.glide-reading')!.textContent).not.toContain('250 m');
    host.querySelector<HTMLButtonElement>('[aria-label="Arrival forecast"]')!.click();
    expect(onForecast).toHaveBeenCalledWith(reachableHit.at);

    // Unreachable pinned arrival: reserves .glide-section slot to avoid height jump
    render(<GlidePanel {...baseProps({ area: baseArea, hit: unreachableHit, pinned: true })} />, host);
    expect(host.querySelector('.glide-reading .glide-section[aria-hidden="true"]')).not.toBeNull();
    expect(host.querySelector('.glide-profile')).toBeNull();
    expect(host.querySelector('.glide-section input')).toBeNull();

    // Transient wind reload while area is retained: keeps Legend and Inspection mounted, no .glide-status row
    render(<GlidePanel {...baseProps({ area: baseArea, hit: reachableHit, pinned: true, status: 'Loading wind', pending: true })} />, host);
    expect(host.querySelector('.glide-panel')?.getAttribute('aria-busy')).toBe('true');
    expect(host.querySelector('.glide-status')).toBeNull();
    expect(host.querySelector('.glide-key')).not.toBeNull();
    expect(host.querySelector('.glide-reading')).not.toBeNull();
    expect(host.querySelector('.glide-adjust [role="status"]')?.textContent).toBe('Loading wind');

    // Terminal missing wind: clears busy state and shows Retry button
    const onRetry = vi.fn();
    render(<GlidePanel {...baseProps({ area: undefined, hit: null, pinned: true, status: 'No wind data', pending: false, onRetry })} />, host);
    expect(host.querySelector('.glide-panel')?.getAttribute('aria-busy')).toBe('false');
    expect(host.querySelector('.glide-status')?.textContent).toContain('No wind data');
    const retry = host.querySelector<HTMLButtonElement>('.glide-status button');
    expect(retry?.textContent).toBe('Retry');
    retry!.click();
    expect(onRetry).toHaveBeenCalledTimes(1);

    // Even if a stale area is passed alongside a terminal No ... status, aria-busy does not stay true
    render(<GlidePanel {...baseProps({ area: baseArea, hit: reachableHit, pinned: true, status: 'No wind data', pending: false })} />, host);
    expect(host.querySelector('.glide-panel')?.getAttribute('aria-busy')).toBe('false');

    // Initial solve after terrain & wind loaded (pending with no area and no status): keeps .glide-status slot mounted without duplicate status text
    render(<GlidePanel {...baseProps({ area: undefined, hit: null, pinned: false, status: null, pending: true })} />, host);
    const slot = host.querySelector('.glide-status');
    expect(slot).not.toBeNull();
    expect(slot?.getAttribute('aria-hidden')).toBe('true');
    expect(slot?.getAttribute('role')).toBeNull();
  } finally {
    render(null, host);
    await win.happyDOM.close();
  }
});

it('represents imported out-of-range and fine-step settings accurately without disturbing fresh defaults or unrelated edits', async () => {
  const win = new Window();
  vi.stubGlobal('document', win.document);
  const host = document.createElement('div');
  const imported = { ratio: 8, speedKmh: 36.64, extraM: 2500, extraSinkMs: 0.25, minArrival: 100 };
  const onChange = vi.fn();
  try {
    render(<GlidePanel {...baseProps({ settings: imported, onChange })} />, host);
    host.querySelector<HTMLButtonElement>('[aria-label="Wing settings"]')!.click();
    await Promise.resolve();

    const startInput = host.querySelector<HTMLInputElement>('[aria-label="Start AGL"]')!;
    expect(startInput.value).toBe('2500');
    expect(startInput.valueAsNumber).toBe(2500);
    expect(startInput.max).toBe('3000');
    expect(startInput.step).toBe('10');
    expect(startInput.parentElement?.querySelector('b')?.textContent).toBe('+2,500 m');
    expect(host.querySelector('.glide-details')?.textContent).toContain('Launch 3,300 m MSL');

    const speedInput = host.querySelector<HTMLInputElement>('[aria-label="Airspeed"]')!;
    expect(speedInput.value).toBe('36.64');
    expect(speedInput.step).toBe('0.01');
    expect(speedInput.parentElement?.querySelector('b')?.textContent).toBe('36.64 km/h');

    const sinkInput = host.querySelector<HTMLInputElement>('[aria-label="Extra sink"]')!;
    expect(sinkInput.value).toBe('0.25');
    expect(sinkInput.step).toBe('0.01');
    expect(sinkInput.parentElement?.querySelector('b')?.textContent).toBe('+0.25 m/s');

    // Editing an unrelated slider leaves the other four imported fields intact.
    const ratioInput = host.querySelector<HTMLInputElement>('[aria-label="Glide ratio"]')!;
    ratioInput.value = '9.5';
    ratioInput.dispatchEvent(new win.Event('input') as unknown as Event);
    expect(onChange).toHaveBeenLastCalledWith({ ...imported, ratio: 9.5 });

    // Dragging an expanded Start AGL slider below 1500 m keeps max at 3000 so dragging back up works without collapse.
    const setAndInput = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new win.Event('input') as unknown as Event);
    };
    let live = imported;
    const sync = (next: typeof imported) => {
      live = next;
      render(<GlidePanel {...baseProps({ settings: live, onChange: sync })} />, host);
    };
    render(<GlidePanel {...baseProps({ settings: live, onChange: sync })} />, host);
    setAndInput(host.querySelector<HTMLInputElement>('[aria-label="Start AGL"]')!, '1400');
    expect(live.extraM).toBe(1400);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Start AGL"]')!.max).toBe('3000');
    setAndInput(host.querySelector<HTMLInputElement>('[aria-label="Start AGL"]')!, '2000');
    expect(live.extraM).toBe(2000);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Start AGL"]')!.value).toBe('2000');
    expect(host.querySelector<HTMLInputElement>('[aria-label="Start AGL"]')!.max).toBe('3000');

    // Imperial display renders accurately and fractional sliders snap back to ordinary steps on arrow press or drag.
    let frac = { ratio: 8, speedKmh: 36.64, extraM: 304.8, extraSinkMs: 0.25, minArrival: 100 };
    const syncFrac = (next: typeof frac) => {
      frac = next;
      render(<GlidePanel {...baseProps({ settings: frac, units: 'imperial', onChange: syncFrac })} />, host);
    };
    render(null, host);
    render(<GlidePanel {...baseProps({ settings: frac, units: 'imperial', onChange: syncFrac })} />, host);
    host.querySelector<HTMLButtonElement>('[aria-label="Wing settings"]')!.click();
    await Promise.resolve();
    expect(host.querySelector<HTMLInputElement>('[aria-label="Start AGL"]')!.parentElement?.querySelector('b')?.textContent).toBe('+1,000 ft');
    expect(host.querySelector<HTMLInputElement>('[aria-label="Extra sink"]')!.parentElement?.querySelector('b')?.textContent).toBe('+50 ft/min');
    expect(host.querySelector<HTMLInputElement>('[aria-label="Airspeed"]')!.parentElement?.querySelector('b')?.textContent).toBe('23 mph');
    // Single-increment arrow press (+0.01) on 0.25 m/s steps to 0.3 m/s and restores ordinary 0.1 step.
    setAndInput(host.querySelector<HTMLInputElement>('[aria-label="Extra sink"]')!, '0.26');
    expect(frac.extraSinkMs).toBe(0.3);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Extra sink"]')!.step).toBe('0.1');
    // Single-increment arrow press (-0.01) on 36.64 km/h steps down to 36 km/h and restores ordinary 1 km/h step.
    setAndInput(host.querySelector<HTMLInputElement>('[aria-label="Airspeed"]')!, '36.63');
    expect(frac.speedKmh).toBe(36);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Airspeed"]')!.step).toBe('1');
    // Pointer drag on fractional Start AGL (304.8 m) snaps to the nearest ordinary 10 m step and restores step=10.
    setAndInput(host.querySelector<HTMLInputElement>('[aria-label="Start AGL"]')!, '412.63');
    expect(frac.extraM).toBe(410);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Start AGL"]')!.step).toBe('10');

    // A fresh Glide (new mounted session) keeps its ordinary defaults, slider ranges and editing increments.
    render(null, host);
    render(<GlidePanel {...baseProps({ settings: GLIDE_DEFAULT_SETTINGS, onChange })} />, host);
    host.querySelector<HTMLButtonElement>('[aria-label="Wing settings"]')!.click();
    await Promise.resolve();
    const fresh = (label: string) => {
      const el = host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
      return { value: el.value, min: el.min, max: el.max, step: el.step };
    };
    expect(fresh('Min arrival')).toEqual({ value: '0', min: '0', max: '750', step: '50' });
    expect(fresh('Start AGL')).toEqual({ value: '10', min: '0', max: '1500', step: '10' });
    expect(fresh('Glide ratio')).toEqual({ value: '8', min: '4', max: '14', step: '0.5' });
    expect(fresh('Airspeed')).toEqual({ value: '36', min: '20', max: '60', step: '1' });
    expect(fresh('Extra sink')).toEqual({ value: '0', min: '0', max: '1.5', step: '0.1' });
  } finally {
    render(null, host);
    await win.happyDOM.close();
  }
});
