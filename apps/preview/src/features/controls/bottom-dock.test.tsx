import { describe, expect, it } from 'vitest';
import type { ComponentChild, VNode } from 'preact';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { legendRangeSummary, spectrumGradientCss } from './bottom-dock-model';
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

describe('BottomDock capsule view', () => {
  const build = fixtureBuild();
  const baseProps = {
    build,
    layer: 'usable-lift-agl' as const,
    theme: 'stone' as const,
    liftVisible: true,
    cloudsVisible: true,
    rainVisible: true,
    isobarsVisible: true,
    linesNote: null,
    fieldNote: '',
    ascentOnly: false,
    units: 'metric' as const,
    reference: 'agl' as const,
    referenceHidden: false,
    disabled: false,
    opacity: 0.5,
    scaleWidth: 48,
    scaleText: '5 km',
    frameStatus: 'Selected · Full detail',
    quality: 'detail',
    windActive: true,
    overviewReady: 12,
    overviewTotal: 40,
    detailReady: 4,
    preparationLimited: false,
    selectedIndex: 2,
    frameCount: 40,
    timestamp: 'Selected · Nov 18, 12:00',
    onReference: () => {},
    onPrepareLayer: () => {},
    onOpacity: () => {},
    onOpacityStart: () => {},
    onOpacityReset: () => {},
    onAscentOnly: () => {}
  };

  it('renders the capsule dock', () => {
    const html = serializeVNode(<BottomDock {...baseProps} />);
    expect(html).toContain('capsule-spectrum-lip');
    expect(html).toContain('capsule-ref-seg');
    expect(html).toContain('50%');
    expect(html).toContain('id="compact-timeline"');
    expect(html).toContain('timebar-status sr-only');
    expect(html).not.toContain('Split ribbon');
    expect(html).not.toContain('ascent-only');
  });

  it('keys the Convergence field with its ascent-only switch and the lines over another field', () => {
    const withConvergence = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
    withConvergence.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
    // Ascent only belongs to convergence: the Lift legend never offers it.
    expect(serializeVNode(<BottomDock {...baseProps} build={withConvergence} />)).not.toContain('id="ascent-only"');
    const field = serializeVNode(<BottomDock {...baseProps} build={withConvergence} layer="bl-convergence" ascentOnly />);
    expect(field).toContain('id="ascent-only"');
    expect(field).toContain('not evaluated');
    expect(field).not.toContain('legend-convergence-lines');
    const lines = serializeVNode(<BottomDock {...baseProps} build={withConvergence} linesNote="Thin lines: moderate" />);
    expect(lines).toContain('id="legend-convergence-lines"');
    expect(lines).not.toContain('show-convergence-field');
    expect(serializeVNode(<BottomDock {...baseProps} linesNote="On, but too coarse" onShowConvergence={() => {}} />)).toContain('show-convergence-field');
    expect(serializeVNode(<BottomDock {...baseProps} fieldNote="HRDPS has no Convergence; showing Lift." />)).toContain('HRDPS has no Convergence');
  });
});
