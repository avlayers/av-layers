// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import type { TransectResponse } from '@av/contracts/transect';
import { RouteStrip, type RouteActions } from './route-strip';
import { detectLeeRotorBands, extractCloudCells, extractIsentropes, WaveTransect, wFillColor } from './wave-transect';

const EXPIRES = new Date(Date.now() + 86_400_000).toISOString();

function waveTransectFixture(waveCapable: boolean, count = 48): TransectResponse {
  const gridKm = waveCapable ? 2.5 : 13;
  const cols = Array.from({ length: count }, (_, i) => ({
    distanceM: (20_000 * i) / (count - 1),
    lat: 46.0,
    lon: 7.8 + (i / (count - 1)) * 0.25,
    bearingDeg: 90,
    status: 'valid' as const,
    terrainM: i >= Math.floor(count / 3) && i <= Math.floor(count / 2) ? 2200 : 1200,
    z: [1500, 2200, 3000, 4000, 5000],
    theta: [298 + i * 0.05, 301 + (i % 7 === 2 ? -2 : 0), 305 + (i % 7 === 3 ? 2 : 0), 309, 314],
    w: [0.2, i % 6 === 3 ? -2.4 : i % 6 === 2 ? 2.1 : 0.1, i % 6 === 3 ? -1.8 : 1.6, 0.4, -0.3],
    rh: [65, 78, i % 5 === 2 || i % 5 === 3 ? 95 : 70, 92, 45],
    uAlong: [i % 6 === 3 ? -3 : 6, 12, 16, 20, 24],
    vCross: [0, 1, 1, 2, 2]
  }));
  return {
    version: 1,
    model: waveCapable ? 'av-wrf' : 'icon-eu',
    buildId: 'b1',
    cycle: '2026-06-01T12:00:00Z',
    createdAt: '2026-06-01T12:15:00Z',
    expiresAt: EXPIRES,
    frame: { id: 'h001', validTime: '2026-06-01T13:00:00Z', intervalStart: '2026-06-01T12:00:00Z', intervalEnd: '2026-06-01T13:00:00Z' },
    gridKm,
    waveCapable,
    lengthM: 20_000,
    columns: cols
  };
}

function pinnedBuild(waveCapable: boolean): PinnedBuild {
  return {
    expiresAtMs: Date.parse(EXPIRES),
    templates: {},
    manifest: {
      model: waveCapable ? 'av-wrf' : 'icon-eu',
      buildId: 'b1',
      cycle: '2026-06-01T12:00:00Z',
      createdAt: '2026-06-01T12:15:00Z',
      expiresAt: EXPIRES,
      frames: [{ id: 'h001', validTime: '2026-06-01T13:00:00Z', intervalStart: '2026-06-01T12:00:00Z', intervalEnd: '2026-06-01T13:00:00Z' }],
      surfaces: [{ kind: 'native', profiles: { levelCount: 40, recordBytes: 568, groups: [] } }]
    } as unknown as PinnedBuild['manifest']
  };
}

function stubActions(overrides: Partial<RouteActions> = {}): RouteActions {
  return {
    undo: vi.fn(), retry: vi.fn(), draw: vi.fn(), add: vi.fn(), recent: () => [], openRecent: vi.fn(),
    closeLoop: vi.fn(), reverse: vi.fn(), clear: vi.fn(), fit: vi.fn(), speed: vi.fn(), scrub: vi.fn(),
    sheet: vi.fn(), startAt: vi.fn(), shiftDeparture: vi.fn(), close: vi.fn(), hint: vi.fn(),
    waypoints: async () => null, mode: vi.fn(), ...overrides
  };
}

const hosts: HTMLElement[] = [];
function mount(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  hosts.push(el);
  return el;
}
afterEach(() => {
  for (const el of hosts.splice(0)) { render(null, el); el.remove(); }
});

