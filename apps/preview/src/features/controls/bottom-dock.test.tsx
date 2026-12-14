import { describe, expect, it } from 'vitest';
import { SKY_COVER_TIERS } from '@av/contracts/layers';
import { MAP_THEMES, themeOption } from '../../themes/registry';
import { renderToString } from 'preact-render-to-string';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { NORTHERN_LAMBERT } from '../../../../../tests/lambert-fixtures';
import type { LayerId } from '@av/contracts/layers';
import type { PinnedBuild } from '@av/client';
import type { PreviewCommands } from '../../app/preview-commands';
import { createStartup } from '../../app/startup';
import { createPreviewStore, emptyOverlay, type PreviewIntent } from '../../stores/app-store';
import { legendRangeSummary, spectrumGradientCss } from './bottom-dock-model';
import { BottomDock } from './bottom-dock';

describe('bottom-dock-model', () => {
  it('formats spectrum hairline gradients and stop summaries cleanly', () => {
    expect(spectrumGradientCss([])).toBe('transparent');
    expect(spectrumGradientCss([{ color: '#112233', label: '0' }])).toBe('#112233');
    expect(spectrumGradientCss([
      { color: '#112233', label: '0' },
      { color: '#445566', label: '' },
      { color: '#778899', label: '4.5k' }
    ])).toBe('linear-gradient(90deg, #112233 0%, #445566 50%, #778899 100%)');
    expect(legendRangeSummary([
      { color: '#112233', label: '0' },
      { color: '#445566', label: '' },
      { color: '#778899', label: '4.5k' }
    ])).toBe('0–4.5k');
  });
});

describe('BottomDock capsule view', () => {
  /** The dock for `build` showing `layer`, with `intent` over the startup defaults. */
  function dock(build: PinnedBuild, layer: LayerId, intent: Partial<PreviewIntent> = {}): string {
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id! });
    store.writer.overlay({ ...emptyOverlay, displayed: { build, layer, frame: build.manifest.frames[0]!.id! } });
    store.writer.intent(intent);
    return renderToString(<BottomDock store={store} commands={{} as PreviewCommands} />);
  }

  it('renders the capsule dock', () => {
    const html = dock(fixtureBuild(), 'usable-lift-agl');
    expect(html).toContain('capsule-spectrum-lip');
    expect(html).toContain('capsule-ref-seg');
    expect(html).toContain('id="compact-timeline"');
    expect(html).toContain('id="frame-status"');
    expect(html).not.toContain('Split ribbon');
    expect(html).not.toContain('ascent-only');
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
      expect(key).toMatch(/>Cloud<\/p>[\s\S]*>Total cover<\/p>/);
      // Only the lines carry percentages.
      expect(key.slice(key.indexOf('>Cloud</p>'), key.indexOf('>Total cover</p>'))).not.toMatch(/\d%/);
      expect(key).toContain(`${SKY_COVER_TIERS.broken}% BKN`);
      expect(key).toContain(`${SKY_COVER_TIERS.overcast}% OVC`);
      expect(key).toContain(`--swatch-bg:${contours.brokenColor}`);
      expect(key).toContain(`--swatch-bg:${contours.overcastColor}`);
      expect(key).toMatch(/data-tier="broken"[^>]*>[\s\S]*?stroke-dasharray="3.15 2.625"/);
      expect(key).toMatch(/data-tier="overcast"[^>]*>[\s\S]*?stroke-dasharray="6.75 2.7"/);
    }
    expect(dock(fixtureBuild(), 'usable-lift-agl', { cloudsVisible: false })).not.toContain('Total cover');
  });
});
