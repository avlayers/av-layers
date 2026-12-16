import './wind-controls.css';
import { prefersReducedMotion } from '../../platform/layout';
import { glyphHtml } from '../../ui/glyphs';
import {
  parseWindPreferences, serializeWindPreferences, snapWindHeight as storedStop,
  WIND_STATUS_LABELS as STATUS_LABELS, WIND_STORAGE_KEY as STORAGE_KEY,
  windLabelledTicks, windStopLabel as stopLabel, windStopsFor, windStopValue as stopValue,
  type WindControlState, type WindHeight, type WindReference, type WindStatus, type WindUnits
} from './wind-model';
import { WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import { readStored, writeStored } from '../../platform/storage';

export type { WindControlState } from './wind-model';

export interface WindControlsOptions {
  onChange(state: WindControlState): void;
  onCommit?(): void;
  initial?: Partial<Pick<WindControlState, 'style' | 'visible' | 'paused' | 'height'>> & { reference?: WindReference; fixedHeight?: number; fixedMslHeight?: number };
}

export interface WindControls {
  readonly state: WindControlState;
  setStatus(status: WindStatus): void;
  setQuality?(overview: boolean): void;
  setState?(next: Partial<Pick<WindControlState, 'style' | 'visible' | 'paused' | 'height'>> & { reference?: WindReference; fixedHeight?: number; fixedMslHeight?: number }): void;
  setReference?(reference: WindReference, height?: WindHeight, fixed?: number): void;
  setUnits(units: WindUnits): void;
  destroy(): void;
}

const ICONS = {
  windMini: glyphHtml('wind-mini', { width: 11, height: 9 }),
  tol: glyphHtml('tol', { width: 11, height: 11 }),
  sfc: glyphHtml('ground', { width: 12, height: 11 })
} as const;
type IconName = keyof typeof ICONS;

const attr = (n: Element, map: Record<string, string | boolean>) => { for (const [k, v] of Object.entries(map)) n.setAttribute(k, String(v)); };


const persist = (s: WindControlState, fixedAgl: number, fixedMsl: number | undefined, reference: WindReference) => {
  writeStored(STORAGE_KEY, serializeWindPreferences(s, fixedAgl, fixedMsl, reference));
};

function compactTickValue(v: number): string {
  return v >= 1000 ? `${Number((v / 1000).toFixed(1))}k` : String(v);
}

/** The wind height rail (top of lift, fixed heights, ground) and its status line; style and visibility live in the ⋯ menu. */
export function createWindControls(parent: HTMLElement, options: WindControlsOptions): WindControls {
  const doc = parent.ownerDocument, init = options.initial;
  let reference: WindReference = init?.reference === 'msl' ? 'msl' : 'agl';
  const stored = parseWindPreferences(readStored(STORAGE_KEY), reference);
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
    const n = doc.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n;
  };
  const btn = (cls: string, text?: string) => { const b = el('button', cls, text); b.type = 'button'; return b; };
  const icon = (name: IconName, cls: string) => { const s = el('span', cls); s.setAttribute('aria-hidden', 'true'); s.innerHTML = ICONS[name]; return s; };

  const initialRawHeight = init?.height ?? stored?.height ?? 'surface';
  let state: WindControlState = {
    style: init?.style ?? stored?.style ?? 'trails',
    visible: init?.visible ?? stored?.visible ?? true,
    // Reduced motion starts trails paused; Play still runs them.
    paused: init?.paused ?? prefersReducedMotion(doc.defaultView),
    height: typeof initialRawHeight === 'number' ? storedStop(initialRawHeight, reference) ?? windStopsFor(reference)[0]! : initialRawHeight
  };
  let fixedAgl = reference === 'agl' && typeof state.height === 'number'
    ? state.height
    : storedStop(init?.fixedHeight, 'agl') ?? stored?.fixedHeight ?? WIND_HEIGHTS[0];
  let fixedMsl: number | undefined = reference === 'msl' && typeof state.height === 'number'
    ? state.height
    : storedStop(init?.fixedMslHeight, 'msl') ?? stored?.fixedMslHeight;
  const currentStops = () => windStopsFor(reference);
  const currentFixed = () => reference === 'msl' ? (fixedMsl ?? WIND_MSL_HEIGHTS[0]) : fixedAgl;
  const setCurrentFixed = (value: number) => { if (reference === 'msl') fixedMsl = value; else fixedAgl = value; };
  let units: WindUnits = 'metric', status: WindStatus = 'ready', overview = false, destroyed = false;
  let delivered = state, committed = state, committedFixedHeight = currentFixed(), changeRequest: number | null = null;
  let pendingCommit = false;

  const root = el('div', 'wind-controls');
  const statusLine = el('p', 'wind-controls-status glass');
  attr(statusLine, { role: 'status', 'aria-live': 'polite' }); statusLine.hidden = true;

  const rail = el('div', 'wind-controls-rail glass');
  attr(rail, { role: 'group', 'aria-label': 'Wind altitude' });
  const railHead = el('div', 'wind-controls-rail-head');
  railHead.setAttribute('aria-hidden', 'true');
  railHead.append(icon('windMini', 'wind-controls-rail-glyph'), el('span', 'wind-controls-rail-tag', 'WIND'));

  const lift = btn('wind-controls-lift');
  const liftSr = el('span', 'sr-only', 'Top of lift');
  const liftRow = el('span', 'wind-controls-lift-row');
  liftRow.setAttribute('aria-hidden', 'true');
  liftRow.append(icon('tol', 'wind-controls-lift-icon'), el('span', 'wind-controls-lift-title', 'TOL'));
  const liftAuto = el('span', 'wind-controls-lift-auto', 'auto');
  liftAuto.setAttribute('aria-hidden', 'true');
  lift.append(liftSr, liftRow, liftAuto);

  const scale = el('div', 'wind-controls-scale'), unitLine = el('span', 'wind-controls-unit'), axis = el('div', 'wind-controls-axis');
  const track = el('span', 'wind-controls-track');
  track.setAttribute('aria-hidden', 'true');
  const trackFill = el('span', 'wind-controls-track-fill');
  track.append(trackFill);
  axis.append(track);

  const maxTicks = Math.max(WIND_HEIGHTS.length, WIND_MSL_HEIGHTS.length);
  const ticks = Array.from({ length: maxTicks }, () => {
    const tick = el('span', 'wind-controls-tick');
    tick.setAttribute('aria-hidden', 'true');
    axis.append(tick);
    return tick;
  });
  const range = Object.assign(el('input', 'wind-controls-range'), {
    type: 'range', min: '0', max: String(currentStops().length - 1), step: '1', value: String(Math.max(0, currentStops().indexOf(currentFixed())))
  });
  range.setAttribute('aria-label', 'Wind height');
  const readout = el('output', 'wind-controls-value');

  const surface = btn('wind-controls-surface');
  const surfaceSr = el('span', 'sr-only', 'Ground');
  const surfaceRow = el('span', 'wind-controls-surface-row');
  surfaceRow.setAttribute('aria-hidden', 'true');
  surfaceRow.append(icon('sfc', 'wind-controls-surface-icon'), el('span', 'wind-controls-surface-title', 'ground'));
  surface.append(surfaceSr, surfaceRow);

  axis.append(range, readout); scale.append(unitLine, axis); rail.append(railHead, lift, scale, surface);
  root.append(statusLine, rail); parent.appendChild(root);

  const snapshot = (): WindControlState => Object.freeze({ ...state });
  const sameState = (a: WindControlState, b: WindControlState) => a.height === b.height && a.style === b.style && a.visible === b.visible && a.paused === b.paused;
  const cancelChange = (): void => {
    if (changeRequest !== null) doc.defaultView?.cancelAnimationFrame(changeRequest);
    changeRequest = null;
  };
  const notify = (commit: boolean): void => {
    if (destroyed) return;
    cancelChange();
    if (!sameState(state, delivered)) { delivered = state; pendingCommit = true; options.onChange(snapshot()); }
    if (destroyed) return;
    const changed = !sameState(state, committed);
    if (commit && (changed || pendingCommit || currentFixed() !== committedFixedHeight)) {
      const publish = changed || pendingCommit;
      committed = state; committedFixedHeight = currentFixed(); pendingCommit = false; persist(state, fixedAgl, fixedMsl, reference);
      if (publish) options.onCommit?.();
    }
  };
  const queueChange = (): void => {
    if (changeRequest !== null) return;
    const view = doc.defaultView;
    if (!view?.requestAnimationFrame || !view.cancelAnimationFrame) { notify(false); return; }
    changeRequest = view.requestAnimationFrame(() => { changeRequest = null; notify(false); });
  };

  function renderStatus(): void {
    attr(root, { 'data-status': status, 'data-quality': overview ? 'overview' : 'detail', 'aria-busy': state.visible && status === 'loading' });
    const text = status !== 'ready' ? STATUS_LABELS[status] : '';
    statusLine.textContent = text; statusLine.hidden = !state.visible || !text;
  }

  function renderHeight(): void {
    const stops = currentStops(), labelled = windLabelledTicks(reference), fixed = currentFixed();
    const numeric = typeof state.height === 'number', index = Math.max(0, stops.indexOf(fixed));
    const suffix = reference.toUpperCase(), unit = units === 'imperial' ? `ft ${suffix}` : `m ${suffix}`;
    const shown = state.height === 'lift' ? stops.length - 1 : state.height === 'surface' ? 0 : index;
    const normPos = String(shown / (stops.length - 1));
    const fixedPos = String(index / (stops.length - 1));
    const valueText = numeric ? `${stopLabel(fixed, units)} ${unit}` : state.height === 'lift' ? 'Top of lift' : 'Ground';
    range.max = String(stops.length - 1);
    range.value = String(shown);
    range.setAttribute('aria-valuetext', valueText);
    unitLine.textContent = unit;
    for (let i = 0; i < ticks.length; i++) {
      const tick = ticks[i]!;
      if (i >= stops.length) {
        tick.hidden = true;
        tick.textContent = '';
        continue;
      }
      tick.hidden = false;
      tick.style.setProperty('--wind-controls-position', String(i / (stops.length - 1)));
      tick.textContent = labelled.includes(i) ? compactTickValue(stopValue(stops[i]!, units)) : '';
    }
    readout.textContent = stopLabel(fixed, units);
    readout.hidden = !numeric;
    readout.style.setProperty('--wind-controls-position', fixedPos);
    trackFill.style.setProperty('--wind-controls-position', normPos);
    scale.setAttribute('data-height', numeric ? 'fixed' : String(state.height));
    lift.setAttribute('aria-pressed', String(state.height === 'lift'));
    surface.setAttribute('aria-pressed', String(state.height === 'surface'));
  }

  function render(): void {
    root.toggleAttribute('data-visible', state.visible);
    renderStatus(); renderHeight();
  }

  const selectHeight = (height: WindHeight) => { if (!destroyed && state.height !== height) { state = { ...state, height }; renderHeight(); notify(true); } };
  lift.addEventListener('click', () => selectHeight('lift'));
  surface.addEventListener('click', () => selectHeight('surface'));
  let rangeGesture: { id: number; parked: 'surface' | 'lift' | null; cancelled: boolean } | null = null;
  const parkedIndex = () => rangeGesture?.parked === 'lift' ? currentStops().length - 1 : rangeGesture?.parked === 'surface' ? 0 : -1;
  range.addEventListener('pointerdown', event => {
    if (destroyed || !event.isPrimary || event.button !== 0 || rangeGesture && !rangeGesture.cancelled) return;
    rangeGesture = { id: event.pointerId, parked: state.height === 'lift' || state.height === 'surface' ? state.height : null, cancelled: false };
  });
  range.addEventListener('input', () => {
    if (destroyed) return;
    if (rangeGesture?.cancelled) { renderHeight(); return; }
    const stops = currentStops(), index = Number(range.value);
    if (!Number.isInteger(index) || index < 0 || index >= stops.length || index === parkedIndex() || state.height === stops[index]) return;
    if (rangeGesture) rangeGesture.parked = null;
    const nextFixed = stops[index]!;
    setCurrentFixed(nextFixed); state = { ...state, height: nextFixed }; renderHeight(); queueChange();
  });
  range.addEventListener('change', () => { if (!rangeGesture?.cancelled) notify(true); });
  const onRangeEnd = (event: PointerEvent): void => {
    const gesture = rangeGesture;
    if (!gesture || gesture.id !== event.pointerId) return;
    rangeGesture = null;
    if (destroyed || gesture.cancelled) return;
    if (event.type === 'pointerup' && gesture.parked !== null && state.height === gesture.parked) selectHeight(currentFixed());
    else notify(true);
  };
  range.addEventListener('pointerup', onRangeEnd); range.addEventListener('pointercancel', onRangeEnd);
  doc.addEventListener('pointerup', onRangeEnd, true); doc.addEventListener('pointercancel', onRangeEnd, true);

  render();

  return {
    get state() { return snapshot(); },
    setStatus(next: WindStatus) { if (!destroyed && next in STATUS_LABELS) { status = next; renderStatus(); } },
    setQuality(next: boolean) { if (!destroyed && overview !== next) { overview = next; renderStatus(); } },
    setState(next) {
      if (destroyed) return;
      cancelChange();
      if (rangeGesture) rangeGesture.cancelled = true;
      if (next.reference) reference = next.reference === 'msl' ? 'msl' : 'agl';
      if (next.fixedHeight !== undefined) fixedAgl = storedStop(next.fixedHeight, 'agl') ?? fixedAgl;
      if (next.fixedMslHeight !== undefined) fixedMsl = storedStop(next.fixedMslHeight, 'msl') ?? fixedMsl;
      const height = next.height !== undefined ? (typeof next.height === 'number' ? storedStop(next.height, reference) ?? currentFixed() : next.height) : state.height;
      if (typeof height === 'number') setCurrentFixed(height);
      state = {
        ...state,
        ...(next.style ? { style: next.style } : {}),
        ...(next.visible !== undefined ? { visible: next.visible } : {}),
        ...(next.paused !== undefined ? { paused: next.paused } : {}),
        height
      };
      delivered = committed = state; committedFixedHeight = currentFixed(); pendingCommit = false;
      render();
    },
    setReference(next: WindReference, height?: WindHeight, fixed?: number) {
      if (destroyed) return;
      cancelChange();
      if (rangeGesture) rangeGesture.cancelled = true;
      reference = next === 'msl' ? 'msl' : 'agl';
      if (fixed !== undefined) setCurrentFixed(storedStop(fixed, reference) ?? currentFixed());
      if (height !== undefined) {
        const resolved = typeof height === 'number' ? storedStop(height, reference) ?? currentFixed() : height;
        if (typeof resolved === 'number') setCurrentFixed(resolved);
        state = { ...state, height: resolved };
      } else if (typeof state.height === 'number') {
        const snapped = storedStop(state.height, reference) ?? currentFixed();
        setCurrentFixed(snapped);
        state = { ...state, height: snapped };
      }
      delivered = committed = state; committedFixedHeight = currentFixed(); pendingCommit = false;
      persist(state, fixedAgl, fixedMsl, reference);
      render();
    },
    setUnits(next: WindUnits) { units = next === 'imperial' ? 'imperial' : 'metric'; renderHeight(); },
    destroy() {
      if (destroyed) return;
      cancelChange();
      destroyed = true; rangeGesture = null;
      doc.removeEventListener('pointerup', onRangeEnd, true); doc.removeEventListener('pointercancel', onRangeEnd, true);
      root.remove();
    }
  };
}
