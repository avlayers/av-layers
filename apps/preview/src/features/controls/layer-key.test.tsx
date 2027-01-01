// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { SKY_COVER_TIERS } from '@av/contracts/layers';
import { MAP_THEMES, themeOption } from '../../themes/registry';
import { renderToString } from 'preact-render-to-string';
import { fixtureBuild } from '~tests/forecast-fixture';
import { NORTHERN_LAMBERT } from '~tests/lambert-fixtures';
import type { LayerId } from '@av/contracts/layers';
import type { PinnedBuild } from '@av/client';
import { createStartup } from '../../app/startup';
import { createPreviewStore, emptyOverlay, type PreviewIntent } from '../../stores/app-store';
import { opacityKey } from '../../stores/layer-opacity';
import { spectrumGradientCss } from './legend-model';
import { LayerKey } from './layer-key';

const commands = {
  setXcShape: vi.fn(), setXcWindow: vi.fn(), setXcPolar: vi.fn(), setAscentOnly: vi.fn(), selectLayer: vi.fn(),
  beginOpacityGesture: vi.fn(), setOpacity: vi.fn(), resetOpacityGesture: vi.fn(), hint: vi.fn()
};
const customSpies = vi.hoisted(() => ({ ridgeCalls: 0, xcCalls: 0 }));

vi.mock('../ridge/ridge-key', async original => {
  const actual = await original<typeof import('../ridge/ridge-key')>();
  return {
    ...actual,
    ridgeLegend: (...args: Parameters<typeof actual.ridgeLegend>) => {
      customSpies.ridgeCalls++;
      return actual.ridgeLegend(...args);
    }
  };
});

vi.mock('../xc/xc-install', async original => {
  const actual = await original<typeof import('../xc/xc-install')>();
  return {
    ...actual,
    xcKey: (...args: Parameters<typeof actual.xcKey>) => {
      customSpies.xcCalls++;
      return actual.xcKey(...args);
    }
  };
});

it('formats a ramp as one gradient', () => {
  expect(spectrumGradientCss([])).toBe('transparent');
  expect(spectrumGradientCss([{ color: '#112233', label: '0' }])).toBe('#112233');
  expect(spectrumGradientCss([
    { color: '#112233', label: '0' },
    { color: '#445566', label: '' },
    { color: '#778899', label: '4.5k' }
  ])).toBe('linear-gradient(90deg, #112233 0%, #445566 50%, #778899 100%)');
});

