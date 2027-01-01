// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { options, render, type VNode } from 'preact';
import { act } from 'preact/test-utils';
import { starHour } from '~tests/hour-fixture';
import { assessHour, type PointCardValues, type PointSeries } from '@av/client';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { PreviewCommands } from '../../app/preview-commands';
import { createStartup } from '../../app/startup';
import { HourLoupe } from '../../shell/hour-loupe';
import { App } from '../../shell/app';
import { createPreviewStore } from '../../stores/app-store';
import { PointCard } from './point-card';
import { buildAmbientHorizonSeries, buildPointWindRibbonSeries, resolvePointWindRibbonView } from './point-wind-model';
import { PointWindRibbon } from './point-wind-ribbon';

function makeHourlyWorld(reverseTop = false) {
  const frames = [14, 15, 16, 17, 18, 19].map(h => ({
    id: `f${String(h).padStart(3, '0')}`,
    validTime: `2026-07-15T${String(h).padStart(2, '0')}:00:00.000Z`,
    intervalStart: `2026-07-15T${String(h - 1).padStart(2, '0')}:00:00.000Z`,
    intervalEnd: `2026-07-15T${String(h).padStart(2, '0')}:00:00.000Z`
  }));
  const build = fixtureBuild({
    cycle: '2026-07-15T12:00:00.000Z',
    createdAt: '2026-07-15T12:00:01.000Z',
    expiresAt: '2026-07-17T12:00:01.000Z',
    frames
  });
  const cell = (value: number) => ({ value, status: 'valid' as const, support: 0, interpolated: true, surfaceId: 'gfs-native' });
  const series: PointSeries = {
    layers: [],
    siteTerrain: {
      status: 'valid',
      elevationM: 400,
      interpolated: true,
      surfaceId: 'gfs-fine',
      surface: 'DSM',
      verticalDatum: 'EGM2008'
    },
    frames: frames.map((f, idx) => {
      // v < 0 = North wind (fromDeg = 0), blowing South!
      const layers: Record<string, ReturnType<typeof cell>> = {
        'wind-10m-u': cell(0),
        'precip-rate': cell(idx === 3 ? 1 : 0),
        'cloud-cover-total': cell(idx === 2 ? 45 : 0),
        'storm-level': cell(idx === 4 ? 1 : 0),
        'wind-10m-v': cell(-(4 + idx)),
        'wind-gust-10m': cell(7 + idx),
        'usable-lift-agl': cell(1100),
        'usable-lift-msl': cell(1500)
      };
      return {
        ...f,
        layers,
        profile: {
          status: 'valid',
          modelTerrainM: 400,
          surfacePressureHpa: 965,
          levels: [
            { pressureHpa: 925, heightM: 650, temperatureC: 16, dewPointC: 6, uWindMps: 0, vWindMps: -(6 + idx), omegaPaS: null },
            { pressureHpa: 850, heightM: 1150, temperatureC: 11, dewPointC: 3, uWindMps: 0, vWindMps: -(8 + idx), omegaPaS: null },
            { pressureHpa: 780, heightM: 1900, temperatureC: 5, dewPointC: -2, uWindMps: 0, vWindMps: reverseTop ? 10 : -(10 + idx), omegaPaS: null }
          ]
        }
      };
    })
  };

  const store = createPreviewStore(createStartup('', null, false).initial);
  const selected = frames[2]!;
  store.writer.forecast({
    build,
    selectedFrame: selected.id,
    timeZone: 'America/Denver',
    mapReady: true
  });
  store.writer.intent({
    units: 'imperial',
    reference: 'agl',
    windHeight: 750,
    windVisible: true,
    windStyle: 'hybrid',
    windPaused: false
  });
  const card: PointCardValues = {
    windMps: 6,
    windFromDeg: 0,
    gustMps: 9,
    launchGustKmh: 32.4,
    gustWindowH: 1,
    liftMslM: 1500,
    liftAglM: 1100,
    cloudBase: false,
    noLift: false,
    climbMps: 2.1,
    sheared: false,
    modelGroundM: 400,
    stars: null
  };
  store.writer.point({
    open: true,
    expanded: false,
    windOpen: false,
    at: { lat: 40, lon: -105 },
    location: 'Lookout',
    elevationM: 400,
    validMs: Date.parse(selected.validTime),
    card,
    series,
    seriesBuild: build
  });

  const commands = {
    setWind: vi.fn((next: { height: 'surface' | 'lift' | number }) => store.writer.intent({ windHeight: next.height })),
    selectFrameId: vi.fn((id: string, _mode?: 'none' | 'push' | 'replace') => {
      const f = frames.find(item => item.id === id);
      if (f) {
        store.writer.forecast({ selectedFrame: f.id });
        store.writer.point({ validMs: Date.parse(f.validTime) });
      }
    }),
    togglePointWind: vi.fn((open?: boolean) => {
      store.writer.point({ windOpen: open ?? !store.view.point.value.windOpen });
    }),
    pointAction: vi.fn(),
    collapsePoint: vi.fn(),
    closePoint: vi.fn(),
    selectReference: vi.fn(),
    toggleSaved: vi.fn(),
    retryPacks: vi.fn(),
    renameSaved: vi.fn(),
    revealPoint: vi.fn(),
    copyPointCoords: vi.fn(),
    openSite: vi.fn(),
    togglePacks: vi.fn(),
    hint: vi.fn(),
    pointElsewhere: () => null
  };

  return { store, commands, as: commands as unknown as PreviewCommands, frames };
}

