// Mounts one chart SVG: renders the scene, adds the selected-hour marks (column, Top-of-Lift dot, playhead), and rebinds the inspector.

import './styles/windgram-chart.css';
import './styles/windgram-callout-tile.css';
import { renderWindgramSvg } from './windgram-chart.ts';
import { roundedElevationLabel, svgNumber as fmt } from './windgram-format.ts';
import { visibleTolM } from './windgram-hit-test.ts';
import { mountWindgramInspector, type WindgramInspector } from './windgram-interaction.ts';
import { SVG_NS } from './windgram-markup.ts';
import type { WindgramTheme } from './windgram-theme.ts';
import { panelContainingHour, panelShowsX } from './windgram-panels.ts';
import { heightToY } from './windgram-vertical.ts';
import { hourX } from './windgram-time-axis.ts';
import type { WindgramView } from './windgram-view.ts';

interface WindgramMountOptions {
  /** Unique among charts in the host document. */
  idPrefix: string;
  readout?: HTMLElement | null;
  onSelectHour?: (validAt: string) => void;
  onStepHour?: (delta: -1 | 1) => void;
  onSelectDay?: (dateKey: string) => void;
  onZoomMode?: (direction: 'in' | 'out', dateKey?: string) => void;
  onCanSnapToTol?: (canSnap: boolean) => void;
  selectedValidAt?: string | null;
  offChartReadout?: string | null;
  theme?: WindgramTheme;
}

export function findVisibleChartHourIndex(view: WindgramView, validAt: string | null): number {
  if (!validAt) return -1;
  return view.hours.findIndex((hour, index) => {
    if (hour.validAt !== validAt) return false;
    const panel = panelContainingHour(view.dayPanels, index);
    if (panel) return panelShowsX(panel, hour.x);
    return hour.x >= view.left && hour.x <= view.left + view.plotWidth;
  });
}

export type WindgramMount = ReturnType<typeof mountWindgram>;