describe('LayerKey', () => {
  /** The key for `build` showing `layer`, with `intent` over the startup defaults. */
  function dock(build: PinnedBuild, layer: LayerId, intent: Partial<PreviewIntent> = {}, frameId = build.manifest.frames[0]!.id!): string {
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: frameId });
    store.writer.overlay({ ...emptyOverlay, displayed: { build, layer, frame: frameId } });
    store.writer.intent(intent);
    return renderToString(<LayerKey view={store.view} commands={commands} />);
  }

  it('holds the ramp, opacity and no ascent switch for Lift, and no AGL | MSL of its own', () => {
    const html = dock(fixtureBuild(), 'usable-lift-agl');
    expect(html).toContain('class="key-ramp"');
    expect(html).toContain('id="opacity"');
    expect(html).not.toContain('ascent-only');
    expect(html).not.toMatch(/id="reference"|<kbd/);
  });

  it('keys the Convergence field with its ascent-only switch and the lines over another field', () => {
    const withConvergence = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
    withConvergence.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
    // Ascent only belongs to convergence: the Lift legend never offers it.
    expect(dock(withConvergence, 'usable-lift-agl')).not.toContain('id="ascent-only"');
    const field = dock(withConvergence, 'bl-convergence', { requestedLayer: 'bl-convergence', customLayer: 'bl-convergence', ascentOnly: true, convergenceLinesVisible: true });
    expect(field).toContain('id="ascent-only"');
    expect(field).toContain('not evaluated');
    expect(field).not.toContain('legend-convergence-lines');
    expect(dock(withConvergence, 'usable-lift-agl', { convergenceLinesVisible: true })).toContain('id="legend-convergence-lines"');
    expect(dock(fixtureBuild(), 'usable-lift-agl', { requestedLayer: 'bl-convergence' })).toContain('id="legend-field-note"');
  });

  it('keys Convergence on a build from before the all-motion layer, with Terrain and wave on', () => {
    const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
    build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
    delete (build.manifest.descriptors.layers as Partial<typeof build.manifest.descriptors.layers>)['bl-w'];
    const wave = { requestedLayer: 'bl-w', terrainWave: true } as const;
    expect(dock(build, 'bl-convergence', { ...wave, customLayer: 'bl-convergence' })).toContain('Convergence (m/s)');
    // A layer the build does not describe has no key.
    expect(dock(build, 'bl-w', { ...wave, customLayer: 'bl-w' })).not.toContain('Convergence (m/s)');
  });

  it('lists the line levels in the Convergence key only while lines draw', () => {
    const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
    build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
    Object.assign(build.manifest.surfaces.find(surface => surface.kind === 'native')!, { grid: { ...NORTHERN_LAMBERT, dxM: 3000, dyM: 3000 } });
    const shown = { requestedLayer: 'bl-convergence', customLayer: 'bl-convergence' } as const;
    expect(dock(build, 'bl-convergence', { ...shown, convergenceLinesVisible: true })).toMatch(/Lines 0\.\d+ \/ bold/);
    expect(dock(build, 'bl-convergence', { ...shown, convergenceLinesVisible: false })).not.toContain('Lines ');
    expect(dock(build, 'bl-convergence', { ...shown, convergenceLinesVisible: true, peeking: true })).not.toContain('Lines ');
    expect(dock(build, 'bl-convergence', { ...shown, convergenceLinesVisible: true })).toMatch(/Lines 0\.\d+ \/ bold/);
  });

  it('keys model lightning beside Storm, both larger, only where the model can mark it', () => {
    const rrfs = fixtureBuild(), gfs = fixtureBuild();
    rrfs.manifest.model = 'rrfs';
    gfs.manifest.model = 'gfs';
    const key = dock(rrfs, 'usable-lift-agl', { rainVisible: true });
    expect(key).toContain('Storm, model lightning');
    expect(key.match(/class="mini-chip" data-lightning/g)).toHaveLength(2);
    expect(dock(gfs, 'usable-lift-agl', { rainVisible: true })).not.toMatch(/model lightning|data-lightning/);
    expect(dock(rrfs, 'usable-lift-agl', { rainVisible: false })).not.toContain('Storm');
  });

  it('keys the cloud shading and the total-cover lines apart, the lines in the map\'s stroke', () => {
    for (const theme of MAP_THEMES) {
      const key = dock(fixtureBuild(), 'usable-lift-agl', { cloudsVisible: true, theme }), contours = themeOption(theme).cloudContours;
      expect(key).toMatch(/>Cloud<\/p>[\s\S]*>Total cover<\/summary>/);
      // Only the lines carry percentages.
      expect(key.slice(key.indexOf('>Cloud</p>'), key.indexOf('>Total cover</summary>'))).not.toMatch(/\d%/);
      expect(key).toContain(`${SKY_COVER_TIERS.broken}% BKN`);
      expect(key).toContain(`${SKY_COVER_TIERS.overcast}% OVC`);
      expect(key).toContain(`--swatch-bg:${contours.brokenColor}`);
      expect(key).toContain(`--swatch-bg:${contours.overcastColor}`);
      expect(key).toMatch(/data-tier="broken"[^>]*>[\s\S]*?stroke-dasharray="3.15 2.625"/);
      expect(key).toMatch(/data-tier="overcast"[^>]*>[\s\S]*?stroke-dasharray="6.75 2.7"/);
    }
    expect(dock(fixtureBuild(), 'usable-lift-agl', { cloudsVisible: false })).not.toContain('Total cover');
  });

  it('labels liquid-equivalent precip without claiming phase and marks 3h GFS outlook means distinctly from 1h rates (#587)', () => {
    const runStartMs = Date.parse('2026-10-30T00:00:00Z');
    const iso = (h: number) => new Date(runStartMs + h * 3_600_000).toISOString();
    const gfs = fixtureBuild();
    gfs.manifest.model = 'gfs';
    gfs.manifest.frames = [
      { id: 'f072', validTime: iso(72), intervalStart: iso(71), intervalEnd: iso(72) },
      { id: 'f075', validTime: iso(75), intervalStart: iso(72), intervalEnd: iso(75) },
    ];
    gfs.manifest.mapFrameCount = 1;

    // 1h map frame: says Precip · 1h mean, never claims Rain.
    const hourly = dock(gfs, 'usable-lift-agl', { rainVisible: true }, 'f072');
    expect(hourly).toContain('data-precip-window="1h"');
    expect(hourly).toContain('>Precip · 1h mean</summary>');
    expect(hourly).toContain('Precip edge');
    expect(hourly).toContain('8+ mm/h');
    expect(hourly).not.toContain('>Rain</p>');
    expect(hourly).not.toContain('Falling rain');
    expect(hourly).not.toContain('Rain edge');

    // 3h GFS outlook frame (hours 72-75): marked distinctly from 1h rates and shows 3h total on the 8+ mm/h stop.
    const outlook = dock(gfs, 'usable-lift-agl', { rainVisible: true }, 'f075');
    expect(outlook).toContain('data-precip-window="3h-outlook"');
    expect(outlook).toContain('>Precip · 3h outlook mean</summary>');
    expect(outlook).toContain('8+ mm/h (24+ mm / 3h)');
    const imperial = dock(gfs, 'usable-lift-agl', { rainVisible: true, units: { system: 'imperial' } }, 'f075');
    expect(imperial).toContain('0.31+ in/h (0.94+ in / 3h)');
    // On a map through day 7 (#1546) the frame is still the outlook's.
    expect(dock({ ...gfs, manifest: { ...gfs.manifest, cycle: iso(0), mapFrameCount: 2 } }, 'usable-lift-agl', { rainVisible: true }, 'f075')).toContain('>Precip · 3h outlook mean</summary>');

    // 3h non-outlook map frame (e.g. ICON global >78h): marked as 3h mean without outlook.
    const icon3h = fixtureBuild();
    icon3h.manifest.model = 'icon';
    icon3h.manifest.frames = [{ id: 'f081', validTime: iso(81), intervalStart: iso(78), intervalEnd: iso(81) }];
    const map3h = dock(icon3h, 'usable-lift-agl', { rainVisible: true }, 'f081');
    expect(map3h).toContain('data-precip-window="3h"');
    expect(map3h).toContain('>Precip · 3h mean</summary>');
    expect(map3h).toContain('8+ mm/h (24+ mm / 3h)');
  });

  it('keys launch markers in each theme, with a triangle for hazard (#1074)', () => {
    for (const theme of MAP_THEMES) {
      const key = dock(fixtureBuild(), 'usable-lift-agl', { theme });
      const { siteMarker, textHalo } = themeOption(theme).basemap;
      const section = key.slice(key.indexOf('id="legend-launches"'));
      expect(section).toContain('>Launches</p>');
      for (const label of ['Wind on', 'Check', 'Plain', 'Wind off', 'Hazard', 'Unchecked']) expect(section).toContain(label);
      expect(section).toContain(`fill="${siteMarker}"`);
      expect(section).toContain(`stroke="${textHalo}"`);
      expect(section).toContain('<polygon');
    }
  });

  it('keys the isobar steps the map draws: 4 and 8 hPa zoomed out to a continent (#1990)', () => {
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: fixtureBuild(), selectedFrame: fixtureBuild().manifest.frames[0]!.id });
    store.writer.intent({ isobarsVisible: true });
    const key = () => /id="legend-isobars"[^>]*>.*?<\/strong>([^<]*)<\/div>/.exec(renderToString(<LayerKey view={store.view} commands={commands} />))?.[1]?.trim();
    expect(key()).toBe('2 hPa, bold 4');
    store.writer.notices({ isobarsFar: true });
    expect(key()).toBe('4 hPa, bold 8');
  });

  it('renders standalone Clouds and Precip overlay keys with unavailable notes (#1139)', () => {
    const build = fixtureBuild();
    build.manifest.model = 'rrfs';
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id });
    store.writer.intent({ cloudsVisible: true, rainVisible: true });
    store.writer.notices({ skyStatus: { clouds: 'ready', rain: 'unavailable', coarseClouds: true } });

    const cloudsHtml = renderToString(<LayerKey view={store.view} commands={commands} overlay="clouds" />);
    expect(cloudsHtml).toContain('>Cloud · coarse</p>');
    expect(cloudsHtml).toContain(`${SKY_COVER_TIERS.broken}% BKN`);
    expect(cloudsHtml).not.toContain('legend-field-note');
    expect(cloudsHtml).not.toContain('Storm');

    const rainHtml = renderToString(<LayerKey view={store.view} commands={commands} overlay="rain" note="Precip and storms unavailable here" />);
    expect(rainHtml).toContain('id="legend-field-note">Precip and storms unavailable here</p>');
    expect(rainHtml).toContain('Storm, model lightning');
    expect(rainHtml).not.toContain('Total cover');
  });
});

