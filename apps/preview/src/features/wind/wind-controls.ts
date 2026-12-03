import './wind-controls.css';
import { prefersReducedMotion } from '../../platform/motion';
import { glyphHtml } from '../../ui/glyphs';
import {
  parseWindPreferences, serializeWindPreferences, snapWindHeight as storedStop,
  WIND_STATUS_LABELS as STATUS_LABELS, WIND_STORAGE_KEY as STORAGE_KEY, WIND_STOPS as STOPS,
  windStopLabel as stopLabel, windStopValue as stopValue,
  type StoredWindPreferences, type WindControlState, type WindHeight, type WindStatus, type WindUnits
} from './wind-model';

export type { WindControlState } from './wind-model';

export interface WindControlsOptions {
  onChange(state: WindControlState): void;
  onCommit?(): void;
  initial?: Partial<Pick<WindControlState, 'style' | 'visible' | 'paused' | 'height'>>;
}

export interface WindControls {
  readonly state: WindControlState;
  setStatus(status: WindStatus): void;
  setQuality?(overview: boolean): void;
  setState?(next: Partial<Pick<WindControlState, 'style' | 'visible' | 'paused' | 'height'>>): void;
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

function readStored(): StoredWindPreferences | null {
  try { return parseWindPreferences(globalThis.localStorage?.getItem(STORAGE_KEY) ?? null); } catch { return null; }
}

const persist = (s: WindControlState, fixedHeight: number) => {
  try { globalThis.localStorage?.setItem(STORAGE_KEY, serializeWindPreferences(s, fixedHeight)); } catch { /* ignore */ }
};

function compactTickValue(v: number): string {
  return v >= 1000 ? `${Number((v / 1000).toFixed(1))}k` : String(v);
}

/** The wind height rail (top of lift, fixed heights, ground) and its status line; style and visibility live in the ⋯ menu. */
export function createWindControls(parent: HTMLElement, options: WindControlsOptions): WindControls {
  const doc = parent.ownerDocument, stored = readStored(), init = options.initial;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
    const n = doc.createElement(tag); n.className = cls; if (text !== undefined) n.textContent = text; return n;
  };
  const btn = (cls: string, text?: string) => { const b = el('button', cls, text); b.type = 'button'; return b; };
  const icon = (name: IconName, cls: string) => { const s = el('span', cls); s.setAttribute('aria-hidden', 'true'); s.innerHTML = ICONS[name]; return s; };

  let state: WindControlState = {
    style: init?.style ?? stored?.style ?? 'trails',
    visible: init?.visible ?? stored?.visible ?? true,
    // Reduced motion starts trails paused; Play still runs them.
    paused: init?.paused ?? prefersReducedMotion(doc.defaultView),
    height: init?.height ?? stored?.height ?? 'surface'
  };
  let fixedHeight = typeof state.height === 'number' ? state.height : stored?.fixedHeight ?? STOPS[0];
  let units: WindUnits = 'metric', status: WindStatus = 'ready', overview = false, destroyed = false;
  let delivered = state, committed = state, committedFixedHeight = fixedHeight, changeRequest: number | null = null;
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

  const ticks = STOPS.map((height, index) => {
    const tick = el('span', 'wind-controls-tick');
    tick.setAttribute('aria-hidden', 'true');
    tick.style.setProperty('--wind-controls-position', String(index / (STOPS.length - 1)));
    axis.append(tick);
    return { tick, height, labelled: [0, 2, 5, 9].includes(index) };
  });
  const range = Object.assign(el('input', 'wind-controls-range'), { type: 'range', min: '0', max: String(STOPS.length - 1), step: '1', value: String(STOPS.indexOf(fixedHeight)) });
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
    if (commit && (changed || pendingCommit || fixedHeight !== committedFixedHeight)) {
      const publish = changed || pendingCommit;
      committed = state; committedFixedHeight = fixedHeight; pendingCommit = false; persist(state, fixedHeight);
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
    const numeric = typeof state.height === 'number', index = STOPS.indexOf(fixedHeight), unit = units === 'imperial' ? 'ft AGL' : 'm AGL';
    const shown = state.height === 'lift' ? STOPS.length - 1 : state.height === 'surface' ? 0 : index;
    const normPos = String(shown / (STOPS.length - 1));
    const fixedPos = String(index / (STOPS.length - 1));
    const valueText = numeric ? `${stopLabel(fixedHeight, units)} ${unit}` : state.height === 'lift' ? 'Top of lift' : 'Ground';
    range.value = String(shown);
    range.setAttribute('aria-valuetext', valueText);
    unitLine.textContent = unit;
    for (const { tick, height, labelled } of ticks) {
      tick.textContent = labelled ? compactTickValue(stopValue(height, units)) : '';
    }
    readout.textContent = stopLabel(fixedHeight, units);
    readout.hidden = !numeric;
    readout.style.setProperty('--wind-controls-position', fixedPos);
    trackFill.style.setProperty('--wind-controls-position', normPos);
    scale.setAttribute('data-height', numeric ? 'fixed' : String(state.height));
    lift.setAttribute('aria-pressed', String(state.height === 'lift'));
    surface.setAttribute('aria-pressed', String(state.height === 'surface'));
  }

  function render(): void {
    root.setAttribute('data-visible', String(state.visible));
    renderStatus(); renderHeight();
  }

  const selectHeight = (height: WindHeight) => { if (!destroyed && state.height !== height) { state = { ...state, height }; renderHeight(); notify(true); } };
  lift.addEventListener('click', () => selectHeight('lift'));
  surface.addEventListener('click', () => selectHeight('surface'));
  let rangeGesture: { id: number; parked: 'surface' | 'lift' | null; cancelled: boolean } | null = null;
  const parkedIndex = () => rangeGesture?.parked === 'lift' ? STOPS.length - 1 : rangeGesture?.parked === 'surface' ? 0 : -1;
  range.addEventListener('pointerdown', event => {
    if (destroyed || !event.isPrimary || event.button !== 0 || rangeGesture && !rangeGesture.cancelled) return;
    rangeGesture = { id: event.pointerId, parked: state.height === 'lift' || state.height === 'surface' ? state.height : null, cancelled: false };
  });
  range.addEventListener('input', () => {
    if (destroyed) return;
    if (rangeGesture?.cancelled) { renderHeight(); return; }
    const index = Number(range.value);
    if (!Number.isInteger(index) || index < 0 || index >= STOPS.length || index === parkedIndex() || state.height === STOPS[index]) return;
    if (rangeGesture) rangeGesture.parked = null;
    fixedHeight = STOPS[index]; state = { ...state, height: fixedHeight }; renderHeight(); queueChange();
  });
  range.addEventListener('change', () => { if (!rangeGesture?.cancelled) notify(true); });
  const onRangeEnd = (event: PointerEvent): void => {
    const gesture = rangeGesture;
    if (!gesture || gesture.id !== event.pointerId) return;
    rangeGesture = null;
    if (destroyed || gesture.cancelled) return;
    if (event.type === 'pointerup' && gesture.parked !== null && state.height === gesture.parked) selectHeight(fixedHeight);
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
      const height = next.height !== undefined ? (typeof next.height === 'number' ? storedStop(next.height) ?? fixedHeight : next.height) : state.height;
      if (typeof height === 'number') fixedHeight = height;
      state = {
        ...state,
        ...(next.style ? { style: next.style } : {}),
        ...(next.visible !== undefined ? { visible: next.visible } : {}),
        ...(next.paused !== undefined ? { paused: next.paused } : {}),
        height
      };
      delivered = committed = state; committedFixedHeight = fixedHeight; pendingCommit = false;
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
