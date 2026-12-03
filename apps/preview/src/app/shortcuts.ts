import { stepTheme } from '../themes/registry';
import type { PreviewCommands } from './preview-commands';
import type { PreviewStore } from '../stores/app-store';
import type { DismissStack } from './dismiss-stack';
import { ASCENT_OFF, MISSING_FIELD, NO_WIND, REFERENCE_OFF, rowField } from '../features/controls/field-overlays';

/** Focus inside these takes every key itself. */
const TYPING = 'input,select,textarea,[contenteditable],[contenteditable] *,[role="slider"],[role="radio"]';
const OPACITY_STEP = 0.1;

interface ShortcutOptions {
  readonly root: HTMLElement;
  readonly signal: AbortSignal;
  readonly store: PreviewStore;
  readonly commands: PreviewCommands;
  /** Open popovers; Escape and a press outside close the top one. */
  readonly popovers: Pick<DismissStack, 'closeTop' | 'pressOutside'>;
  /** `back` goes one level: the Windgram to the card, the card to closed. */
  readonly point: { isOpen(): boolean; back(): void };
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
}

/** A pressed Latin letter, upper case, by its character, or by its key position on a non-Latin layout. */
function letterOf(event: KeyboardEvent): string | null {
  if (/^[a-z]$/i.test(event.key)) return event.key.toUpperCase();
  // Ctrl+Alt is AltGr: its character (ą, ć, a Cyrillic letter) is not the key's letter shortcut.
  if (event.ctrlKey && event.altKey) return null;
  return event.key.length === 1 && /^Key[A-Z]$/.test(event.code ?? '') ? event.code.slice(3) : null;
}

/**
 * Keyboard shortcuts and outside-press dismissal; `SHORTCUT_LIST` names every key. Escape closes
 * the top popover, then goes back one level on the point. Single-character keys (fields, layers, units, opacity, peek, search,
 * themes, the point view) can be turned off from the `?` list; Escape, the arrows (hours) and Page
 * Up/Down (days) always work. A key whose target this view lacks says why. Closing a point opened
 * from the keyboard returns focus to where F was pressed.
 */
