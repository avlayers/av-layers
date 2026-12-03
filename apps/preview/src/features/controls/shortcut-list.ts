/**
 * Every keyboard shortcut, as the `?` list shows it. `app/shortcuts.ts` acts on them; Field and
 * Layers buttons show their own key from `layers/channels.ts`, which uses the same letters.
 * Single-character keys can be turned off (WCAG 2.1.4); the rest always work.
 */
export const SHORTCUT_LIST: readonly { readonly keys: string; readonly action: string; readonly character: boolean }[] = [
  { keys: 'L / T / C / K', action: 'Field: Lift / Climb / Convergence / Stars', character: true },
  { keys: 'V', action: 'The Field before this one', character: true },
  { keys: 'H', action: 'Hide or show the Field', character: true },
  { keys: 'N', action: 'Convergence lines', character: true },
  { keys: 'W / O / R / I', action: 'Wind / clouds / rain / isobars', character: true },
  { keys: 'A', action: 'Lift above ground or sea level', character: true },
  { keys: 'S', action: 'Ascent only: hide sink (Convergence)', character: true },
  { keys: ', / .', action: 'Field opacity down / up', character: true },
  { keys: 'U', action: 'Metric or imperial units', character: true },
  { keys: 'M', action: 'Choose the forecast model', character: true },
  { keys: '[ / ]', action: 'Previous / next map style', character: true },
  { keys: 'P or hold Space', action: 'Peek at bare terrain', character: true },
  { keys: 'F', action: 'Forecast at the map centre', character: true },
  { keys: 'X', action: 'Route planner', character: true },
  { keys: 'Ctrl+Z / Delete', action: 'Route: undo / delete the selected turnpoint', character: false },
  { keys: '/', action: 'Search launches', character: true },
  { keys: 'Enter, 1 / 3', action: 'Open the Windgram: day / 3 days', character: true },
  { keys: '+ / −', action: 'Zoom in / out', character: true },
  { keys: '← / →', action: 'Previous / next hour', character: false },
  { keys: 'Page Up / Page Down', action: 'Same hour the day before / after', character: false },
  { keys: '?', action: 'This list', character: true },
  { keys: 'Esc', action: 'Close a menu, or step back from the Windgram to the card, then close it', character: false }
];

const KEY = 'preview-single-keys';

/** Whether single-character shortcuts are on: on unless the pilot turned them off on this device. */
export function singleKeysEnabled(): boolean {
  try { return globalThis.localStorage?.getItem(KEY) !== '0'; } catch { return true; }
}

export function setSingleKeysEnabled(enabled: boolean): void {
  try { globalThis.localStorage?.setItem(KEY, enabled ? '1' : '0'); } catch { /* the choice lasts this page only */ }
}
