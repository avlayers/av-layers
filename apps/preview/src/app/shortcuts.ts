import { stepTheme } from '../themes/registry';
import { withBaseSystem } from '../platform/units';
import type { PreviewCommands } from './preview-commands';
import type { PreviewStore } from '../stores/app-store';
import type { DismissStack } from './dismiss-stack';
import { NO_WIND, referenceOff } from '../features/controls/field-overlays';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { closeSnowglobe, snowglobeOpen, snowglobeZoom } from './snowglobe-state';
import { SATELLITE_TILES } from '../features/map/basemap';
import { online } from '../platform/network';

/** Focus inside these takes every key itself. */
const TYPING = 'input,select,textarea,[contenteditable],[contenteditable] *,[role="slider"]';
/** Interactive controls and open dialogs/details own Enter. */
const INTERACTIVE = 'button,summary,a[href],[role="button"],[role="link"],[role="option"],[role="menuitem"],[role="tab"],[role="switch"],[role="dialog"],details[open]';
const OPACITY_STEP = 0.1;

interface ShortcutOptions {
  readonly root: HTMLElement;
  readonly signal: AbortSignal;
  readonly store: PreviewStore;
  readonly commands: PreviewCommands;
  /** Open popovers; Escape and a press outside close the top one. */
  readonly popovers: Pick<DismissStack, 'closeTop' | 'pressOutside' | 'open'>;
  /** `back` goes one level: full screen to the Windgram, the Windgram to the card, the card to closed. */
  readonly point: { isOpen(): boolean; back(): void; isFull?(): boolean };
  /** Steps the selected frame by ±1, or returns false when no live build is shown. */
  readonly stepFrame: (step: -1 | 1) => boolean;
  /** Moves to the same hour a day earlier or later, or returns false when no live build is shown. */
  readonly stepDay?: (step: -1 | 1) => boolean;
  /** Says briefly, on screen and to screen readers, why a key did nothing. */
  readonly hint?: (text: string) => void;
  /** Zooms the map one step; `owns` says the map canvas has the key and zooms itself. */
  readonly zoom?: { in(): void; out(): void; owns(target: Node): boolean };
  /** Whether single-character keys are on; Escape, the arrows and Page Up/Down always work. */
  readonly singleKeys?: () => boolean;
  /** The route planner's keys: Escape cancels a drag or stroke, then clears the selected turnpoint; `key` takes undo and delete while it is open. */
  readonly route?: { escape(): boolean; key(event: KeyboardEvent): boolean };
  /** While true (the download view), only Escape, search, zoom, F and X act: the forecast's chrome is away. */
  readonly downloading?: () => boolean;
}

/** A pressed Latin letter, upper case, by its character, or by its key position on a non-Latin layout. */
function letterOf(event: KeyboardEvent): string | null {
  if (/^[a-z]$/i.test(event.key)) return event.key.toUpperCase();
  // Ctrl+Alt is AltGr: its character (ą, ć, a Cyrillic letter) is not the key's letter shortcut.
  if (event.ctrlKey && event.altKey) return null;
  return event.key.length === 1 && /^Key[A-Z]$/.test(event.code ?? '') ? event.code.slice(3) : null;
}

/**
 * Keyboard shortcuts and outside-press dismissal; the `?` sheet (`shell/help.tsx`) names every key. Escape closes
 * the top popover, then goes back one level on the point. Single-character keys (fields, layers, units, opacity, peek, search,
 * themes, the point view) can be turned off from the `?` sheet; Escape, the arrows (hours) and Page
 * Up/Down (days) always work. A key whose target this view lacks says why. Closing a point opened
 * from the keyboard returns focus to where F was pressed.
 */
