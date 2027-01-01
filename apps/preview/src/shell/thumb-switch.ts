/**
 * Thumb switches (#1037): a touch on the Place bar's view pill (Windgram | Sounding | Meteogram) or day pill
 * (1 day | 3 days) opens a big labelled strip above it at once. A lift in place is the touched button's tap; once the
 * finger slides sideways or reaches the strip, the pick is the strip's segment under it, like a menu. The lift commits
 * through the same chart and day actions as the buttons. Mouse and keys keep their plain clicks.
 */
import type { PointPanelView, PointViewMode } from '@av/windgram';
import {
  GHOST_CLICK_MS,
  STRIP_CANCEL_PX,
  STRIP_HYSTERESIS_PX,
  STRIP_LINGER_MS,
  STRIP_SLIDE_PX
} from './gesture-tokens';
import './thumb-switch.css';

/** Sideways travel that turns a tap into a slide; a rolling gloved thumb drifts less. Reaching up onto the strip also does. */
const SLIDE_PX = STRIP_SLIDE_PX;
/** Travel past a segment edge before the pick moves, so a shaky thumb doesn't flicker it. */
const HYSTERESIS_PX = STRIP_HYSTERESIS_PX;
/** How far above or below the strip and pill the finger may stray before the strip dims to "no change". */
const CANCEL_PX = STRIP_CANCEL_PX;
/** How long the strip stays after a lift, showing what was picked (thumb-switch.css holds it 300 ms, then fades it 150 ms). */
export const LINGER_MS = STRIP_LINGER_MS;
const PAD_PX = 3, GAP_PX = 20, EDGE_PX = 8;

/** The segment under `x` on a strip whose first segment starts at `left`, keeping `hot` until `x` is clearly past its edge. */
export function pickAt(x: number, left: number, pitch: number, count: number, hot: number): number {
  const at = (x - left) / pitch;
  const next = Math.max(0, Math.min(count - 1, Math.floor(at)));
  return next !== hot && at > hot - HYSTERESIS_PX / pitch && at < hot + 1 + HYSTERESIS_PX / pitch ? hot : next;
}

/** The strip's left edge: segment `index` (of `count`, `pitch` px apart) centred on `x`, clamped inside `[left, right]`. */
export function placeStrip(x: number, index: number, count: number, pitch: number, left: number, right: number): number {
  const wanted = x - PAD_PX - index * pitch - (pitch - PAD_PX) / 2;
  return Math.max(left + EDGE_PX, Math.min(right - EDGE_PX - PAD_PX - count * pitch, wanted));
}

const centre = (r: DOMRect): number => (r.left + r.right) / 2;

type Choice = Exclude<PointPanelView, 'models'> | PointViewMode;
interface Seg { readonly key: Choice | null; readonly el: HTMLElement }

interface Gesture {
  readonly id: number;
  readonly group: HTMLElement;
  readonly segs: readonly Seg[];
  readonly from: number;
  readonly current: number;
  readonly x0: number;
  /** The strip's bottom edge: a finger above it is on the strip. */
  readonly stripBottom: number;
  /** The first segment's left edge and the segment pitch, in viewport px. */
  readonly cols: readonly [number, number];
  readonly band: readonly [number, number];
  readonly strip: HTMLElement;
  hot: number;
  dim: boolean;
  slid: boolean;
}

const VIEW_BUTTONS = ':scope > [data-point-view]:not([hidden])';
const DAY_BUTTONS = ':scope > .day-view';
const ALL_BUTTONS = '.wg-views > [data-point-view], .day-views > .day-view';

