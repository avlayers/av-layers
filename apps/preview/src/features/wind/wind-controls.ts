import './wind-controls.css';
import { prefersReducedMotion } from '../../platform/motion';
import { glyphHtml } from '../../ui/glyphs';
import {
  parseWindPreferences, serializeWindPreferences, snapWindHeight as storedStop,
  WIND_STATUS_LABELS as STATUS_LABELS, WIND_STORAGE_KEY as STORAGE_KEY, WIND_STOPS as STOPS,
  WIND_STYLE_LABELS as STYLE_LABELS, compactWindHeight, WIND_STYLES as STYLES, windStopLabel as stopLabel, windStopValue as stopValue,
  type StoredWindPreferences, type WindControlState, type WindHeight, type WindStatus, type WindStyle, type WindUnits
} from './wind-model';

export type { WindControlState,     } from './wind-model';

export interface WindControlsOptions {
  onChange(state: WindControlState): void;
  onCommit?(): void;
  initial?: Partial<Pick<WindControlState, 'style' | 'visible' | 'paused' | 'height'>>;
  showTrigger?: boolean;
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
  trails: glyphHtml('style-trails', { width: 18, height: 15 }),
  barbs: glyphHtml('style-barbs', { width: 18, height: 15 }),
  hybrid: glyphHtml('style-hybrid', { width: 18, height: 15 }),
  windMini: glyphHtml('wind-mini', { width: 11, height: 9 }),
  tol: glyphHtml('tol', { width: 11, height: 11 }),
  sfc: glyphHtml('ground', { width: 12, height: 11 }),
  eye: glyphHtml('eye', { width: 14, height: 11 }),
  'eye-off': glyphHtml('eye-off', { width: 14, height: 11 }),
  pause: glyphHtml('pause', { width: 9, height: 11 }),
  play: glyphHtml('play', { width: 9, height: 11 })
} as const;
type IconName = keyof typeof ICONS;

const STYLE_SHORT_NAMES: Record<WindStyle, string> = {
  trails: 'Flow',
  barbs: 'Barbs',
  hybrid: 'Mix'
};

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