describe('wave transect physics helpers', () => {
  it('masks |w| < 0.5 m/s and diverges warm lift vs cool sink', () => {
    expect(wFillColor(0)).toBeNull();
    expect(wFillColor(0.49)).toBeNull();
    expect(wFillColor(-0.49)).toBeNull();
    expect(wFillColor(1.5)).toMatch(/^rgba\(235,/);
    expect(wFillColor(-1.5)).toMatch(/,235,/);
  });

  it('extracts 2 K isentropes, RH >= 90% cloud decks, and gates lee-rotor bands strictly on waveCapable', () => {
    const wave = waveTransectFixture(true);
    const coarse = waveTransectFixture(false);
    const isentropes = extractIsentropes(wave);
    expect(isentropes.length).toBeGreaterThan(2);
    expect(isentropes[1]!.thetaK - isentropes[0]!.thetaK).toBe(2);

    const clouds = extractCloudCells(wave);
    expect(clouds.length).toBeGreaterThan(0);

    expect(detectLeeRotorBands(wave).length).toBeGreaterThan(0);
    expect(detectLeeRotorBands(coarse)).toEqual([]);
  });
});

describe('WaveTransect & RouteStrip [XC | Wave] toggle', () => {
  it('renders diverging w, 2 K isentropes, cloud decks, and hatched rotor only when waveCapable', async () => {
    const host = mount();
    const wavePayload = waveTransectFixture(true);
    const fetchWave = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(wavePayload), { status: 200 }));
    render(
      <WaveTransect
        build={pinnedBuild(true)}
        points={[{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.05 }]}
        frameId="h001"
        baseUrl="https://api.example.com"
        units="metric"
        theme="paper"
        onScrub={vi.fn()}
        fetchImpl={fetchWave}
      />,
      host
    );
    await vi.waitFor(() => expect(host.querySelector('svg.wave-svg')).not.toBeNull());
    expect(host.querySelectorAll('[data-isentrope]').length).toBeGreaterThan(0);
    expect(host.querySelectorAll('[data-wave-cloud]').length).toBeGreaterThan(0);
    expect(host.querySelectorAll('[data-wave-rotor]').length).toBeGreaterThan(0);
    expect(host.querySelector('[data-wave-terrain]')).not.toBeNull();

    // Coarse grid: waveCapable = false => zero hatched rotor rects
    const coarseHost = mount();
    const coarsePayload = waveTransectFixture(false);
    const fetchCoarse = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(coarsePayload), { status: 200 }));
    render(
      <WaveTransect
        build={pinnedBuild(false)}
        points={[{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.05 }]}
        frameId="h001"
        baseUrl="https://api.example.com"
        units="metric"
        theme="navy"
        onScrub={vi.fn()}
        fetchImpl={fetchCoarse}
      />,
      coarseHost
    );
    await vi.waitFor(() => expect(coarseHost.querySelector('svg.wave-svg')).not.toBeNull());
    expect(coarseHost.querySelectorAll('[data-wave-rotor]').length).toBe(0);
    expect(coarseHost.querySelector('[data-wave-capable="false"]')).not.toBeNull();
  });

  it('shows [XC | Wave] toggle when waveAvailable and invokes mode action', () => {
    const host = mount();
    const mode = vi.fn();
    render(
      <RouteStrip
        points={[{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.1 }]}
        profile={null}
        verdict={null}
        current={false}
        taskBlocked={false}
        loading={false}
        speedKmh={25}
        units="metric"
        theme="paper"
        airspace={false}
        timeZone="Europe/Zurich"
        drawing={false}
        adding={false}
        canUndo={false}
        sheet="half"
        hours={{ day: null, days: [], hours: [] }}
        selectedFrame="h001"
        hourConditions={null}
        hoursStale={false}
        mode="xc"
        waveAvailable={true}
        actions={stubActions({ mode })}
      />,
      host
    );
    const buttons = [...host.querySelectorAll('.route-mode button')] as HTMLButtonElement[];
    expect(buttons.map(b => b.textContent)).toEqual(['XC', 'Wave']);
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1]!.getAttribute('aria-pressed')).toBe('false');
    buttons[1]!.click();
    expect(mode).toHaveBeenCalledWith('wave');
  });
});
