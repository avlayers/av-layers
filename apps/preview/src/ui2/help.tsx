import { useState } from 'preact/hooks';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { ROW_FIELDS } from '../features/controls/field-overlays';
import { setSingleKeysEnabled, SHORTCUT_LIST, singleKeysEnabled } from '../features/controls/shortcut-list';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import { Glyph, type GlyphId } from '../ui/glyphs';

/** One thing on the screen: its mark as drawn there (a glyph, or the text it carries), its name and its keys. */
export interface HelpRow {
  readonly glyph?: GlyphId; readonly mark?: string; readonly name: string; readonly keys?: string;
  /** Reached by its keys alone, so a touch screen leaves the row out. */
  readonly keyed?: true;
}

const channel = (key: 'clouds' | 'rain' | 'isobars' | 'convergenceLines' | 'wind'): HelpRow => {
  const record = WEATHER_CHANNELS[key];
  return { glyph: record.glyph, name: record.shortLabel, keys: record.shortcut };
};

/**
 * The `?` sheet: a legend of the screen, group by group as it lies there, each mark with its name and key. Keys are
 * spelled as `SHORTCUT_LIST` spells them (help.test.ts holds the two together); a Field's or overlay's letter comes from its own record.
 */
export const HELP_GROUPS: readonly { readonly title: string; readonly rows: readonly HelpRow[] }[] = [
  { title: 'Map', rows: [
    { glyph: 'aim', name: 'Point forecast', keys: 'F' },
    { glyph: 'search', name: 'Search', keys: '/' },
    { glyph: 'locate', name: 'Locate' },
    { glyph: 'peek', name: 'Bare terrain', keys: 'P or hold Space' },
    { glyph: 'model', name: 'Model', keys: 'M' },
    { glyph: 'plus', name: 'Zoom', keys: '+ / −', keyed: true },
    { glyph: 'map', name: 'Map style', keys: '[ / ]' },
    { mark: 'km', name: 'Units', keys: 'U' }
  ] },
  { title: 'Fields', rows: [
    ...ROW_FIELDS.map((field): HelpRow => { const record = fieldButton(field); return { glyph: field === 'star-rating' ? 'star' : record.glyph, name: record.title, keys: record.shortcut }; }),
    { glyph: 'info', name: 'Opacity', keys: ', / .', keyed: true },
    { glyph: 'back', name: 'Last Field', keys: 'V', keyed: true },
    { glyph: 'peek', name: 'Hide Field', keys: 'H', keyed: true },
    channel('clouds'), channel('rain'), channel('isobars'), channel('convergenceLines'),
    ...AIRSPACE_TAG ? [{ glyph: 'airspace', name: 'Airspace', keys: 'Z' } as const] : [],
    { glyph: 'ascent', name: 'Ascent only', keys: 'S' }
  ] },
  { title: 'Wind', rows: [
    { mark: 'TOL', name: 'Top of lift' },
    { mark: 'SFC', name: 'Surface' },
    channel('wind'),
    { mark: 'AGL', name: 'AGL | MSL', keys: 'A' }
  ] },
  { title: 'Time', rows: [
    { glyph: 'day', name: 'Hour', keys: '← / →', keyed: true },
    { glyph: 'days', name: 'Day', keys: 'Page Up / Page Down', keyed: true }
  ] },
  { title: 'Place', rows: [
    { glyph: 'windgram', name: 'Windgram', keys: 'Enter, 1 / 3' },
    { glyph: 'sounding', name: 'Sounding' },
    { glyph: 'meteogram', name: 'Meteogram' },
    { glyph: 'models', name: 'Models' },
    { glyph: 'terrain', name: 'Ground heights' },
    { glyph: 'close', name: 'Close', keys: 'Esc', keyed: true }
  ] },
  { title: 'Route', rows: [
    { glyph: 'route-planner', name: 'Route planner', keys: 'X' },
    { glyph: 'undo', name: 'Undo, delete point', keys: 'Ctrl+Z / Delete', keyed: true }
  ] }
];

/** Whether single-character keys are off for `keys`: the list says which shortcuts are single characters; a Field's or overlay's own letter is one. */
const single = (keys: string): boolean => SHORTCUT_LIST.find(item => item.keys === keys)?.character ?? true;

/** The body of the `?` sheet, with the switch that turns single-character keys off (WCAG 2.1.4). */
export function Help() {
  const [enabled, setEnabled] = useState(singleKeysEnabled);
  return (
    <div class="u2-help">
      {HELP_GROUPS.map(group => (
        <section key={group.title} aria-label={group.title}>
          <h3>{group.title}</h3>
          {group.rows.map(row => (
            <div key={row.name} class="u2-help-row" data-keyed={row.keyed ? '' : undefined}>
              <span class="u2-help-mark" aria-hidden="true">{row.glyph ? <Glyph id={row.glyph} class={row.glyph === 'star' ? 'star-glyph' : undefined} width={18} height={18} /> : row.mark}</span>
              <b>{row.name}</b>
              {row.keys ? <kbd data-off={!enabled && single(row.keys) ? '' : undefined}>{row.keys}</kbd> : null}
            </div>
          ))}
        </section>
      ))}
      <button type="button" role="switch" class="more-row u2-help-keys" aria-checked={enabled} onClick={() => { setSingleKeysEnabled(!enabled); setEnabled(!enabled); }}>
        <span class="more-row-label">Single-key shortcuts</span><span class="switch" aria-hidden="true" />
      </button>
    </div>
  );
}
