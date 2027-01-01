// @vitest-environment happy-dom
import { render } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { xcDayOf } from '@av/client/xc-sample';
import {
  encodeXcKm,
  XC_CELL_COVERED,
  XC_CELL_LAND,
  XC_FRAME_DAYLIGHT,
  XC_POLARS,
  type XcTile
} from '@av/contracts/xc-file';
import type { RouteEstimateResponse } from '@av/contracts/xc-route';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { ClockRamp, FieldDock } from '../../shell/field-dock';
import { KeySheet } from '../../shell/sheets';
import { routeSuggestions } from '../route/route-suggestions';
import { evalXcTileAt, prepareXcTile } from './xc-field';

describe('V1 XC reach solar-day framing & unmapped outlook safety', () => {
  const frames = [
    { id: 'f000', validTime: '2026-07-15T17:00:00Z' }, // 09:00 at -120°, 12:00 at -75°
    { id: 'f001', validTime: '2026-07-15T20:00:00Z' }, // 12:00 at -120°, 15:00 at -75°
    { id: 'f002', validTime: '2026-07-16T05:00:00Z' }, // 21:00 Jul 15 at -120° (same solar day), 00:00 Jul 16 at -75° (still < 03:00 rollover)
    { id: 'f003', validTime: '2026-07-16T09:00:00Z' }  // 01:00 Jul 16 at -120° (< 03:00 -> Jul 15), 04:00 Jul 16 at -75° (Jul 16, ends before 12:00!)
  ];
  const build = {
    manifest: { model: 'gfs', buildId: 'b1', frames, expiresAt: '2099-01-01T00:00:00Z' }
  } as unknown as PinnedBuild;

  const cellFlags = new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND);
  const activeFrames = [0, 1, 2, 3];
  const frameFlags = new Uint8Array(activeFrames.length * 4).fill(XC_FRAME_DAYLIGHT);
  const openPlane = new Uint8Array(activeFrames.length * 4);
  // Frame 0 (-75° noon): 40 km on East coast (cols 1), 20 km on West coast (cols 0)
  openPlane[0 * 4 + 0] = openPlane[0 * 4 + 2] = encodeXcKm(20);
  openPlane[0 * 4 + 1] = openPlane[0 * 4 + 3] = encodeXcKm(40);
  // Frame 1 (-120° noon): 95 km on West coast, 60 km on East coast
  openPlane[1 * 4 + 0] = openPlane[1 * 4 + 2] = encodeXcKm(95);
  openPlane[1 * 4 + 1] = openPlane[1 * 4 + 3] = encodeXcKm(60);
  // Frame 3 (09:00 UTC Jul 16): 120 km
  openPlane[3 * 4 + 0] = openPlane[3 * 4 + 2] = encodeXcKm(120);
  openPlane[3 * 4 + 1] = openPlane[3 * 4 + 3] = encodeXcKm(30);

  const tile: XcTile = {
    model: 'gfs',
    buildId: 'b1',
    z: 0,
    x: 0,
    y: 0,
    bounds: [-120, 30, -75, 50],
    columns: 2,
    rows: 2,
    frames: frames.map(f => f.id),
    activeFrames,
    polars: XC_POLARS,
    cellFlags,
    frameFlags,
    openCodes: XC_POLARS.map(() => openPlane),
    closedCodes: XC_POLARS.map(() => openPlane)
  };

  it('evaluates per-15° local solar day across multi-zone viewports and flags truncated days before local noon as unavailable', () => {
    const prep = prepareXcTile(tile, build);
    const read = (lon: number, date: string, zone: string) =>
      evalXcTileAt(prep, 40, lon, 'f003', xcDayOf(date, zone), 'open', 'pg-sport', false);
    // 15 July in the west runs to 11:00 UTC on the 16th, whichever clock chose it.
    for (const zone of ['America/Los_Angeles', 'Europe/Paris', 'Asia/Tokyo']) {
      expect(read(-120, '2026-07-15', zone)).toMatchObject({ status: 'valid', km: 120 });
      // The run ends at 04:00 solar on 16 July in the east.
      expect(read(-75, '2026-07-16', zone).status).toBe('unavailable');
    }
  });

  it('returns unavailable in From-hour mode on unmapped Days 4–7 outlook frames absent from tile.frames', () => {
    const prep = prepareXcTile(tile, build);
    const outlook = evalXcTileAt(prep, 40, -120, 'f120-outlook', null, 'open', 'pg-sport', false);
    expect(outlook.status).toBe('unavailable');
  });
});