/** Owns one SVG host; callers own profiles, layout, routing and persisted state. */
export function mountWindgram(host: HTMLElement, options: WindgramMountOptions & { view: WindgramView }) {
  let clearInspector: WindgramInspector | null = null;
  let disposed = false;
  let view = options.view;
  let theme: WindgramTheme = options.theme ?? 'paper';
  let selectedValidAt = options.selectedValidAt === undefined ? view.hours[view.selectedHourIndex]?.validAt ?? null : options.selectedValidAt;
  let offChartReadout: string | null = options.offChartReadout ?? null;
  const paintInstrument = (index: number) => {
    for (const node of host.querySelectorAll('[data-instrument], [data-synth]')) node.remove();
    for (const node of host.querySelectorAll<SVGElement>('[data-now], [data-pill-hidden], [data-bug-hidden]')) {
      node.removeAttribute('data-now');
      node.removeAttribute('data-pill-hidden');
      node.removeAttribute('data-bug-hidden');
      node.removeAttribute('visibility');
    }
    const svg = host.querySelector<SVGSVGElement>('svg.windgram');
    if (!svg || theme === 'navy' || index < 0) return;
    const hour = view.hours[index];
    if (!hour) return;
    const labels = [...svg.querySelectorAll<SVGTextElement>('.wg-hour:not(.wg-hour-top)')];
    let target = labels.find(label => Math.abs(Number(label.getAttribute('x')) - hour.x) < 1);
    if (!target) {
      target = host.ownerDocument.createElementNS(SVG_NS, 'text');
      target.setAttribute('x', String(fmt(hour.x)));
      target.setAttribute('y', String(fmt(view.bottom + 15)));
      target.setAttribute('text-anchor', 'middle');
      target.setAttribute('class', 'wg-hour');
      target.setAttribute('data-synth', '');
      target.textContent = hour.label;
      svg.insertBefore(target, svg.querySelector('[data-windgram-cursor]'));
    }
    target.setAttribute('data-now', '');
    const anchor = Number(target.getAttribute('x'));
    const caption = target.textContent ?? '';
    const pillW = Math.max(28, caption.length * 7.2 + 12);
    for (const label of svg.querySelectorAll<SVGTextElement>('.wg-hour:not(.wg-hour-top)')) {
      if (label === target) continue;
      // Hide neighbours the pill would cover: wide half-hour labels ("12:30") reach further than whole hours.
      if (Math.abs(Number(label.getAttribute('x')) - anchor) < Math.max(26, pillW / 2 + (label.textContent?.length ?? 0) * 3.3 + 2)) {
        label.setAttribute('visibility', 'hidden');
        label.setAttribute('data-pill-hidden', '');
      }
    }
    const pill = host.ownerDocument.createElementNS(SVG_NS, 'rect');
    pill.setAttribute('class', 'wg-now-pill');
    pill.setAttribute('data-instrument', '');
    pill.setAttribute('x', String(fmt(anchor - pillW / 2)));
    pill.setAttribute('y', String(fmt(view.bottom + 3.5)));
    pill.setAttribute('width', String(fmt(pillW)));
    pill.setAttribute('height', '16');
    pill.setAttribute('rx', '8');
    pill.setAttribute('pointer-events', 'none');
    svg.insertBefore(pill, target);

    const tolM = visibleTolM(view, index);
    const altitude = tolM === null ? '' : roundedElevationLabel(tolM, view.unitSystem);
    if (!altitude) return;
    const y = heightToY(view, tolM!);
    const bugW = Math.max(34, altitude.length * 6.6 + 10);
    const bug = host.ownerDocument.createElementNS(SVG_NS, 'g');
    bug.setAttribute('class', 'wg-tol-bug');
    bug.setAttribute('data-instrument', '');
    bug.setAttribute('pointer-events', 'none');
    const bugX = Math.max(2, view.left - bugW - 6);
    bug.insertAdjacentHTML('beforeend',
      `<rect x="${fmt(bugX)}" y="${fmt(y - 8)}" width="${fmt(bugW)}" height="16" rx="4"/>` +
      `<text x="${fmt(bugX + bugW / 2)}" y="${fmt(y + 4)}" text-anchor="middle">${altitude}</text>`);
    svg.insertBefore(bug, svg.querySelector('[data-windgram-cursor]'));
    for (const feet of svg.querySelectorAll<SVGTextElement>('.wg-axis-feet')) {
      if (Math.abs(Number(feet.getAttribute('y')) - 4 - y) < 12) {
        feet.setAttribute('visibility', 'hidden');
        feet.setAttribute('data-bug-hidden', '');
      }
    }
    const clip = svg.querySelector('g[clip-path]');
    if (!clip) return;
    const lead = host.ownerDocument.createElementNS(SVG_NS, 'line');
    lead.setAttribute('class', 'wg-bug-lead');
    lead.setAttribute('data-instrument', '');
    lead.setAttribute('x1', String(fmt(view.left)));
    lead.setAttribute('x2', String(fmt(hour.x)));
    lead.setAttribute('y1', String(fmt(y)));
    lead.setAttribute('y2', String(fmt(y)));
    lead.setAttribute('stroke-width', '1');
    lead.setAttribute('pointer-events', 'none');
    clip.appendChild(lead);
  };
  const select = (validAt: string | null, nextOffChartReadout?: string | null) => {
    if (disposed) return;
    selectedValidAt = validAt;
    if (nextOffChartReadout !== undefined) offChartReadout = nextOffChartReadout;
    const index = findVisibleChartHourIndex(view, validAt);
    clearInspector?.select(index >= 0 ? index : null);
    const cursor = host.querySelector<SVGRectElement>('[data-selected-hour]');
    if (cursor) {
      cursor.setAttribute('visibility', index >= 0 ? 'visible' : 'hidden');
      if (index >= 0) {
        const panel = panelContainingHour(view.dayPanels, index);
        const colW = panel ? panel.columnWidth : view.columnWidth;
        const pLeft = panel ? panel.left : view.left;
        const pRight = panel ? panel.left + panel.width : view.left + view.plotWidth;
        const sliceHours = panel ? view.hours.slice(panel.startHourIndex, panel.endHourIndex + 1) : view.hours;
        const localIdx = panel ? index - panel.startHourIndex : index;
        const left = Math.max(pLeft, hourX(sliceHours, localIdx - 0.5, colW));
        const right = Math.min(pRight, hourX(sliceHours, localIdx + 0.5, colW));
        cursor.setAttribute('x', String(left));
        cursor.setAttribute('width', String(Math.max(2, right - left)));
      }
    }
    // The map's playhead: the selected hour's dot on the time axis, as under the Clock's needle.
    const head = host.querySelector<SVGCircleElement>('[data-selected-head]');
    if (head) {
      head.setAttribute('visibility', index >= 0 ? 'visible' : 'hidden');
      if (index >= 0) head.setAttribute('cx', String(fmt(view.hours[index]!.x)));
    }
    const tolDot = host.querySelector<SVGCircleElement>('[data-selected-tol-dot]');
    if (tolDot) {
      const tolM = index >= 0 ? visibleTolM(view, index) : null;
      if (tolM !== null) {
        tolDot.setAttribute('cx', String(fmt(view.hours[index]!.x)));
        tolDot.setAttribute('cy', String(fmt(heightToY(view, tolM))));
        tolDot.setAttribute('visibility', 'visible');
      } else {
        tolDot.setAttribute('visibility', 'hidden');
      }
    }
    if (view.dayPanels?.length) {
      const rawIndex = index >= 0 ? index : (validAt ? view.hours.findIndex(hour => hour.validAt === validAt) : -1);
      const activePanel = rawIndex >= 0 ? panelContainingHour(view.dayPanels, rawIndex) : null;
      for (const el of host.querySelectorAll('[data-windgram-day]')) {
        const dayKey = el.getAttribute('data-windgram-day');
        const panel = view.dayPanels.find(p => p.dateKey === dayKey);
        const isSelected = Boolean(activePanel && dayKey === activePanel.dateKey);
        el.setAttribute('class', `wg-day-banner${isSelected ? ' is-selected' : ''}${panel?.isBestDay ? ' is-best' : ''}${panel && panel.outlook !== null ? ' is-outlook' : ''}`);
      }
    }
    paintInstrument(index);
  };
  const bindInspector = () => {
    clearInspector?.();
    const rows = host.querySelector('svg.windgram [data-cursor-airspace]');
    let shown = '';
    clearInspector = mountWindgramInspector(host, options.readout ?? null, view, validAt => {
      offChartReadout = null;
      select(validAt, null);
      options.onSelectHour?.(validAt);
    }, () => findVisibleChartHourIndex(view, selectedValidAt), {
      onStepHour: options.onStepHour,
      onSelectDay: options.onSelectDay,
      onZoomMode: options.onZoomMode,
      onCanSnapToTol: options.onCanSnapToTol,
      fallbackReadout: () => offChartReadout,
      showRows: markup => { if (rows && markup !== shown) rows.innerHTML = shown = markup; },
    });
    select(selectedValidAt, offChartReadout);
  };
  const update = (next: WindgramView, nextTheme?: WindgramTheme) => {
    if (disposed) return;
    clearInspector?.();
    clearInspector = null;
    view = next;
    if (nextTheme) theme = nextTheme;
    host.innerHTML = renderWindgramSvg(view, { idPrefix: options.idPrefix, theme });
    const svg = host.querySelector<SVGSVGElement>('svg.windgram');
    const ownerDocument = host.ownerDocument;
    if (svg) {
      const inspectorGroup = svg.querySelector('[data-windgram-cursor]');
      const selected = ownerDocument.createElementNS(SVG_NS, 'rect');
      for (const [key, value] of Object.entries({
        y: view.top, height: view.plotHeight, width: view.columnWidth,
        fill: '#237e81', 'fill-opacity': 0.06, stroke: '#1e3a8a', 'stroke-opacity': 0.35, 'stroke-width': 1,
        'pointer-events': 'none', 'data-selected-hour': '',
      })) selected.setAttribute(key, String(value));
      svg.insertBefore(selected, inspectorGroup);

      const selectedTolDot = ownerDocument.createElementNS(SVG_NS, 'circle');
      for (const [key, value] of Object.entries({
        r: '5.2', fill: 'none', stroke: '#fbbf24', 'stroke-width': '2',
        visibility: 'hidden', 'pointer-events': 'none', 'data-selected-tol-dot': '',
      })) selectedTolDot.setAttribute(key, String(value));
      svg.insertBefore(selectedTolDot, inspectorGroup);

      const head = ownerDocument.createElementNS(SVG_NS, 'circle');
      for (const [key, value] of Object.entries({
        cy: fmt(view.bottom), r: '4.5', class: 'wg-playhead',
        visibility: 'hidden', 'pointer-events': 'none', 'data-selected-head': '',
      })) head.setAttribute(key, String(value));
      svg.insertBefore(head, inspectorGroup);

      // The hour a click would pick, on the time track: under the hour labels and the selected hour's pill.
      const hover = ownerDocument.createElementNS(SVG_NS, 'rect');
      for (const [key, value] of Object.entries({
        y: fmt(view.bottom + 3.5), height: '16', rx: '8',
        visibility: 'hidden', 'pointer-events': 'none', 'data-hover-hour': '',
      })) hover.setAttribute(key, String(value));
      svg.insertBefore(hover, svg.querySelector('.wg-hour:not(.wg-hour-top)') ?? inspectorGroup);
    }
    bindInspector();
  };
  update(view);
  return {
    update, select,
    snapToTol() {
      if (!disposed) clearInspector?.snapToTol();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInspector?.();
      clearInspector = null;
      host.replaceChildren();
    },
  };
}