export function createWindControls(parent: HTMLElement, options: WindControlsOptions): WindControls {
  const doc = parent.ownerDocument, stored = readStored(), init = options.initial;
  const showTrigger = options.showTrigger !== false;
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

  const root = el('div', 'wind-controls'), menu = el('div', 'wind-controls-menu'), trigger = btn('wind-controls-trigger');
  if (!showTrigger) {
    menu.hidden = true;
    attr(root, { 'data-rail-only': 'true' });
  }
  attr(trigger, { 'aria-haspopup': 'dialog', 'aria-controls': 'wind-controls-popup' });
  const triggerGlyph = el('span', 'wind-controls-trigger-glyph');
  const triggerMeta = el('span', 'wind-controls-trigger-meta');
  triggerMeta.setAttribute('aria-hidden', 'true');
  const triggerState = el('span', 'wind-controls-trigger-state');
  trigger.append(triggerGlyph, triggerMeta, triggerState);

  const popup = el('div', 'wind-controls-popup');
  popup.hidden = true; popup.id = 'wind-controls-popup'; attr(popup, { role: 'dialog', 'aria-label': 'Wind display' });

  const popupHead = el('div', 'wind-controls-head');
  popupHead.setAttribute('aria-hidden', 'true');
  const popupTitle = el('span', 'wind-controls-head-title', 'Wind');
  const popupLevel = el('span', 'wind-controls-head-level');
  popupHead.append(popupTitle, popupLevel);

  const styleGroup = el('div', 'wind-controls-styles');
  attr(styleGroup, { role: 'radiogroup', 'aria-label': 'Wind style' });
  const styleButtons = new Map<WindStyle, HTMLButtonElement>();
  for (const style of STYLES) {
    const choice = btn('wind-controls-style');
    attr(choice, { role: 'radio', 'aria-label': STYLE_LABELS[style] });
    const caption = el('span', 'wind-controls-style-caption', STYLE_SHORT_NAMES[style]);
    caption.setAttribute('aria-hidden', 'true');
    choice.append(icon(style, 'wind-controls-style-icon'), caption);
    choice.addEventListener('click', () => { selectStyle(style); closeMenu(true); });
    styleButtons.set(style, choice); styleGroup.append(choice);
  }

  const actionGroup = el('div', 'wind-controls-actions');
  attr(actionGroup, { role: 'group', 'aria-label': 'Wind actions' });
  const visibility = btn('wind-controls-action'), visibilityIcon = el('span', 'wind-controls-action-icon'), visibilityLabel = el('span', 'wind-controls-action-label');
  visibility.append(visibilityIcon, visibilityLabel);
  const pause = btn('wind-controls-action'), pauseIcon = el('span', 'wind-controls-action-icon'), pauseLabel = el('span', 'wind-controls-action-label');
  pause.append(pauseIcon, pauseLabel);
  actionGroup.append(visibility, pause);
  popup.append(popupHead, styleGroup, actionGroup);
  menu.append(trigger, popup);

  const statusLine = el('p', 'wind-controls-status');
  attr(statusLine, { role: 'status', 'aria-live': 'polite' }); statusLine.hidden = true;

  const rail = el('div', 'wind-controls-rail');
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
  root.append(menu, statusLine, rail); parent.appendChild(root);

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
    attr(root, { 'data-status': status, 'data-quality': overview ? 'overview' : 'detail' });
    trigger.setAttribute('aria-busy', String(state.visible && status === 'loading'));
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
    triggerMeta.textContent = compactWindHeight(typeof state.height === 'number' ? fixedHeight : state.height, units);
    popupLevel.textContent = numeric ? valueText : state.height === 'lift' ? 'TOL (auto)' : 'Ground';
    for (const [b, cls, sel] of [[lift, 'wind-controls-lift', state.height === 'lift'], [surface, 'wind-controls-surface', state.height === 'surface']] as const) {
      b.setAttribute('aria-pressed', String(sel)); b.className = sel ? `${cls} is-selected` : cls;
    }
  }

  function render(): void {
    attr(root, { 'data-style': state.style, 'data-visible': state.visible, 'data-paused': state.paused });
    const pausedActive = state.visible && state.paused && state.style !== 'barbs';
    triggerGlyph.innerHTML = ICONS[state.style];
    triggerState.innerHTML = !state.visible ? ICONS['eye-off'] : pausedActive ? ICONS.pause : '';
    triggerState.hidden = !(!state.visible || pausedActive);
    attr(trigger, { 'aria-label': `Wind controls, ${STYLE_LABELS[state.style]}, ${!state.visible ? 'off' : pausedActive ? 'paused' : 'visible'}`, 'aria-expanded': !popup.hidden });
    for (const style of STYLES) {
      const choice = styleButtons.get(style)!, selected = style === state.style;
      choice.className = selected ? 'wind-controls-style is-selected' : 'wind-controls-style';
      choice.setAttribute('aria-checked', String(selected)); choice.tabIndex = selected ? 0 : -1;
    }
    visibilityIcon.innerHTML = state.visible ? ICONS.eye : ICONS['eye-off'];
    visibilityLabel.textContent = state.visible ? 'On' : 'Off';
    attr(visibility, { 'aria-label': state.visible ? 'Hide wind' : 'Show wind', 'aria-pressed': state.visible });
    pause.disabled = !(state.visible && state.style !== 'barbs');
    pauseIcon.innerHTML = state.paused ? ICONS.play : ICONS.pause;
    pauseLabel.textContent = state.paused ? 'Play' : 'Pause';
    attr(pause, { 'aria-label': state.paused ? 'Resume wind' : 'Pause wind', 'aria-pressed': state.paused });
    renderStatus(); renderHeight();
  }

  const selectStyle = (style: WindStyle) => { if (!destroyed) { state = { ...state, style, visible: true }; render(); notify(true); } };
  const selectHeight = (height: WindHeight) => { if (!destroyed && state.height !== height) { state = { ...state, height }; renderHeight(); notify(true); } };
  const setMenu = (open: boolean, focusTarget: boolean) => {
    if (destroyed || popup.hidden === !open) return;
    popup.hidden = !open; trigger.setAttribute('aria-expanded', String(open));
    if (focusTarget) (open ? styleButtons.get(state.style) : trigger)?.focus({ preventScroll: true });
  };
  const closeMenu = (restoreFocus: boolean) => setMenu(false, restoreFocus);

  trigger.addEventListener('click', event => { const kb = 'detail' in event && event.detail === 0; setMenu(popup.hidden, kb); });
  styleGroup.addEventListener('keydown', event => {
    const k = event.key, off = k === 'ArrowRight' || k === 'ArrowDown' ? 1 : k === 'ArrowLeft' || k === 'ArrowUp' ? -1 : 0;
    if (!off && k !== 'Home' && k !== 'End') return;
    event.preventDefault();
    const next = k === 'Home' ? 0 : k === 'End' ? STYLES.length - 1 : (STYLES.indexOf(state.style) + off + STYLES.length) % STYLES.length;
    selectStyle(STYLES[next]); styleButtons.get(STYLES[next])?.focus({ preventScroll: true });
  });
  visibility.addEventListener('click', () => { if (!destroyed) { state = { ...state, visible: !state.visible }; render(); notify(true); } });
  pause.addEventListener('click', () => { if (!destroyed && !pause.disabled) { state = { ...state, paused: !state.paused }; render(); notify(true); } });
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

  let focusPending = false, focusAtDismiss: Element | null = null;
  const onPointerUp = (): void => {
    if (!focusPending) return;
    focusPending = false;
    doc.removeEventListener('pointerup', onPointerUp, true); doc.removeEventListener('pointercancel', onPointerUp, true);
    if (!destroyed && (doc.activeElement === focusAtDismiss || doc.activeElement === doc.body || !doc.activeElement)) trigger.focus({ preventScroll: true });
  };
  const onOutside = (event: PointerEvent): void => {
    if (popup.hidden) return;
    const target = event.target as Element | null;
    if (target && menu.contains(target)) return;
    closeMenu(false);
    if (!target?.closest?.('a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex],[contenteditable]:not([contenteditable="false"])') && !focusPending) {
      focusPending = true; focusAtDismiss = doc.activeElement;
      doc.addEventListener('pointerup', onPointerUp, true); doc.addEventListener('pointercancel', onPointerUp, true);
    }
  };
  const onKeydown = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !popup.hidden) { event.preventDefault(); closeMenu(true); } };
  doc.addEventListener('pointerdown', onOutside, true); doc.addEventListener('keydown', onKeydown);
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
      destroyed = true; focusPending = false; rangeGesture = null;
      doc.removeEventListener('pointerdown', onOutside, true); doc.removeEventListener('pointerup', onPointerUp, true);
      doc.removeEventListener('pointercancel', onPointerUp, true); doc.removeEventListener('keydown', onKeydown);
      doc.removeEventListener('pointerup', onRangeEnd, true); doc.removeEventListener('pointercancel', onRangeEnd, true);
      root.remove();
    }
  };
}
