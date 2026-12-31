// @vitest-environment happy-dom
import { waitFor } from '~tests/wait-for.js';
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as transects from '@av/client/transect';
import type { PinnedBuild } from '@av/client';
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@av/contracts/format';
import type { TransectResponse } from '@av/contracts/transect';
import { RouteStrip, type RouteActions } from './route-strip';
import { detectLeeRotorBands, extractCloudCells, isRouteWaveCapable } from '@av/client/route/wave';
import { extractIsentropes, WaveTransect, wFillColor } from './wave-transect';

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
    closeLoop: vi.fn(), reverse: vi.fn(), clear: vi.fn(), fit: vi.fn(), speed: vi.fn(), scrub: vi.fn(), fly: vi.fn(),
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

function mountWaveStrip() {
  const host = mount(), build = pinnedBuild(true), actions = stubActions();
  const points = [{ lat: 46, lon: 7.8 }, { lat: 46, lon: 8.05 }];
  const draw = (sheet: 'half' | 'peek', frameId = 'h001', route = points) => render(
    <RouteStrip points={route} profile={null} verdict={null}
      current={false} taskBlocked={false} loading={false} speedKmh={25} units="metric" theme="paper"
      airspace={false} timeZone="UTC" drawing={false} adding={false} canUndo={false} sheet={sheet}
      hours={{ day: null, days: [], hours: [] }} selectedFrame={frameId} hourConditions={null} hoursStale={false}
      mode="wave" waveAvailable wave={{ build, frameId, baseUrl: '' }} actions={actions} />, host
  );
  return { host, draw, scrub: actions.scrub };
}

async function showWave(payload: TransectResponse) {
  const host = mount(), scrub = vi.fn();
  render(<WaveTransect build={pinnedBuild(true)} points={[{ lat: 46, lon: 7.8 }, { lat: 46, lon: 8.05 }]} frameId="h001"
    baseUrl="https://api.example.com" units="metric" theme="paper" onScrub={scrub} fetchImpl={async () => Response.json(payload)} />, host);
  await waitFor(() => expect(host.querySelector('svg.wave-svg')).not.toBeNull());
  const svg = host.querySelector<SVGSVGElement>('svg.wave-svg')!;
  const bounds = vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 216));
  const move = async (clientX: number, clientY: number) => {
    svg.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY, bubbles: true }));
    await Promise.resolve();
    return svg.querySelector('text[y="13"]')!.textContent;
  };
  return { svg, scrub, bounds, move };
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

  it('hatches rotor only on along-track reversal or shear', () => {
    const base = waveTransectFixture(true, 4);
    const strongVerticalOnly: TransectResponse = {
      ...base,
      columns: base.columns.map(col => ({
        ...col,
        terrainM: 1200,
        z: [1500, 2200, 2700, 4000, 5000],
        w: [0.2, 2.4, -2.4, 0.4, -0.3],
        uAlong: [6, 8, 10, 12, 14]
      }))
    };
    expect(detectLeeRotorBands(strongVerticalOnly)).toEqual([]);

    const reversalOnly: TransectResponse = {
      ...base,
      columns: base.columns.map((col, i) => ({
        ...col,
        terrainM: 1200,
        z: [1500, 2200, 2700, 4000, 5000],
        w: [0, 0, 0, 0, 0],
        uAlong: i === 1 ? [4, -2, 0, 4, 8] : [6, 8, 10, 12, 14]
      }))
    };
    expect(detectLeeRotorBands(reversalOnly)).toHaveLength(1);
  });

  it('treats aliased routes (lengthM / (columns - 1) > 3 * gridKm) as not wave-capable (RT-06)', () => {
    const base = waveTransectFixture(true, 48);
    // Exact boundary: 47 * 3 * 2.5 km = 352.5 km -> still wave-capable.
    expect(isRouteWaveCapable({ ...base, gridKm: 2.5, lengthM: 352_500 })).toBe(true);
    expect(isRouteWaveCapable({ ...base, gridKm: 2.5, lengthM: 352_501 })).toBe(false);

    // 150 km vol-biv corridor on a 1 km grid with 48 columns: 150000 / 47 ≈ 3.19 km > 3 km -> aliased.
    const aliased: TransectResponse = { ...base, gridKm: 1.0, lengthM: 150_000, waveCapable: true };
    expect(isRouteWaveCapable(aliased)).toBe(false);
    expect(detectLeeRotorBands(aliased)).toEqual([]);
  });
});

