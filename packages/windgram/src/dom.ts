import type { WindgramView } from './model.ts';
import { sceneData } from './scene-store.ts';
import { adoptDocumentStyleSheet } from './style-registry.ts';
import windgramChartCss from './styles/windgram-chart.css?inline';
import { tile2x2Renderer } from './windgram-callout-tile.ts';
import { mountWindgram as mount, type WindgramMountOptions } from './windgram-dom.ts';

export type WindgramMount = ReturnType<typeof mountWindgram>;

const CHART_DOCUMENT_CSS = `${windgramChartCss}\n${tile2x2Renderer.stylesheet}`;

/** Mount a chart and install its stylesheet in the host document. */
export function mountWindgram(host: HTMLElement, options: WindgramMountOptions & { view: WindgramView }) {
  const owner = host.ownerDocument ?? (typeof document !== 'undefined' ? document : undefined);
  adoptDocumentStyleSheet(owner, 'av-windgram-chart-style', CHART_DOCUMENT_CSS);
  const chart = mount(host, { ...options, view: sceneData(options.view) });
  return {
    update: (view: WindgramView) => chart.update(sceneData(view)),
    select: chart.select,
    snapToTol: chart.snapToTol,
    dispose: chart.dispose,
  };
}