describe('LayerKey custom legend lifecycle', () => {
  let host: HTMLDivElement | null = null;
  afterEach(() => {
    if (host) {
      render(null, host);
      host.remove();
      host = null;
    }
    customSpies.ridgeCalls = 0;
    customSpies.xcCalls = 0;
  });

  const settle = async () => {
    await vi.dynamicImportSettled();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 10));
  };

  it('does not re-run xcKey or ridgeLegend on opacity changes and never flashes stale legend across Ridge/XC flips', async () => {
    const build = fixtureBuild();
    const store = createPreviewStore(createStartup('', null, false).initial);
    const setOpacity = (value: number) => {
      const i = store.view.intent.value;
      const key = opacityKey(i.theme, i.customLayer, i.satelliteActive, Boolean(i.xcDistance));
      store.writer.intent({ opacityChoices: { ...i.opacityChoices, [key]: value } });
    };
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id });
    store.writer.overlay({ ...emptyOverlay, displayed: { build, layer: 'usable-lift-agl', frame: build.manifest.frames[0]!.id } });
    store.writer.intent({ xcDistance: true, ridge: false });
    setOpacity(0.7);

    host = document.createElement('div');
    document.body.appendChild(host);
    render(<LayerKey view={store.view} commands={commands} />, host);
    await vi.waitFor(() => {
      expect(customSpies.xcCalls).toBe(1);
      expect(host!.textContent).toContain('XC reach');
    }, { timeout: 5000 });

    // Dragging opacity slider ticks updates intent.opacity but must NOT re-trigger xcKey / dynamic import.
    setOpacity(0.5);
    await settle();
    expect(store.view.intent.value.opacity).toBe(0.5);
    setOpacity(0.25);
    await settle();
    expect(store.view.intent.value.opacity).toBe(0.25);
    store.writer.intent({ cloudsVisible: true });
    await settle();
    expect(customSpies.xcCalls).toBe(1);

    // Changing an actual XC legend input DOES re-run xcKey.
    store.writer.intent({ xcShape: 'triangle' });
    await Promise.resolve();
    expect(host.textContent).toContain('XC reach · Triangle');
    await vi.waitFor(() => {
      expect(customSpies.xcCalls).toBe(2);
      expect(host!.textContent).toContain('Triangle');
    }, { timeout: 5000 });

    // Flipping from XC to Ridge clears the stale XC legend and controls immediately on render BEFORE the Ridge import resolves.
    store.writer.intent({ ridge: true, xcDistance: false });
    await Promise.resolve();
    expect(host.textContent).not.toContain('XC reach');
    expect(host.querySelector('#xc-triangle')).toBeNull();
    await vi.waitFor(() => {
      expect(customSpies.ridgeCalls).toBe(1);
      expect(host!.textContent).toContain('Ridge (m/s)');
    }, { timeout: 5000 });

    // Opacity changes while Ridge is active must NOT re-run ridgeLegend.
    setOpacity(0.9);
    await settle();
    expect(customSpies.ridgeCalls).toBe(1);

    // Flipping back from Ridge to XC clears the stale Ridge legend immediately on render BEFORE XC resolves.
    store.writer.intent({ ridge: false, xcDistance: true });
    await Promise.resolve();
    expect(host.textContent).not.toContain('Ridge (m/s)');
    await vi.waitFor(() => {
      expect(customSpies.xcCalls).toBe(3);
      expect(host!.textContent).toContain('XC reach');
    }, { timeout: 5000 });

    // Turning off custom clears the legend cleanly.
    store.writer.intent({ ridge: false, xcDistance: false });
    await Promise.resolve();
    expect(host.textContent).not.toContain('XC reach');
    expect(host.textContent).not.toContain('Ridge (m/s)');
  });
});