let host: HTMLElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  render(null, host);
  host.remove();
});

const pointer = (target: Element, type: string, init: PointerEventInit) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', pointerId: 1, isPrimary: true, buttons: 1, ...init }));

describe('PointCard + PointWindRibbon', () => {
  it('keeps 750 m AGL hourly speeds steady when scrubbing across hours even if point.card.aloft differs', () => {
    const w = makeHourlyWorld();
    const series = w.store.view.point.value.series!;
    const ridgeFrames = series.frames.map(frame => ({
      ...frame,
      profile: {
        ...frame.profile!,
        modelTerrainM: 655,
        levels: [
          { pressureHpa: 925, heightM: 900, temperatureC: 16, dewPointC: 6, uWindMps: 0, vWindMps: -8, omegaPaS: null },
          { pressureHpa: 850, heightM: 1525, temperatureC: 11, dewPointC: 3, uWindMps: 0, vWindMps: -(36.85 / 3.6), omegaPaS: null },
          { pressureHpa: 780, heightM: 2100, temperatureC: 5, dewPointC: -2, uWindMps: 0, vWindMps: -13, omegaPaS: null }
        ]
      }
    }));
    w.store.writer.intent({ units: 'metric', reference: 'agl', windHeight: 750 });
    w.store.writer.point({
      expanded: true,
      elevationM: 775,
      series: { ...series, frames: ridgeFrames },
      card: { ...w.store.view.point.value.card!, aloft: { mps: 35.2 / 3.6, fromDeg: 0 } }
    });
    const skyTexts = () => [...host.querySelectorAll('.pw-sky .pw-val')].map(el => el.textContent);
    for (const f of w.frames) {
      w.commands.selectFrameId(f.id, 'none');
      render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={vi.fn()} quick />, host);
      expect(skyTexts()).toEqual(Array(w.frames.length).fill('37'));
    }
  });

  it('keeps the wind preview and ribbon lee warning together as terrain changes under a saved launch', () => {
    const w = makeHourlyWorld(true);
    w.store.writer.point({ site: { lat: 40, lon: -105, altitude: 400, wind: 2 } });
    for (const elevationM of [400, 1150, 400]) {
      w.store.writer.point({ elevationM });
      render(<>
        <PointCard view={w.store.view} commands={w.commands} ribbonMounted />
        <PointWindRibbon view={w.store.view} commands={w.commands} onClose={vi.fn()} />
      </>, host);
      const lee = elevationM === 1150;
      expect(host.querySelector('.pw-val[data-row="sfc"]')!.hasAttribute('data-hazard')).toBe(lee);
      expect(host.querySelector('#point-ambient-sfc stop')!.getAttribute('stop-color') === 'var(--av-hazard)').toBe(lee);
    }
  });

  it('keeps the launch above model ground when site terrain and the map DEM are missing', () => {
    const w = makeHourlyWorld(true);
    const series = w.store.view.point.value.series!;
    const frames = series.frames.map(frame => {
      const profile = frame.profile!;
      const levels = profile.levels.map(level => level.heightM === 1900 ? { ...level, heightM: 1650 } : level);
      return { ...frame, profile: { ...profile, modelTerrainM: 500, levels } };
    });
    w.store.writer.intent({ reference: 'msl', windHeight: 750 });
    w.store.writer.point({
      site: { lat: 40, lon: -105, altitude: 900, wind: 2 }, elevationM: 500,
      series: { ...series, siteTerrain: null, frames }
    });
    for (const elevationModel of [true, false, true]) {
      w.store.writer.point({ elevationModel });
      render(<>
        <PointCard view={w.store.view} commands={w.commands} ribbonMounted />
        <PointWindRibbon view={w.store.view} commands={w.commands} onClose={vi.fn()} />
      </>, host);
      expect(host.querySelector('.pw-sky .pw-val')!.getAttribute('data-status')).toBe(elevationModel ? 'below-terrain' : 'valid');
      expect(host.querySelector('[data-wind-rung="750"]')!.hasAttribute('data-below')).toBe(elevationModel);
      expect(host.querySelector('.pw-val[data-row="sfc"]')!.hasAttribute('data-hazard')).toBe(elevationModel);
      expect(host.querySelector('#point-ambient-sfc stop')!.getAttribute('stop-color') === 'var(--av-hazard)').toBe(elevationModel);
    }
  });

  it('adds a warning only below 5 km at the selected hour and keeps the distance inside the chip', () => {
    const w = makeHourlyWorld(), point = w.store.view.point.value, series = point.series!;
    const sample = starHour(4, 'climb', 0, { 'wind-gust-10m': 4, 'precip-rate': 0, 'cape-jkg': 10, 'storm-level': 0 });
    const stars = { ...assessHour(sample, null), text: '4★ · Climb', windChecks: 'read' as const, hazardInputs: 'read' as const };
    const frames = series.frames.map((frame, i) => {
      const value = [800, 10_000, 0, 1_500, 5_000, null][i]!;
      return { ...frame, layers: { ...frame.layers, visibility: {
        value, status: value === null ? 'unavailable' as const : 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native'
      } } };
    });
    const read = (index: number) => {
      w.store.writer.point({ validMs: Date.parse(frames[index]!.validTime) });
      render(<PointCard view={w.store.view} commands={w.commands} />, host);
      return host.querySelector<HTMLButtonElement>('button.point-hazard');
    };
    w.store.writer.point({ card: { ...point.card!, stars } });
    expect(read(0)).toBeNull();
    w.store.writer.point({ series: { ...series, frames } });
    const chip = read(0)!;
    expect(chip.hasAttribute('data-caution')).toBe(true);
    expect(chip.title).toBe('Surface visibility 0.4 mi');
    expect(chip.getAttribute('aria-label')).toBe(chip.title);
    expect(host.querySelector('.point-sky svg')?.getAttribute('aria-label')).toBe('Clear sky');
    expect(host.querySelector('.point-stars')?.textContent).toBe('4★');
    expect(host.textContent).not.toContain('0.4 mi');
    host.querySelector<HTMLElement>('.point-stars')!.click();
    expect(w.commands.hint).toHaveBeenCalledWith(stars.text);
    act(() => chip.click());
    expect(host.querySelector('#point-cue')?.textContent).toContain(chip.title);
    expect(read(4)).toBeNull();
    expect(host.querySelector('#point-cue')).toBeNull();
    expect(read(2)?.title).toBe('Surface visibility < 0.1 mi');
    w.store.writer.intent({ units: 'metric' });
    expect(read(1)).toBeNull();
    expect(read(3)?.title).toBe('Surface visibility 1.5 km');
    expect(read(5)).toBeNull();
    w.store.writer.forecast({ expired: true });
    expect(read(0)).toBeNull();
    w.store.writer.forecast({ expired: false, pendingModel: 'rrfs' });
    expect(read(0)).toBeNull();
    w.store.writer.forecast({ pendingModel: null });
    w.store.writer.point({ seriesBuild: fixtureBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000001' }) });
    expect(read(0)).toBeNull();
  });

  it('keeps storms first and uses the same warning control for a native low visibility reading, even without lift', () => {
    const w = makeHourlyWorld(), point = w.store.view.point.value, series = point.series!;
    const sample = starHour('hazard', 'storm', 0, { 'wind-gust-10m': 4, 'precip-rate': 0, 'cape-jkg': 10, 'storm-level': 3 });
    const stars = { ...assessHour(sample, null), boundaryIncomplete: true, text: 'Thunderstorm' };
    w.store.writer.intent({ units: 'metric' });
    const read = (value: number, interpolated = false) => {
      const visibility = { value, status: 'valid' as const, support: 0, interpolated, surfaceId: 'gfs-native' };
      const frames = series.frames.map(f => ({ ...f, layers: { ...f.layers, visibility } }));
      w.store.writer.point({ series: { ...series, frames }, card: { ...point.card!, noLift: true, stars } });
      render(<PointCard view={w.store.view} commands={w.commands} />, host);
      const chips = host.querySelectorAll<HTMLButtonElement>('button.point-hazard');
      expect(chips).toHaveLength(1);
      expect(chips[0]!.hasAttribute('data-hazard')).toBe(true);
      expect(chips[0]!.hasAttribute('data-caution')).toBe(false);
      return chips[0]!.title;
    };
    const storm = read(5_000);
    const edge = host.querySelector<HTMLElement>('.point-edge')!;
    expect(edge.textContent).toBe('');
    expect(edge.title).toBe('Grid edge · < 15 km');
    expect(edge.getAttribute('aria-label')).toBe(edge.title);
    expect(storm).toMatch(/storm/i);
    expect(read(-1)).toBe(storm);
    expect(read(39, true)).toBe(storm);
    expect(read(4_999)).toBe(storm + ' · Surface visibility 4.5 km');
    expect(read(39)).toBe(storm + ' · Surface visibility < 100 m');
    expect(host.querySelector('.point-sky svg')?.getAttribute('aria-label')).toBe('Thunderstorm');
  });

  it('shows the informational visibility chip across the full boundary table in metric and imperial', () => {
    const w = makeHourlyWorld(), point = w.store.view.point.value, series = point.series!;
    const sample = starHour(4, 'climb', 0, { 'wind-gust-10m': 4, 'precip-rate': 0, 'cape-jkg': 10, 'storm-level': 0 });
    const stars = { ...assessHour(sample, null), text: '4★ · Climb', windChecks: 'read' as const, hazardInputs: 'read' as const };
    w.store.writer.point({ card: { ...point.card!, stars } });
    const table: readonly (readonly [metres: number | null, metric: string | null, imperial: string | null])[] = [
      [0, 'Surface visibility < 100 m', 'Surface visibility < 0.1 mi'],
      [1480, 'Surface visibility 1 km', 'Surface visibility 0.9 mi'],
      [1486, 'Surface visibility 1 km', 'Surface visibility 0.9 mi'],
      [1499, 'Surface visibility 1 km', 'Surface visibility 0.9 mi'],
      [1500, 'Surface visibility 1.5 km', 'Surface visibility 0.9 mi'],
      [4951, 'Surface visibility 4.5 km', 'Surface visibility 3 mi'],
      [4999, 'Surface visibility 4.5 km', 'Surface visibility 3 mi'],
      [5000, null, null],
      [null, null, null]
    ];
    for (const [metres, metricExpected, imperialExpected] of table) {
      const visibility = { value: metres, status: metres === null ? 'unavailable' as const : 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' };
      const frames = series.frames.map(f => ({ ...f, layers: { ...f.layers, visibility } }));
      w.store.writer.point({ series: { ...series, frames } });
      for (const [units, expected] of [['metric', metricExpected], ['imperial', imperialExpected]] as const) {
        w.store.writer.intent({ units });
        render(<PointCard view={w.store.view} commands={w.commands} />, host);
        const chip = host.querySelector<HTMLButtonElement>('button.point-hazard');
        expect(chip?.title ?? null, `${units} ${metres}`).toBe(expected);
        if (chip) expect(chip.hasAttribute('data-caution'), `${units} ${metres}`).toBe(true);
      }
    }
  });

  it('aligns sky, wind and speech with the point hour even when the map holds another hour', () => {
    const w = makeHourlyWorld();
    const show = () => render(<>
      <PointCard view={w.store.view} commands={w.commands} ribbonMounted ribbonLoading={false} />
      <PointWindRibbon view={w.store.view} commands={w.commands} onClose={vi.fn()} />
    </>, host);
    show();
    expect([...host.querySelectorAll('.pw-weather svg')].map(el => el.getAttribute('aria-label')))
      .toEqual(['Clear sky', 'Clear sky', 'Partly cloudy', 'Rain showers', 'Dry lightning', 'Clear sky']);
    for (const [i, sky] of [[2, 'Partly cloudy'], [3, 'Rain showers'], [4, 'Dry lightning']] as const) {
      w.store.writer.point({ validMs: Date.parse(w.frames[i]!.validTime) });
      show();
      expect(host.querySelector('.point-sky svg')?.getAttribute('aria-label')).toBe(sky);
      expect(host.querySelector('.pw-weather [data-selected] svg')?.getAttribute('aria-label')).toBe(sky);
      expect(host.querySelector('.pw-track')?.getAttribute('aria-valuetext')).toContain(sky);
    }
    const cols = host.querySelector<HTMLElement>('.pw-grid .pw-cols')!;
    cols.getBoundingClientRect = () => new DOMRect(0, 0, 300, 80);
    const icon = host.querySelectorAll('.pw-weather svg')[2]!;
    pointer(icon, 'pointerdown', { clientX: 125 });
    pointer(icon, 'pointerup', { clientX: 125, buttons: 0 });
    expect(w.commands.selectFrameId).toHaveBeenLastCalledWith('f016', 'replace');

    w.store.writer.point({ validMs: Date.parse('2026-07-15T18:15Z') });
    show();
    expect(host.querySelector('.point-sky svg')?.getAttribute('aria-label')).toBe('Weather unavailable');
    expect(host.querySelector('.pw-weather [data-selected]')).toBeNull();
  });

  it('shows the point time and moon on the clock and clears the preview on a chart press', () => {
    const w = makeHourlyWorld();
    const series = w.store.view.point.value.series!;
    const night = { ...series.frames[0]!, id: 'night', validTime: '2026-07-15T08:00:00.000Z' };
    w.store.writer.point({ validMs: Date.parse(night.validTime), series: { ...series, frames: [night, ...series.frames] } });
    act(() => render(<><div id="clock"><div class="ck-tape" /></div><div class="av-windgram-host" /><HourLoupe view={w.store.view} /></>, host));
    const tape = host.querySelector('.ck-tape')!;
    act(() => { pointer(tape, 'pointerdown', {}); });
    expect(host.querySelector('.hour-loupe-time')?.textContent).toContain('02:00');
    expect(host.querySelector('.hour-loupe-sky [aria-label="Clear sky"] path')).not.toBeNull();
    expect(host.querySelector('.hour-loupe-sky circle')).toBeNull();
    act(() => { pointer(tape, 'pointerup', { buttons: 0 }); });
    act(() => { pointer(host.querySelector('.av-windgram-host')!, 'pointerdown', {}); });
    expect(host.querySelector('.hour-loupe')).toBeNull();
  });

  it('opens hourly wind on mouse hover, not when a chart drag releases over its button', () => {
    const w = makeHourlyWorld();
    w.store.writer.point({ expanded: true });
    act(() => render(<App view={w.store.view} commands={w.as} />, host));
    const button = host.querySelector('.sh-quick-btn[aria-label="Hourly wind"]')!;
    vi.useFakeTimers();
    try {
      const move = (type: string, buttons: number) => act(() => {
        pointer(button, type, { pointerType: 'mouse', buttons });
        vi.runOnlyPendingTimers();
      });
      move('pointerenter', 0);
      move('pointermove', 1);
      expect(button.getAttribute('aria-pressed')).toBe('false');
      move('pointermove', 0);
      expect(button.getAttribute('aria-pressed')).toBe('true');
    } finally {
      vi.useRealTimers();
    }
  });

  it('links the preview to the rose only while day wind can open', () => {
    const w = makeHourlyWorld();
    const card = () => render(<PointCard view={w.store.view} commands={w.commands} />, host);
    const preview = () => host.querySelector<HTMLLabelElement>('.point-ambient')!;
    card();
    expect(preview().control).toBe(host.querySelector('.point-rose-btn'));
    w.store.writer.point({ windOpen: true });
    card();
    expect(preview().control).toBeNull();
    w.store.writer.point({ windOpen: false });
    w.store.writer.forecast({ expired: true });
    card();
    expect(preview().control).toBeNull();
  });

  it('identifies the ground dial while the map shows wind at another height', () => {
    const w = makeHourlyWorld();
    for (const height of ['surface', 500, 'lift', 'surface'] as const) {
      w.store.writer.intent({ windHeight: height });
      render(<PointCard view={w.store.view} commands={w.commands} />, host);
      const rose = host.querySelector('.point-rose-btn')!;
      expect(rose.textContent?.includes('SFC')).toBe(height !== 'surface');
      expect(rose.getAttribute('aria-label')).toBe(
        (height === 'surface' ? '' : 'SFC (surface) · ') + 'Wind from the north, 13 mph, gusts 21 (1h max). Day wind'
      );
    }
  });

  it('renders Sky Strip above wave at 2.5k ft, non-interactive ellipsis header, and locks Surface Wind over Surface Gust rows', () => {
    const w = makeHourlyWorld();
    render(<PointCard view={w.store.view} commands={w.commands} ribbonMounted={false} ribbonLoading={true} />, host);

    expect(host.querySelector('.point-ambient-svg')).not.toBeNull();
    const loadingBtn = host.querySelector<HTMLButtonElement>('.point-rose-btn')!;
    // While lazy chunk loads, aria-expanded stays false and aria-busy is true (no dangling aria-controls!)
    expect(loadingBtn.getAttribute('aria-expanded')).toBe('false');
    expect(loadingBtn.getAttribute('aria-busy')).toBe('true');
    expect(loadingBtn.getAttribute('aria-controls')).toBeNull();

    loadingBtn.click();
    expect(w.commands.togglePointWind).toHaveBeenCalledOnce();

    render(
      <>
        <PointCard view={w.store.view} commands={w.commands} ribbonMounted={true} ribbonLoading={false} />
        <PointWindRibbon view={w.store.view} commands={w.commands} onClose={() => w.commands.togglePointWind(false)} />
      </>,
      host
    );

    const expandedBtn = host.querySelector<HTMLButtonElement>('.point-rose-btn')!;
    expect(expandedBtn.textContent).toContain('SFC');
    expect(expandedBtn.getAttribute('aria-expanded')).toBe('true');
    expect(expandedBtn.getAttribute('aria-busy')).toBeNull();
    expect(expandedBtn.getAttribute('aria-controls')).toBe('point-wind-ribbon');

    // Ribbon opens at configured 750 m (2.5k ft) with Sky Strip above wave and locked Wind/Gust rows below
    expect(host.querySelector('.pw-rung[aria-pressed="true"]')?.textContent).toBe('2.5k');
    expect(host.querySelector('.pw-sky')).not.toBeNull();
    for (const [height, label, meaning] of [['lift', 'TOL', 'Wind at top of lift'], ['surface', 'SFC', 'Wind at the surface']]) {
      const end = host.querySelector<HTMLButtonElement>(`[data-wind-rung="${height}"]`)!;
      expect(end.textContent).toBe(label);
      expect(end.title).toBe(meaning);
      expect(end.getAttribute('aria-label')).toBe(`${label} · ${meaning}`);
    }
    const sfcValsBefore = [...host.querySelectorAll('.pw-val[data-row="sfc"]')].map(el => el.textContent);
    const gustValsBefore = [...host.querySelectorAll('.pw-val[data-row="gust"]')].map(el => el.textContent);
    expect(sfcValsBefore).toHaveLength(6);
    expect(gustValsBefore.every((g, i) => Number(g) > Number(sfcValsBefore[i]))).toBe(true);

    // Non-interactive .pw-meta header carries altitude datum + units + gust support without stealing morning Sky Strip taps
    const meta = host.querySelector<HTMLElement>('.pw-meta')!;
    expect(meta.getAttribute('aria-hidden')).toBe('true');
    expect(meta.textContent).toContain('2,500 ft AGL');
    expect(meta.querySelector('button')).toBeNull();

    // HTML span titles wrap both bottom lead glyphs for browser hover tooltips
    const leadTitles = [...host.querySelectorAll('.pw-grid .pw-lead > span[title]')].map(el => el.getAttribute('title'));
    expect(leadTitles).toEqual(['Surface wind', 'Surface gusts']);

    // Verify North wind (fromDeg = 0) renders a North-pointing base SVG path rotated 180deg (pointing South/down)
    const arrow = host.querySelector<SVGSVGElement>('.pw-grid .pw-arrow')!;
    expect(arrow.getAttribute('style')).toContain('--r: 180.0deg');
    expect(arrow.querySelector('path')?.getAttribute('d')).toMatch(/^M8 13\.8V3\.6/);

    // Switching to SFC hides Sky Strip while keeping the exact same Surface Wind / Surface Gust bottom rows!
    host.querySelector<HTMLButtonElement>('.pw-rung[data-wind-rung="surface"]')!.click();
    expect(w.commands.setWind).toHaveBeenCalledWith({
      style: 'hybrid',
      visible: true,
      paused: false,
      height: 'surface'
    });
    render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={() => w.commands.togglePointWind(false)} />, host);
    expect(host.querySelector('.pw-sky')).toBeNull();
    expect([...host.querySelectorAll('.pw-val[data-row="sfc"]')].map(el => el.textContent)).toEqual(sfcValsBefore);
    expect([...host.querySelectorAll('.pw-val[data-row="gust"]')].map(el => el.textContent)).toEqual(gustValsBefore);
  });

  it('keeps both AGL choices until a new height, reference or ribbon replaces them', () => {
    const w = makeHourlyWorld();
    const draw = () => render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host);
    const pair = () => [...host.querySelectorAll<HTMLElement>('.pw-rung')].map(e => e.dataset.windRung).slice(1, 3);
    w.store.writer.intent({ windHeight: 500 });
    draw();
    for (const height of [250, 500, 'surface', 'lift', 250] as const) {
      host.querySelector<HTMLButtonElement>(`[data-wind-rung="${height}"]`)!.click();
      draw();
      expect(pair()).toEqual(['500', '250']);
      expect(host.querySelector<HTMLElement>('.pw-rung[aria-pressed="true"]')!.dataset.windRung).toBe(String(height));
    }
    w.store.writer.intent({ windHeight: 1000, units: 'metric' });
    draw();
    expect(pair()).toEqual(['1000', '250']);
    w.store.writer.intent({ reference: 'msl', windHeight: 750 });
    draw();
    expect(pair()).not.toContain('250');
    w.store.writer.intent({ reference: 'agl', windHeight: 250 });
    draw();
    expect(pair()).toEqual(['750', '250']);
    w.store.writer.intent({ windHeight: 500 });
    draw();
    host.querySelector<HTMLButtonElement>('[data-wind-rung="250"]')!.click();
    render(null, host);
    draw();
    expect(pair()).toEqual(['750', '250']);
  });

  function mountScrubber() {
    const w = makeHourlyWorld();
    render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host);
    const slider = host.querySelector<HTMLElement>('.pw-track')!;
    slider.querySelector('.pw-grid .pw-cols')!.getBoundingClientRect = () => new DOMRect(0, 0, 300, 80);
    return { slider, commands: w.commands };
  }

  it('reserves room for minutes and realigns a partial scroll to a whole wind column', () => {
    const w = makeHourlyWorld();
    const draw = () => render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host);
    w.store.writer.forecast({ timeZone: 'America/St_Johns' });
    draw();
    const track = host.querySelector<HTMLElement>('.pw-track')!;
    expect(track.querySelector('[data-selected] .pw-hr')!.textContent).toBe('13:30');
    expect(track.style.getPropertyValue('--step')).toBe('6ch');
    Object.defineProperties(track, { scrollWidth: { value: 300 }, clientWidth: { value: 200 } });
    track.getBoundingClientRect = () => new DOMRect(0, 0, 200, 80);
    track.scrollLeft = 55;
    track.querySelectorAll('.pw-grid .pw-col').forEach((col, i) => {
      col.getBoundingClientRect = () => new DOMRect(i * 50 - track.scrollLeft, 0, 50, 80);
    });
    w.commands.selectFrameId('f017');
    draw();
    expect(track.scrollLeft).toBe(50);
  });

  it('keeps a finger drag through child capture loss, reverses, and commits only the final hour', () => {
    const { slider, commands } = mountScrubber();
    const icon = slider.querySelector('.pw-weather svg')!;
    pointer(icon, 'pointerdown', { clientX: 25 });
    pointer(icon, 'pointermove', { clientX: 75 });
    pointer(icon, 'lostpointercapture', { clientX: 75 });
    pointer(slider, 'pointermove', { clientX: 275 });
    pointer(slider, 'pointermove', { clientX: 175 });
    expect(commands.selectFrameId.mock.calls).toEqual([['f015', 'none'], ['f019', 'none'], ['f017', 'none']]);
    commands.selectFrameId.mockClear();
    pointer(slider, 'pointerup', { clientX: 175, buttons: 0 });
    pointer(slider, 'lostpointercapture', { clientX: 175 });
    expect(commands.selectFrameId).toHaveBeenCalledExactlyOnceWith('f017', 'replace');
  });

  it('scrubs in a scrolled ribbon without selecting a hidden hour beyond its edge', () => {
    const { slider, commands } = mountScrubber();
    Object.defineProperties(slider, { scrollWidth: { value: 300 }, clientWidth: { value: 150 } });
    slider.getBoundingClientRect = () => new DOMRect(75, 0, 150, 80);
    slider.querySelector('.pw-grid .pw-cols')!.getBoundingClientRect = () => new DOMRect(-25, 0, 300, 80);
    pointer(slider, 'pointerdown', { clientX: 100 });
    pointer(slider, 'pointermove', { clientX: 280 });
    pointer(slider, 'pointermove', { clientX: 15 });
    pointer(slider, 'pointerup', { clientX: 15, buttons: 0 });
    expect(commands.selectFrameId.mock.calls).toEqual([['f018', 'none'], ['f016', 'none'], ['f016', 'replace']]);
  });

  it('accepts a new drag after a failed capture and settles once when the track loses it', () => {
    const { slider, commands } = mountScrubber();
    vi.spyOn(slider, 'setPointerCapture').mockImplementationOnce(() => { throw new DOMException('Inactive pointer'); });
    pointer(slider, 'pointerdown', { clientX: 25, pointerId: 2 });
    pointer(slider, 'pointerdown', { clientX: 25 });
    pointer(slider, 'pointermove', { clientX: 275 });
    pointer(slider, 'lostpointercapture', { clientX: 275 });
    pointer(slider, 'pointerup', { clientX: 125, buttons: 0 });
    expect(commands.selectFrameId.mock.calls).toEqual([['f019', 'none'], ['f019', 'replace']]);
  });

  it('scrubs smoothly with history "none" during drag and commits "replace" once on pointer release', () => {
    const w = makeHourlyWorld();
    w.store.writer.point({ windOpen: true });
    render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={() => w.commands.togglePointWind(false)} />, host);

    const slider = host.querySelector<HTMLElement>('.pw-track[role="slider"]')!;
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(w.commands.selectFrameId).toHaveBeenLastCalledWith('f017', 'replace');

    render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={() => w.commands.togglePointWind(false)} />, host);
    const cols = host.querySelector<HTMLElement>('.pw-grid .pw-cols')!;
    cols.getBoundingClientRect = () => ({ left: 100, right: 400, top: 0, bottom: 80, width: 300, height: 80, x: 100, y: 0, toJSON: () => ({}) });
    const blurSpy = vi.spyOn(slider, 'blur');

    w.commands.selectFrameId.mockClear();
    pointer(slider, 'pointerdown', { clientX: 120, pointerType: 'mouse' });
    expect(slider.hasPointerCapture(1)).toBe(true);
    pointer(slider, 'pointermove', { clientX: 122, pointerType: 'mouse' });
    expect(w.commands.selectFrameId).not.toHaveBeenCalled();

    pointer(slider, 'pointermove', { clientX: 132, pointerType: 'mouse' });
    pointer(slider, 'pointermove', { clientX: 375, pointerType: 'mouse' });
    expect(w.commands.selectFrameId.mock.calls).toEqual([['f014', 'none'], ['f019', 'none']]);

    w.commands.selectFrameId.mockClear();
    pointer(slider, 'pointerup', { clientX: 375, pointerType: 'mouse', buttons: 0 });
    expect(w.commands.selectFrameId).toHaveBeenCalledExactlyOnceWith('f019', 'replace');
    expect(blurSpy).toHaveBeenCalledOnce();

    // When selected map hour sits before the 06..21 window (02:00 local = 08:00 UTC), ArrowRight enters cells[0] and ArrowLeft stays put
    w.commands.selectFrameId.mockClear();
    w.store.writer.forecast({ selectedFrame: 'night-early' });
    w.store.writer.point({ validMs: Date.parse('2026-07-15T08:00:00.000Z') });
    render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={() => w.commands.togglePointWind(false)} />, host);
    expect(slider.getAttribute('aria-valuetext')).toBe('02:00');
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(w.commands.selectFrameId).not.toHaveBeenCalled();
    slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(w.commands.selectFrameId).toHaveBeenLastCalledWith('f014', 'replace');
  });

  it('pulls down to close a failed point or fold the open wind ribbon on a phone', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width') }));
    try {
      const w = makeHourlyWorld();
      w.store.writer.point({ failed: true, windOpen: true });
      act(() => render(<App view={w.store.view} commands={w.as} />, host));
      await vi.dynamicImportSettled();

      expect(host.querySelector('.point-rose-btn')).toBeNull();
      const grip = host.querySelector('.sh-place .sh-grip')!;
      const pullDown = () => {
        pointer(grip, 'pointerdown', { clientY: 500 });
        pointer(grip, 'pointermove', { clientY: 596 });
        pointer(grip, 'pointerup', { clientY: 596, buttons: 0 });
        // Consume the trailing capture click-suppressor attached to document by sheet-drag.
        grip.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      };
      pullDown();
      expect(w.commands.closePoint).toHaveBeenCalledOnce();
      expect(w.commands.togglePointWind).not.toHaveBeenCalled();

      w.commands.closePoint.mockClear();
      w.store.writer.point({ failed: false, windOpen: true });
      render(<App view={w.store.view} commands={w.as} />, host);
      await vi.waitFor(() => expect(host.querySelector('#point-wind-ribbon')).not.toBeNull());

      pullDown();
      expect(w.commands.togglePointWind).toHaveBeenCalledExactlyOnceWith(false);
      expect(w.commands.closePoint).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves >= 60 km/h skyHazard, 31 km/h yellow gust swatch, and non-lee spoken text on the selected 750 m AGL hour (#1022)', () => {
    const w = makeHourlyWorld();
    const series = w.store.view.point.value.series!, build = w.store.view.point.value.seriesBuild!;
    const f16 = series.frames.find(f => f.id === 'f016')!;
    f16.layers['wind-gust-10m'] = { value: 31 / 3.6, status: 'valid', support: 0, interpolated: true, surfaceId: 'gfs-native' };
    f16.profile!.levels[1] = { ...f16.profile!.levels[1]!, uWindMps: 0, vWindMps: -17.5 };
    const base = buildPointWindRibbonSeries({
      series, build, dayKey: '2026-07-15', timeZone: 'America/Denver',
      windHeight: 750, reference: 'agl', units: 'metric', site: { altitude: 400, wind: 0b00000001 }
    })!;
    const view = resolvePointWindRibbonView(base, {
      selectedFrameId: 'f016', selectedMs: Date.parse(f16.validTime)
    })!;
    const sel = view.cells[view.selectedIndex]!;
    expect(sel.skyLee).toBe(false);
    expect(sel.skyHazard).toBe(true);
    expect(sel.skySwatch?.bg).toBe('var(--av-hazard-fill)');
    expect(sel.gustSwatch?.bg).toBe('#fde047');

    const horizon = buildAmbientHorizonSeries({
      series, build, dayKey: '2026-07-15', timeZone: 'America/Denver', site: { altitude: 400, wind: 0b00000001 }
    })!;
    expect(horizon.gustStops[2]?.color).toBe('#eab308');

    w.store.writer.intent({ units: 'metric', windHeight: 750, reference: 'agl' });
    w.store.writer.point({ series });
    render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host);
    const spoken = host.querySelector('.pw-track[role="slider"]')?.getAttribute('aria-valuetext') ?? '';
    expect(spoken).toContain('strong wind aloft');
    expect(spoken).not.toContain(', lee');
  });

  it('does not re-render when unrelated forecast.mapCenter or intent.opacity fields change', () => {
    const w = makeHourlyWorld();
    let renders = 0;
    const opts = options as unknown as { __r?: (vnode: VNode) => void };
    const prev = opts.__r;
    opts.__r = (vnode: VNode) => {
      if (vnode.type === PointWindRibbon) renders++;
      prev?.(vnode);
    };
    try {
      act(() => render(<PointWindRibbon view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host));
      expect(renders).toBe(1);

      renders = 0;
      act(() => {
        w.store.writer.forecast({ mapCenter: { lat: 46.5, lng: 7.5 } });
        w.store.writer.intent({
          opacityChoices: { [`${w.store.view.intent.value.theme}:lift`]: 0.42 },
          windStyle: 'trails',
          windPaused: true
        });
      });
      expect(w.store.view.intent.value.opacity).toBe(0.42);
      expect(renders).toBe(0);

      // Clicking a rung reads the latest windStyle/windPaused via peek() without having re-rendered.
      act(() => { host.querySelector<HTMLButtonElement>('.pw-rung[data-wind-rung="250"]')!.click(); });
      expect(w.commands.setWind).toHaveBeenCalledWith({ style: 'trails', visible: true, paused: true, height: 250 });
      expect(renders).toBe(1);
    } finally {
      opts.__r = prev;
    }
  });
});