describe('WaveTransect & RouteStrip [XC | Wave] toggle', () => {
  it('waits for connectivity before reading Wave and keeps a completed section offline', async () => {
    const read = vi.spyOn(transects, 'fetchTransect').mockResolvedValue(waveTransectFixture(true));
    const { host, draw } = mountWaveStrip();
    try {
      window.dispatchEvent(new Event('offline'));
      draw('half');
      expect(host.querySelector('.wave-empty')?.textContent).toBe('Offline');
      expect(read).not.toHaveBeenCalled();
      window.dispatchEvent(new Event('online'));
      await waitFor(() => expect(host.querySelector('svg.wave-svg')).not.toBeNull());
      window.dispatchEvent(new Event('offline'));
      draw('half');
      expect(host.querySelector('svg.wave-svg')).not.toBeNull();
      draw('half', 'h002');
      expect(host.querySelector('.wave-empty')?.textContent).toBe('Offline');
      expect(read).toHaveBeenCalledOnce();
    } finally {
      window.dispatchEvent(new Event('online'));
      read.mockRestore();
    }
  });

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
    await waitFor(() => expect(host.querySelector('svg.wave-svg')).not.toBeNull());
    expect(host.querySelectorAll('[data-isentrope]').length).toBeGreaterThan(0);
    expect(host.querySelectorAll('[data-wave-cloud]').length).toBeGreaterThan(0);
    expect(host.querySelectorAll('[data-wave-rotor]').length).toBeGreaterThan(0);
    expect(host.querySelector('[data-wave-terrain]')).not.toBeNull();
    // RT-09: no legend prose, only Rotor tag when wave-capable.
    const waveHeader = host.querySelector('svg.wave-svg > text[y="13"]')!;
    expect(waveHeader.textContent).toBe('Rotor');

    // Coarse grid: waveCapable = false => zero hatched rotor rects and grid-km tag only.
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
    await waitFor(() => expect(coarseHost.querySelector('svg.wave-svg')).not.toBeNull());
    expect(coarseHost.querySelectorAll('[data-wave-rotor]').length).toBe(0);
    expect(coarseHost.querySelector('[data-wave-capable="false"]')).not.toBeNull();
    expect(coarseHost.querySelector('svg.wave-svg > text[y="13"]')!.textContent).toBe('13 km');
  });

  it('draws to the flyable top, 6,000 m or 3,000 m over the highest ground, whatever height the model reaches', async () => {
    const topTick = async (peakM: number) => {
      const host = mount(), fixture = waveTransectFixture(true);
      const tall = (values: readonly number[], ...more: number[]) => [...values, ...more];
      const payload: TransectResponse = { ...fixture, columns: fixture.columns.map(col => ({
        ...col, terrainM: col.terrainM === 2200 ? peakM : col.terrainM,
        z: tall(col.z as number[], 8000, 12_000), theta: tall(col.theta as number[], 330, 360), w: tall(col.w as number[], 0, 0),
        rh: tall(col.rh as number[], 20, 5), uAlong: tall(col.uAlong as number[], 30, 40), vCross: tall(col.vCross as number[], 3, 3)
      })) };
      render(<WaveTransect build={pinnedBuild(true)} points={[{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.05 }]} frameId="h001" baseUrl="https://api.example.com"
        units="metric" theme="paper" onScrub={vi.fn()} fetchImpl={vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }))} />, host);
      await waitFor(() => expect(host.querySelector('svg.wave-svg')).not.toBeNull());
      return Math.max(...[...host.querySelectorAll('svg.wave-svg text[text-anchor="end"]')].map(label => Number(label.textContent!.replace(/[^0-9]/g, ''))));
    };
    expect(await topTick(2200)).toBe(6000);
    expect(await topTick(5000)).toBe(8000);
  });

  it('renders aliased long route as not wave-capable with gridKm tag and no Rotor (RT-06)', async () => {
    const host = mount();
    const base = waveTransectFixture(true, 48);
    const aliased: TransectResponse = {
      ...base,
      gridKm: 1.0,
      lengthM: 150_000,
      waveCapable: true,
      columns: base.columns.map((c, i) => ({ ...c, distanceM: (150_000 * i) / 47 }))
    };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(aliased), { status: 200 }));
    render(
      <WaveTransect
        build={pinnedBuild(true)}
        points={[{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 9.7 }]}
        frameId="h001"
        baseUrl="https://api.example.com"
        units="metric"
        theme="paper"
        onScrub={vi.fn()}
        fetchImpl={fetchImpl}
      />,
      host
    );
    await waitFor(() => expect(host.querySelector('svg.wave-svg')).not.toBeNull());
    expect(host.querySelector('[data-wave-capable="false"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-wave-rotor]').length).toBe(0);
    expect(host.querySelector('svg.wave-svg > text[y="13"]')!.textContent).toBe('1.0 km');
  });

  it('limits interpolation to adjacent values while preserving independent measurements and observed reversals', async () => {
    const wave = waveTransectFixture(true);
    const columns = wave.columns.map((c, i) => ({
      ...c, terrainM: 0, z: [100, i === 1 ? null : 600, 1400, 1500, 2000],
      w: [0.5, null, -1, 1, 0], theta: [290, 296, 302, 304, 306],
      uAlong: [6, null, i === 0 ? -3 : 15, i === 2 ? 6 : null, null]
    }));
    const payload = { ...wave, columns };
    // Column 0 reverses across the gap. Column 2 has adjacent shear. The other gaps prove neither.
    expect(detectLeeRotorBands(payload)).toHaveLength(2);
    const { move } = await showWave(payload);
    const hover = (column: number, z: number) => move(44 + column / 47 * 586, 194 - z / 2000 * 172);
    const missingW = await hover(0, 600);
    expect(missingW).not.toContain('m/s');
    expect(missingW).toContain('296 K');
    expect(await hover(0, 950)).not.toContain('m/s');
    expect(await hover(1, 600)).not.toContain(' K');
    expect(await hover(0, 1400)).toContain('-1.0 m/s');
    expect(await hover(0, 1475)).toContain('+0.5 m/s');
  });

  it('clips clouds at the top and retains thin visible layers', async () => {
    const wave = waveTransectFixture(true);
    const { svg } = await showWave({ ...wave, columns: wave.columns.map(c => ({
      ...c, terrainM: 0, z: [2999, 3000, 3001, 5700, 6100, 8500], rh: [0, 95, 0, 0, 95, 95],
      theta: [...c.theta, 330], w: [...c.w, 0], uAlong: [...c.uAlong, 0], vCross: [...c.vCross, 0]
    })) });
    const clouds = svg.querySelectorAll('[data-wave-cloud]');
    expect(clouds).toHaveLength(2 * wave.columns.length);
    expect(clouds[0]!.getAttribute('height')).toBe('1');
    expect(clouds[1]!.getAttribute('y')).toBe('22');
    expect(Number(clouds[1]!.getAttribute('height'))).toBeCloseTo(100 / 6000 * 172);
  });

  it('scrubs the same top gridline through phone and desktop padding, and clears outside the plot', async () => {
    const wave = waveTransectFixture(true);
    const { bounds, move, scrub } = await showWave({ ...wave, columns: wave.columns.map(c => ({ ...c, z: [1500, 2200, 3000, 4000, 6000] })) });
    for (const [width, height, x, y] of [[640, 216, 44, 22], [360, 200, 24.75, 51.625], [1040, 216, 244, 22]]) {
      bounds.mockReturnValue(new DOMRect(10, 20, width, height));
      expect(await move(x + 10, y + 20)).toContain('6,000 m');
      expect(scrub).toHaveBeenLastCalledWith(0);
      expect(await move(11, 21)).toBe('Rotor');
      expect(scrub).toHaveBeenLastCalledWith(null);
    }
    scrub.mockClear();
    bounds.mockReturnValue(new DOMRect(0, 0, 0, 0));
    await move(0, 0);
    expect(scrub).not.toHaveBeenCalled();
  });

  it('formats Wave hover vertical velocity with formatClimbRate in metric and imperial (RT-09)', async () => {
    const payload = waveTransectFixture(true, 48);
    const checkHover = async (units: 'metric' | 'imperial') => {
      const host = mount();
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
      render(
        <WaveTransect
          build={pinnedBuild(true)}
          points={[{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.05 }]}
          frameId="h001"
          baseUrl="https://api.example.com"
          units={units}
          theme="paper"
          onScrub={vi.fn()}
          fetchImpl={fetchImpl}
        />,
        host
      );
      await waitFor(() => expect(host.querySelector('svg.wave-svg')).not.toBeNull());
      const svg = host.querySelector('svg.wave-svg') as SVGSVGElement;
      vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
        left: 0, top: 0, width: 640, height: 216, right: 640, bottom: 216, x: 0, y: 0, toJSON: () => ({})
      });
      // Hover near col 2 (w = 2.1 at z = 2200)
      svg.dispatchEvent(new PointerEvent('pointermove', { clientX: 44 + (2 / 47) * 586, clientY: 140, bubbles: true }));
      await waitFor(() => expect(host.querySelector('svg.wave-svg > text[y="13"]')!.textContent).not.toBe('Rotor'));
      return host.querySelector('svg.wave-svg > text[y="13"]')!.textContent ?? '';
    };

    const metric = await checkHover('metric');
    expect(metric).toContain('m/s');
    expect(metric).not.toContain('ft/min');

    const imperial = await checkHover('imperial');
    expect(imperial).toContain('ft/min');
    expect(imperial).not.toContain('m/s');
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

  it('reopens a completed Wave without a network read and clears the scrub on collapse', async () => {
    const { host, draw, scrub } = mountWaveStrip();
    const fetch = vi.spyOn(transects, 'fetchTransect').mockResolvedValueOnce(waveTransectFixture(true))
      .mockImplementation(() => new Promise(() => {}));
    draw('half');
    await waitFor(() => expect(host.querySelector('.wave-svg')).not.toBeNull());
    for (let i = 0; i < 2; i++) {
      const svg = host.querySelector('.wave-svg')!;
      vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 216));
      svg.dispatchEvent(new PointerEvent('pointermove', { clientX: 110, clientY: 90 }));
      await Promise.resolve();
      expect(scrub).toHaveBeenLastCalledWith(expect.any(Number));
      expect(svg.querySelector('text[y="13"]')?.textContent).toContain('km');
      draw('peek');
      expect(scrub).toHaveBeenLastCalledWith(null);
      draw('half');
      expect(fetch).toHaveBeenCalledOnce();
      expect(host.querySelector('.wave-svg text[y="13"]')?.textContent).toBe('Rotor');
    }
    draw('peek');
    draw('peek', 'h002');
    expect(fetch).toHaveBeenCalledOnce();
    draw('half', 'h002');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.wave-svg')).toBeNull();
    expect(host.querySelector('.route-profile[aria-busy="true"]')).not.toBeNull();
  });

  it('aborts a collapsed Wave and reopens only at the current route and hour', async () => {
    const { host, draw } = mountWaveStrip();
    let late!: (data: TransectResponse) => void;
    const fetch = vi.spyOn(transects, 'fetchTransect')
      .mockImplementationOnce(() => new Promise(resolve => { late = resolve; }))
      .mockImplementation(() => new Promise(() => {}));
    draw('half');
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    draw('peek');
    expect(fetch.mock.calls[0]![2].signal?.aborted).toBe(true);
    draw('half');
    expect(fetch).toHaveBeenCalledTimes(2);
    late(waveTransectFixture(true));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.querySelector('.wave-svg')).toBeNull();
    draw('peek');
    draw('peek', 'h002');
    const changed = [{ lat: 46, lon: 7.8 }, { lat: 46, lon: 8.1 }];
    draw('peek', 'h003', changed);
    expect(fetch).toHaveBeenCalledTimes(2);
    draw('half', 'h003', changed);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2]![2]).toMatchObject({ frame: 'h003', points: changed });
  });

  it('aborts in-flight fetch on frame/route change and unmount, and clears stale data on failed reload with retry', async () => {
    const host = mount();
    const signals: AbortSignal[] = [];
    const build = pinnedBuild(true);
    const pts = [{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.05 }];
    const h1 = waveTransectFixture(true);
    const h2: TransectResponse = {
      ...waveTransectFixture(true),
      frame: { id: 'h002', validTime: '2026-06-01T14:00:00Z', intervalStart: '2026-06-01T13:00:00Z', intervalEnd: '2026-06-01T14:00:00Z' }
    };
    const build2: PinnedBuild = {
      ...build,
      manifest: {
        ...build.manifest,
        frames: [h1.frame, h2.frame]
      } as unknown as PinnedBuild['manifest']
    };

    let late!: (response: Response) => void;
    const scrub = vi.fn();
    let call = 0;
    const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
      if (init?.signal) signals.push(init.signal);
      call++;
      if (call === 1) return Promise.resolve(new Response(JSON.stringify(h1), { status: 200 }));
      if (call === 2) return new Promise<Response>(resolve => { late = resolve; });
      if (call === 3) return Promise.reject(new Error('network error'));
      return Promise.resolve(new Response(JSON.stringify(h2), { status: 200 }));
    });

    // 1) Initial load succeeds
    render(<WaveTransect build={build2} points={pts} frameId="h001" baseUrl="https://api.example.com" units="metric" theme="window" onScrub={scrub} fetchImpl={fetchImpl} />, host);
    await waitFor(() => expect(host.querySelector('svg.wave-svg')).not.toBeNull());

    const old = host.querySelector('svg.wave-svg')!;
    vi.spyOn(old, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 640, 216));
    const move = () => old.dispatchEvent(new PointerEvent('pointermove', { clientX: 110, clientY: 90 }));
    move();
    expect(scrub).toHaveBeenLastCalledWith(expect.any(Number));

    // 2) Switch to h002 (pending) then change route points -> pending h002 signal must abort
    render(<WaveTransect build={build2} points={pts} frameId="h002" baseUrl="https://api.example.com" units="metric" theme="window" onScrub={scrub} fetchImpl={fetchImpl} />, host);
    expect(host.querySelector('svg.wave-svg')).toBeNull();
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(scrub).toHaveBeenLastCalledWith(null);
    scrub.mockClear();
    move();
    expect(scrub).not.toHaveBeenCalled();
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[1]!.aborted).toBe(false);

    // 3) Trigger failing reload (call 3) -> aborts call 2, clears stale SVG, shows Retry button
    const pts2 = [{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.1 }];
    render(<WaveTransect build={build2} points={pts2} frameId="h002" baseUrl="https://api.example.com" units="metric" theme="window" onScrub={scrub} fetchImpl={fetchImpl} />, host);
    await waitFor(() => expect(signals[1]!.aborted).toBe(true));
    await waitFor(() => expect(host.querySelector('button[aria-label="Retry transect"]')).not.toBeNull());
    expect(host.querySelector('svg.wave-svg')).toBeNull();

    late(Response.json(h2));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.querySelector('svg.wave-svg')).toBeNull();

    // 4) Click Retry -> call 4 succeeds and renders new transect
    (host.querySelector('button[aria-label="Retry transect"]') as HTMLButtonElement).click();
    await waitFor(() => expect(host.querySelector('svg.wave-svg')).not.toBeNull());

    expect(host.querySelector('svg.wave-svg > text[y="13"]')!.textContent).toBe('Rotor');

    // 5) Unmount aborts active signal
    render(null, host);
    await waitFor(() => expect(signals[3]!.aborted).toBe(true));
  });

  it('offers retry when a transect never responds', async () => {
    const host = mount();
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}));
    vi.useFakeTimers();
    try {
      render(<WaveTransect build={pinnedBuild(true)} points={[{ lat: 46, lon: 7.8 }, { lat: 46, lon: 8.05 }]} frameId="h001"
        baseUrl="https://api.example.com" units="metric" theme="window" onScrub={vi.fn()} fetchImpl={fetchImpl} />, host);
      await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS);
      expect(fetchImpl.mock.calls[0]![1]!.signal!.aborted).toBe(true);
      expect(host.querySelector('button[aria-label="Retry transect"]')).not.toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('splits terrain silhouette into contiguous subpaths across outside-domain gaps', async () => {
    const host = mount();
    const gapped = waveTransectFixture(true);
    const cols = gapped.columns.map((c, i) => i >= 20 && i <= 25 ? { ...c, status: 'outside-domain' as const, terrainM: null, z: [], theta: [], w: [], rh: [], uAlong: [], vCross: [] } : c);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ ...gapped, columns: cols }), { status: 200 }));
    render(<WaveTransect build={pinnedBuild(true)} points={[{ lat: 46.0, lon: 7.8 }, { lat: 46.0, lon: 8.05 }]} frameId="h001" baseUrl="https://api.example.com" units="metric" theme="paper" onScrub={vi.fn()} fetchImpl={fetchImpl} />, host);
    await waitFor(() => expect(host.querySelector('[data-wave-terrain]')).not.toBeNull());
    const d = host.querySelector('[data-wave-terrain]')!.getAttribute('d') ?? '';
    expect(d.match(/M/g)?.length).toBe(2);
  });
});
