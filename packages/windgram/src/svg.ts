import type { WindgramView } from './model.ts';
import { sceneData } from './scene-store.ts';
import type { WindgramSvgOptions } from './scene-types.ts';
import windgramChartCss from './styles/windgram-chart.css?inline';
import { tile2x2Renderer } from './windgram-callout-tile.ts';
import { renderWindgramSvg as renderSvg } from './windgram-chart.ts';
export { renderWindgramKey } from './windgram-key.ts';

export function renderWindgramSvg(view: WindgramView, options: WindgramSvgOptions = {}): string {
  return renderSvg(sceneData(view), { ...options, stylesheet: `${windgramChartCss}\n${tile2x2Renderer.stylesheet}` });
}
