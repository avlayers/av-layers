import { describe, expect, it } from 'vitest';
import type { ComponentChild, VNode } from 'preact';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import type { LayerId } from '@av/contracts/layers';
import type { PinnedBuild } from '@av/client';
import type { PreviewCommands } from '../../app/preview-commands';
import { createStartup } from '../../app/startup';
import { createPreviewStore, emptyOverlay, type PreviewIntent } from '../../stores/app-store';
import { legendRangeSummary, spectrumGradientCss, timeReadout } from './bottom-dock-model';
import { BottomDock } from './bottom-dock';

function serializeVNode(node: ComponentChild): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(serializeVNode).join('');
  const vnode = node as VNode<Record<string, unknown>>;
  if (typeof vnode.type === 'function') {
    const fn = vnode.type as (props: Record<string, unknown>) => ComponentChild;
    return serializeVNode(fn(vnode.props));
  }
  const attrs = Object.entries(vnode.props)
    .filter(([key, val]) => key !== 'children' && typeof val !== 'function' && val !== false && val !== undefined && val !== null)
    .map(([key, val]) => {
      if (val === true) return key;
      if (key === 'style' && typeof val === 'object') {
        const css = Object.entries(val as Record<string, string | number>).map(([k, v]) => `${k}:${v}`).join(';');
        return `style="${css}"`;
      }
      return `${key}="${String(val)}"`;
    })
    .join(' ');
  const tag = String(vnode.type);
  const children = serializeVNode(vnode.props.children as ComponentChild);
  return `<${tag}${attrs ? ` ${attrs}` : ''}>${children}</${tag}>`;
}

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

describe('timeReadout', () => {
  it('places the selected frame and stamps it on the map clock', () => {
    const build = fixtureBuild(), frames = build.manifest.frames.filter(frame => frame.id);
    const forecast = { build, selectedFrame: frames[1]!.id!, expired: false, timeZone: 'UTC' };
    expect(timeReadout(forecast)).toMatchObject({ index: 1, count: frames.length, stamp: expect.stringMatching(/^Selected · /) });
    expect(timeReadout({ ...forecast, build: null, expired: true })).toEqual({ index: 0, count: 0, stamp: 'Build expired; overlay removed' });
  });
});

describe('BottomDock capsule view', () => {
  /** The dock for `build` showing `layer`, with `intent` over the startup defaults. */
  function dock(build: PinnedBuild, layer: LayerId, intent: Partial<PreviewIntent> = {}): string {
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id! });
    store.writer.overlay({ ...emptyOverlay, displayed: { build, layer, frame: build.manifest.frames[0]!.id! } });
    store.writer.intent(intent);
    return serializeVNode(<BottomDock store={store} commands={{} as PreviewCommands} />);
  }

  it('renders the capsule dock', () => {
    const html = dock(fixtureBuild(), 'usable-lift-agl');
    expect(html).toContain('capsule-spectrum-lip');
    expect(html).toContain('capsule-ref-seg');
    expect(html).toContain('id="compact-timeline"');
    expect(html).toContain('timebar-status sr-only');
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
});