/** Wires the thumb strip to `bar` (the Place sheet's bar), drawing it in `layer`. Returns the undo. */
export function thumbSwitches(bar: HTMLElement, layer: HTMLElement, select: (choice: Choice) => boolean): () => void {
  const doc = bar.ownerDocument, win = doc.defaultView ?? window;
  let gesture: Gesture | null = null;
  let lingerTimer: ReturnType<typeof setTimeout> | undefined;

  const buttonsOf = (group: HTMLElement): HTMLButtonElement[] =>
    [...group.querySelectorAll<HTMLButtonElement>(group.matches('.wg-views') ? VIEW_BUTTONS : DAY_BUTTONS)];
  const keyOf = (button: HTMLButtonElement): Choice | null => {
    const id = button.dataset.pointView ?? button.value;
    return id === '1d' || id === '3d' || id === 'windgram' || id === 'sounding' || id === 'meteogram' ? id : null;
  };
  const inModels = (): boolean => !!bar.querySelector('[data-point-view="models"][aria-pressed="true"]');

  const clearStrip = (): void => {
    clearTimeout(lingerTimer);
    lingerTimer = undefined;
    layer.replaceChildren();
  };
  const paint = (g: Gesture): void => {
    g.strip.toggleAttribute('data-dim', g.dim);
    g.segs.forEach((seg, i) => seg.el.toggleAttribute('data-hot', !g.dim && i === g.hot));
  };
  const end = (): void => {
    if (gesture) try { gesture.group.releasePointerCapture(gesture.id); } catch { /* already released */ }
    gesture = null;
  };

  // Suppress only this bar's compatibility click. A fresh press or keyboard activation is independent.
  let trailingUntil = 0;
  const onClick = (event: MouseEvent) => {
    if (!event.detail || performance.now() >= trailingUntil) return;
    trailingUntil = 0;
    if (!(event.target instanceof Element) || !event.target.closest(ALL_BUTTONS)) return;
    event.stopPropagation();
    event.preventDefault();
  };
  const onDown = (event: PointerEvent): void => {
    trailingUntil = 0;
    if (event.pointerType === 'mouse' || !event.isPrimary) return;
    const target = event.target instanceof Element ? event.target : null;
    const group = target?.closest<HTMLElement>('.wg-views, .day-views');
    if (!group || !bar.contains(group) || target?.closest('.wg-height')) return;
    const buttons = buttonsOf(group);
    if (buttons.length < 2) return;
    // The touched segment by position, not target: a disabled button may not get the event, and hit areas overhang.
    const xs = buttons.map(b => centre(b.getBoundingClientRect()));
    let from = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(event.clientX - xs[i]!) < Math.abs(event.clientX - xs[from]!)) from = i;
    const current = inModels() ? -1 : buttons.findIndex(b => b.getAttribute('aria-pressed') === 'true');
    const sheet = (layer.closest('.sh-place') ?? doc.documentElement).getBoundingClientRect();
    const pill = group.getBoundingClientRect();

    clearStrip();
    const strip = doc.createElement('div');
    strip.className = 'thumb-strip';
    const segs = buttons.map((button, i): Seg => {
      const el = doc.createElement('div');
      el.className = 'thumb-seg';
      const icon = button.querySelector('svg')?.cloneNode(true);
      if (icon) el.append(icon);
      const label = doc.createElement('span');
      label.textContent = button.getAttribute('aria-label') ?? '';
      el.append(label);
      el.toggleAttribute('data-current', i === current);
      el.toggleAttribute('data-disabled', button.disabled);
      strip.append(el);
      return { key: keyOf(button), el };
    });
    layer.append(strip);
    // The pitch as laid out (offsets ignore the rise animation's scale): thumb-switch.css narrows segments on the smallest phones.
    const pitch = segs[1]!.el.offsetLeft - segs[0]!.el.offsetLeft;
    const top = pill.top - GAP_PX - strip.offsetHeight;
    const left = placeStrip(xs[from]!, from, segs.length, pitch, sheet.left, sheet.right);
    strip.style.left = `${left}px`;
    strip.style.top = `${top}px`;

    gesture = {
      id: event.pointerId, group, segs, from, current, strip, x0: event.clientX, stripBottom: top + strip.offsetHeight,
      cols: [left + PAD_PX, pitch], band: [top - CANCEL_PX, pill.bottom + CANCEL_PX], hot: from, dim: false, slid: false
    };
    paint(gesture);
    try { group.setPointerCapture(event.pointerId); } catch { /* no capture: moves outside the pill still reach the bar */ }
  };

  const onMove = (event: PointerEvent): void => {
    const g = gesture;
    if (!g || event.pointerId !== g.id) return;
    const dim = event.clientY < g.band[0] || event.clientY > g.band[1];
    // The strip is clamped to the sheet, so at touchdown the finger may sit under another column: only a real slide
    // hands it the pick, and below the strip a slide never lights a segment on the side it moved away from.
    const dx = event.clientX - g.x0, onStrip = event.clientY < g.stripBottom - HYSTERESIS_PX;
    g.slid ||= Math.abs(dx) >= SLIDE_PX || onStrip;
    const under = g.slid ? pickAt(event.clientX, g.cols[0], g.cols[1], g.segs.length, g.hot) : g.hot;
    const hot = !onStrip && (under - g.from) * dx < 0 ? g.from : under;
    if (hot !== g.hot && !dim) try { win.navigator.vibrate?.(15); } catch { /* no haptics: the strip shows it */ }
    if (hot === g.hot && dim === g.dim) return;
    g.hot = hot;
    g.dim = dim;
    paint(g);
  };

  const onUp = (event: PointerEvent): void => {
    const g = gesture;
    if (!g || event.pointerId !== g.id) return;
    end();
    if (!g.dim && g.hot !== g.current) {
      // The bar can be rebuilt while the finger is down.
      const key = g.segs[g.hot]!.key;
      const live = [...bar.querySelectorAll<HTMLButtonElement>(ALL_BUTTONS)].find(b => keyOf(b) === key);
      if (key && live && !live.disabled && !live.hidden && select(key)) {
        g.segs.forEach((s, i) => s.el.toggleAttribute('data-current', i === g.hot));
      }
    }
    trailingUntil = performance.now() + GHOST_CLICK_MS;
    if (g.dim) { clearStrip(); return; }
    g.strip.setAttribute('data-closing', '');
    lingerTimer = setTimeout(clearStrip, LINGER_MS);
  };

  /** A cancel, the pill losing capture, or a resize: no change. A rebuilt pill's lost capture goes to the document, and the lift still commits. */
  const onCancel = (event: Event): void => {
    if (!gesture || (event instanceof PointerEvent && event.pointerId !== gesture.id)) return;
    // Taking capture from the touched button fires its own lostpointercapture: only the pill's counts.
    if (event.type === 'lostpointercapture' && event.target !== gesture.group) return;
    end();
    clearStrip();
  };
  const onContextMenu = (event: Event): void => { if (gesture) event.preventDefault(); };

  // Moves and the lift are heard on the document: a captured pill that is rebuilt mid-gesture no longer bubbles to the bar.
  const docListeners = [['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onCancel], ['lostpointercapture', onCancel]] as const;
  bar.addEventListener('pointerdown', onDown);
  bar.addEventListener('click', onClick, true);
  bar.addEventListener('contextmenu', onContextMenu);
  for (const [type, listener] of docListeners) doc.addEventListener(type, listener as EventListener, true);
  win.addEventListener('resize', onCancel);
  return () => {
    bar.removeEventListener('pointerdown', onDown);
    bar.removeEventListener('click', onClick, true);
    bar.removeEventListener('contextmenu', onContextMenu);
    for (const [type, listener] of docListeners) doc.removeEventListener(type, listener as EventListener, true);
    win.removeEventListener('resize', onCancel);
    gesture = null;
    clearStrip();
  };
}