export function installShortcuts(options: ShortcutOptions): void {
  const { root, commands, point } = options;
  const intent = () => options.store.view.intent.value;
  const forecast = () => options.store.view.forecast.value;
  const hint = (text: string) => options.hint?.(text);
  const listen = { signal: options.signal };
  let spacePeek = false, pointOpener: HTMLElement | null = null;
  // Escape inside the card's own controls belongs to them; on the card itself (where F puts focus) it closes the card.
  const insidePointBody = (target: EventTarget | null) => {
    const body = root.querySelector('#point-body');
    return !!body && target !== body && target instanceof Node && body.contains(target);
  };
  const endSpacePeek = () => { if (spacePeek) { spacePeek = false; commands.setPeeking(false); } };
  const hasField = (layer: 'thermal-velocity' | 'bl-convergence' | 'star-rating') => forecast().layers.some(option => option.id === layer);
  const togglePopover = (selector: string) => {
    const popover = root.querySelector<HTMLDetailsElement>(selector);
    if (!popover) return;
    popover.open = !popover.open;
    // The help list takes focus itself, so a stray Space cannot flip its switch.
    if (popover.open) (popover.querySelector<HTMLElement>('.shortcut-help-body, [aria-pressed="true"], button, input') ?? popover.querySelector<HTMLElement>('summary'))?.focus();
  };
  /** Single-character shortcuts; true when the key was one. */
  const character = (event: KeyboardEvent): boolean => {
    const key = event.key, letter = letterOf(event), cur = intent();
    if (key === '/') {
      const input = root.querySelector<HTMLElement>('#site-search-panel input');
      if (input) input.focus(); else root.querySelector<HTMLElement>('#site-search-open')?.click();
      return true;
    }
    if (key === '?') { togglePopover('#shortcut-help'); return true; }
    // The map canvas handles + and - itself while it has focus.
    if ((key === '+' || key === '=' || key === '-') && !(event.target instanceof Node && options.zoom?.owns(event.target))) {
      if (key === '-') options.zoom?.out(); else options.zoom?.in();
      return true;
    }
    if (key === '[' || key === ']') { commands.setTheme(stepTheme(cur.theme, key === ']' ? 1 : -1)); return true; }
    if (key === ',' || key === '.') { commands.setOpacity(Math.round((cur.opacity + (key === '.' ? OPACITY_STEP : -OPACITY_STEP)) * 100) / 100); return true; }
    if ((key === '1' || key === '3') && point.isOpen()) { commands.setPointViewMode?.(key === '3' ? '3d' : '1d'); return true; }
    switch (letter) {
      case 'P': spacePeek = false; commands.setPeeking(!cur.peeking); return true;
      case 'F': if (!event.repeat) { pointOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null; commands.forecastAtCenter(); } return true;
      case 'W': if (options.store.view.wind.value.supported) commands.toggleWeatherLayer('wind'); else hint(NO_WIND); return true;
      case 'I': commands.toggleWeatherLayer('isobars'); return true;
      case 'O': commands.toggleWeatherLayer('clouds'); return true;
      case 'R': commands.toggleWeatherLayer('rain'); return true;
      case 'H': commands.toggleWeatherLayer('lift'); return true;
      case 'L': commands.selectLayer('lift'); return true;
      case 'T': if (hasField('thermal-velocity')) commands.selectLayer('thermal-velocity'); else hint(MISSING_FIELD['thermal-velocity']); return true;
      case 'C': if (cur.customLayer === 'bl-w') return true; if (hasField('bl-convergence')) commands.selectLayer('bl-convergence'); else hint(MISSING_FIELD['bl-convergence']); return true;
      case 'K': if (hasField('star-rating')) commands.selectLayer('star-rating'); else hint(MISSING_FIELD['star-rating']); return true;
      case 'V': commands.selectPreviousField(); return true;
      case 'N': {
        // The switch says why it is off, as it does when pressed.
        const lines = root.querySelector<HTMLElement>('#toggle-convergence-lines');
        if (lines?.getAttribute('aria-disabled') === 'true') hint(lines.title); else commands.toggleWeatherLayer('convergenceLines');
        return true;
      }
      case 'A':
        if (cur.customLayer === null) commands.selectReference(cur.reference === 'agl' ? 'msl' : 'agl'); else hint(REFERENCE_OFF);
        return true;
      case 'S':
        if (rowField(cur.customLayer) === 'bl-convergence') commands.setAscentOnly(!cur.ascentOnly); else hint(ASCENT_OFF);
        return true;
      case 'U': commands.setUnits(cur.units === 'metric' ? 'imperial' : 'metric'); return true;
      case 'M': togglePopover('#model-picker'); return true;
      default: return false;
    }
  };

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      // Focus inside the closing popover returns to its summary instead of falling to <body>.
      if (options.popovers.closeTop(event.target)) event.preventDefault();
      else if (point.isOpen() && !insidePointBody(event.target)) {
        point.back();
        event.preventDefault();
        if (!point.isOpen()) {
          if (pointOpener?.isConnected) pointOpener.focus();
          pointOpener = null;
        }
      }
    }
    const target = event.target as HTMLElement | null;
    // AltGr arrives as Ctrl+Alt: it types `[`, `]` and `?` on many layouts, but never a letter shortcut.
    const altGr = event.ctrlKey && event.altKey && event.key.length === 1 && !/^[a-z]$/i.test(event.key);
    if (event.defaultPrevented || event.metaKey || ((event.altKey || event.ctrlKey) && !altGr) || target?.matches?.(TYPING)) return;
    // A focused button or popover summary takes Space and Enter; every other key stays a shortcut.
    const onButton = !!target?.matches?.('button, summary');
    if (event.code === 'Space') {
      if (onButton || options.singleKeys?.() === false) return;
      event.preventDefault();
      if (!event.repeat && !intent().peeking) { spacePeek = true; commands.setPeeking(true); }
      return;
    }
    const key = event.key;
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && !event.shiftKey) {
      if (options.stepFrame(key === 'ArrowRight' ? 1 : -1)) event.preventDefault();
      return;
    }
    if (key === 'PageUp' || key === 'PageDown') {
      if (options.stepDay?.(key === 'PageDown' ? 1 : -1)) event.preventDefault();
      return;
    }
    if (key === 'Enter' || options.singleKeys?.() === false) return;
    if (character(event)) event.preventDefault();
  }, listen);
  // The on-screen "Forecast at map center" button gets focus back the same way the F key does.
  document.addEventListener('click', event => {
    if (event.target instanceof HTMLElement && event.target.id === 'forecast-here') pointOpener = event.target;
  }, listen);
  document.addEventListener('keyup', event => { if (event.code === 'Space') endSpacePeek(); }, listen);
  window.addEventListener('blur', endSpacePeek, listen);
  document.addEventListener('pointerdown', event => { options.popovers.pressOutside(event.target); }, { ...listen, capture: true });
}