describe('V1 Route suggestion controls, cues, and FieldDock Key/Layers affordances', () => {
  it('renders Start window toggle in XcWingRow and surfaces terse unflyable reasons & task cues in XcSuggestBar', () => {
    const onPolar = vi.fn(), onStart = vi.fn();
    const wingHtml = renderToString(<routeSuggestions.XcWingRow xcPolar="pg-sport" xcStart="day" onPolar={onPolar} onStart={onStart} />);
    expect(wingHtml).toContain('From hour');
    expect(wingHtml).toContain('Day peak');

    const emptyEstimate: RouteEstimateResponse = {
      version: 1,
      model: 'icon-eu',
      buildId: 'b1',
      origin: { lat: 46.7, lon: 7.8, groundM: 1200 },
      localSolarDate: '2026-07-15',
      polar: 'pg-sport',
      trimSpeedKmh: 39,
      summary: {
        maxOpenKm: 0, maxFaiTriangleKm: 0, maxFlatTriangleKm: 0, maxOutAndReturnKm: 0,
        recommendedMode: null, bestStartFrame: null, bestBearingDeg: null, unflyableReason: 'hazard'
      },
      routes: []
    };
    const emptyBar = renderToString(
      <routeSuggestions.XcSuggestBar estimate={emptyEstimate} suggesting={false} activeMode={null} units={{ system: 'metric' }} />
    );
    expect(emptyBar).toContain('Hazard at start');

    const windyEstimate: RouteEstimateResponse = {
      ...emptyEstimate,
      summary: { ...emptyEstimate.summary, maxOpenKm: 120, recommendedMode: 'open', unflyableReason: null },
      routes: [
        {
          mode: 'open',
          closed: false,
          distanceKm: 120,
          xcMultiplier: 1,
          xcPoints: 120,
          legShares: [1],
          legSpeedsKmh: [68],
          startFrame: 'f012',
          startTime: '2026-07-15T10:00:00Z',
          arrivalTime: '2026-07-15T13:00:00Z',
          durationMinutes: 180,
          averageSpeedKmh: 40,
          cruxClearanceM: 450,
          meanClimbMps: 1.8,
          robustLate30m: true,
          domainClipped: false,
          windAdvisory: true,
          turnpoints: [{ lat: 46.7, lon: 7.8 }, { lat: 47.5, lon: 8.8 }]
        }
      ]
    };
    const windyBar = renderToString(
      <routeSuggestions.XcSuggestBar estimate={windyEstimate} suggesting={false} activeMode="open" units={{ system: 'metric' }} />
    );
    expect(windyBar).toContain('Windy');
  });

  it('opens Key from the Layers caret when XC reach is active, mutes ClockRamp at night, and offers 1-tap Layers from KeySheet', () => {
    const host = document.createElement('div');
    const store = createPreviewStore(createStartup('?xc=1', null).initial);
    store.writer.forecast({
      build: { manifest: { frames: [{ id: 'f000', validTime: '2026-07-15T01:00:00Z' }] } } as never,
      selectedFrame: 'f000',
      mapCenter: { lat: 46.7, lng: 7.8 }
    });
    const onLayers = vi.fn(), onKey = vi.fn();
    const commands = { selectXcDistance: vi.fn(), selectLayer: vi.fn(), selectRidge: vi.fn(), prepareLayer: vi.fn(), hint: vi.fn(), prepareWeatherChannel: vi.fn(), toggleWeatherLayer: vi.fn() };
    render(<><FieldDock view={store.view} commands={commands} onLayers={onLayers} onKey={onKey} /><ClockRamp view={store.view} /></>, host);
    const layersBtn = host.querySelector<HTMLButtonElement>('#layers-open')!;
    expect(layersBtn.hasAttribute('data-key')).toBe(true);
    expect(layersBtn.title).toBe('Layers · XC reach (Day peak)');
    expect(host.querySelector('.sh-clock-ramp')?.hasAttribute('data-muted')).toBe(true);

    layersBtn.querySelector<HTMLElement>('.sh-key-hit')!.click();
    expect(onKey).toHaveBeenCalledOnce();
    expect(onLayers).not.toHaveBeenCalled();

    const keyCommands = {
      ...commands, setRidgeHatches: vi.fn(), setXcHatches: vi.fn(), setTerrainWave: vi.fn(), setXcShape: vi.fn(), setXcWindow: vi.fn(), setXcPolar: vi.fn(),
      beginOpacityGesture: vi.fn(), resetOpacityGesture: vi.fn(), setOpacity: vi.fn(), setAscentOnly: vi.fn()
    };
    const keyHtml = renderToString(<KeySheet view={store.view} commands={keyCommands} onLayers={onLayers} onClose={() => {}} />);
    expect(keyHtml).toContain('Day peak');
    expect(keyHtml).toContain('aria-label="Layers"');
  });
});