export function installShortcuts(options: ShortcutOptions): void {
  const { root, commands, point, popovers, store: { view }, zoom, route, stepFrame, stepDay, singleKeys, downloading } = options;
  const intent = () => view.intent.value;
  const hint = (text: string) => options.hint?.(text);
  const listen = { signal: options.signal };
  const on = <K extends keyof DocumentEventMap>(type: K, fn: (event: DocumentEventMap[K]) => void, capture?: boolean) =>
    document.addEventListener(type, fn, capture ? { ...listen, capture: true } : listen);
  const isTyping = (target: EventTarget | null) => !!(target as Element | null)?.matches?.(TYPING);
  const ownsTarget = (target: EventTarget | null) => target instanceof Node && !!zoom?.owns(target);
  const stepX = (key: string) => stepFrame(key === 'ArrowRight' ? 1 : -1);
  let spacePeek = false, pointOpener: HTMLElement | null = null;
  // Escape inside the card's own controls belongs to them; on the card itself (where F puts focus) it closes the card.
  const insidePointBody = (target: EventTarget | null) => {
    const body = root.querySelector('#point-body');
    return !!body && target !== body && target instanceof Node && body.contains(target);
  };
  const endSpacePeek = () => { if (spacePeek) { spacePeek = false; commands.setPeeking(false); } };
  const togglePopover = (selector: string) => {
    const popover = root.querySelector<HTMLDetailsElement>(selector);
    if (!popover) return;
    popover.open = !popover.open;
    // The list takes focus on its choice, so the arrow keys start there.
    if (popover.open) (popover.querySelector<HTMLElement>('[aria-pressed="true"], button, input') ?? popover.querySelector<HTMLElement>('summary'))?.focus();
  };
  /** Single-character shortcuts; true when the key was one. */
  const character = (event: KeyboardEvent): boolean => {
    const key = event.key, letter = letterOf(event), cur = intent();
    if (key === '/') {
      const input = root.querySelector<HTMLElement>('#site-search-panel input');
      if (input) input.focus(); else root.querySelector<HTMLElement>('#site-search-open')?.click();
      return true;
    }
    if (key === '?') { root.querySelector<HTMLElement>('#help-open')?.click(); return true; }
    // The map canvas handles + and - itself while it has focus.
    if ((key === '+' || key === '=' || key === '-') && !ownsTarget(event.target)) {
      if (key === '-') zoom?.out(); else zoom?.in();
      return true;
    }
    if (key === '[' || key === ']') { commands.setTheme(stepTheme(cur.theme, key === ']' ? 1 : -1)); return true; }
    if (key === ',' || key === '.') { commands.setOpacity(Math.round((cur.opacity + (key === '.' ? OPACITY_STEP : -OPACITY_STEP)) * 100) / 100); return true; }
    if ((key === '1' || key === '3') && point.isOpen()) { commands.setPointViewMode?.(key === '3' ? '3d' : '1d'); return true; }
    switch (letter) {
      case 'P': spacePeek = false; commands.setPeeking(!cur.peeking); return true;
      case 'F': if (!event.repeat) { pointOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null; commands.forecastAtCenter(); } return true;
      case 'W': if (view.wind.value.supported) commands.toggleWeatherLayer('wind'); else hint(NO_WIND); return true;
      case 'I': commands.toggleWeatherLayer('isobars'); return true;
      case 'O': commands.toggleWeatherLayer('clouds'); return true;
      case 'R': commands.toggleWeatherLayer('rain'); return true;
      case 'H': commands.toggleWeatherLayer('lift'); return true;
      case 'L': commands.selectLayer('lift'); return true;
      case 'T': commands.selectLayer('thermal-velocity'); return true;
      case 'C': commands.selectLayer('bl-convergence'); return true;
      case 'K': commands.selectLayer('star-rating'); return true;
      case 'V': commands.selectPreviousField(); return true;
      case 'X': commands.toggleRoute(); return true;
      case 'N': commands.toggleWeatherLayer('convergenceLines'); return true;
      case 'A': {
        const pt = view.point?.value;
        const ribbonWind = Boolean(pt?.open && pt.windOpen && !pt.expanded && !pt.failed && !pt.outside);
        const off = referenceOff(
          cur.customLayer,
          (cur.windVisible && view.wind.value.supported) || ribbonWind,
          typeof cur.windHeight === 'number',
          cur.ridge || Boolean(cur.xcDistance)
        );
        if (off === null) commands.selectReference(cur.reference === 'agl' ? 'msl' : 'agl'); else hint(off);
        return true;
      }
      case 'S': commands.setAscentOnly(!cur.ascentOnly); return true;
      case 'E': if (SATELLITE_TILES) { if (!cur.satelliteVisible && online.peek() === false) hint('Offline: satellite unavailable'); commands.setSatellite(!cur.satelliteVisible); } return Boolean(SATELLITE_TILES);
      case 'Z': if (AIRSPACE_TAG) commands.setAirspace(!cur.airspaceVisible); return Boolean(AIRSPACE_TAG);
      case 'U': commands.setUnits(withBaseSystem(cur.units, cur.units.system === 'metric' ? 'imperial' : 'metric')); return true;
      case 'M': togglePopover('#model-picker'); return true;
      default: return false;
    }
  };

  // A modal owns its keys, including arrows in capture and route editing in bubble.
  const modalOpen = () => document.querySelector?.('[role="dialog"][aria-modal="true"]');
  // MapLibre's keyboard handler pans on ←/→ before the event bubbles to document; claim them first when the map has focus.
  on('keydown', event => {
    const key = event.key;
    if (event.defaultPrevented || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || downloading?.() || modalOpen()) return;
    if ((key !== 'ArrowLeft' && key !== 'ArrowRight') || isTyping(event.target) || !ownsTarget(event.target)) return;
    if (stepX(key)) { event.preventDefault(); event.stopPropagation(); }
  }, true);

  on('keydown', event => {
    const key = event.key;
    if (key !== 'Escape' && modalOpen()) return;
    if (key === 'Escape' && !event.defaultPrevented) {
      // Focus inside the closing popover returns to its summary instead of falling to <body>.
      if (popovers.closeTop(event.target)) { event.preventDefault(); return; }
      if (snowglobeOpen.peek()) { closeSnowglobe(); event.preventDefault(); return; }
      if (route?.escape()) event.preventDefault();
      // A full-screen Windgram steps back from inside its chart too.
      else if (point.isOpen() && (!insidePointBody(event.target) || point.isFull?.())) {
        point.back();
        event.preventDefault();
        if (!point.isOpen()) {
          if (pointOpener?.isConnected) pointOpener.focus();
          pointOpener = null;
        }
      }
    }
    if (snowglobeOpen.peek()) {
      const target = event.target as HTMLElement | null;
      const altGr = event.ctrlKey && event.altKey && key.length === 1 && !/^[a-z]$/i.test(key);
      if (event.defaultPrevented || event.metaKey || ((event.altKey || event.ctrlKey) && !altGr) || isTyping(target)) return;
      if ((key === 'ArrowLeft' || key === 'ArrowRight') && !event.shiftKey && target?.tagName !== 'CANVAS') {
        if (stepX(key)) event.preventDefault();
        return;
      }
      if (key === 'PageUp' || key === 'PageDown') {
        if (stepDay?.(key === 'PageDown' ? 1 : -1)) event.preventDefault();
        return;
      }
      if (key === '+' || key === '=' || key === '-') {
        const zoomFn = snowglobeZoom.peek();
        if (zoomFn) { zoomFn(key === '-' ? 1.18 : 0.85); event.preventDefault(); }
      }
      return;
    }
    if (!event.defaultPrevented && route?.key(event)) { event.preventDefault(); return; }
    const target = event.target as HTMLElement | null;
    // AltGr arrives as Ctrl+Alt: it types `[`, `]` and `?` on many layouts, but never a letter shortcut.
    const altGr = event.ctrlKey && event.altKey && key.length === 1 && !/^[a-z]$/i.test(key);
    if (event.defaultPrevented || event.metaKey || ((event.altKey || event.ctrlKey) && !altGr) || isTyping(target)) return;
    if (downloading?.() && !['/', '+', '=', '-'].includes(key) && !['F', 'X'].includes(letterOf(event) ?? '')) return;
    if (event.code === 'Space') {
      // A focused button or popover summary takes Space; every other key stays a shortcut.
      if (target?.matches?.('button, summary') || singleKeys?.() === false) return;
      event.preventDefault();
      if (!event.repeat && !intent().peeking) { spacePeek = true; commands.setPeeking(true); }
      return;
    }
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && !event.shiftKey) {
      if (stepX(key)) event.preventDefault();
      return;
    }
    if (key === 'PageUp' || key === 'PageDown') {
      if (stepDay?.(key === 'PageDown' ? 1 : -1)) event.preventDefault();
      return;
    }
    if (key === 'Enter') {
      const pt = view.point?.value, fc = view.forecast?.value;
      if (!popovers.open.length && !document.querySelector?.('[role="dialog"]') && !target?.closest?.(INTERACTIVE) && pt?.open && !pt.expanded && !fc?.expired && fc?.pendingModel == null) {
        event.preventDefault();
        commands.pointAction?.('windgram');
      }
      return;
    }
    if (singleKeys?.() === false) return;
    if (character(event)) event.preventDefault();
  });
  // The on-screen "Forecast at map centre" button gets focus back the same way the F key does.
  on('click', event => {
    if (event.target instanceof HTMLElement && event.target.id === 'forecast-here') pointOpener = event.target;
  });
  on('keyup', event => { if (event.code === 'Space') endSpacePeek(); });
  window.addEventListener('blur', endSpacePeek, listen);
  on('pointerdown', event => { popovers.pressOutside(event.target); }, true);
}
