import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { ROW_FIELDS } from '../features/controls/field-overlays';
import { setSingleKeysEnabled, singleKeysEnabled } from '../features/controls/single-keys';
import { RIDGE_EXPERIMENTAL_LABEL } from '../features/ridge/ridge-status';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import { Glyph, type GlyphId } from '../ui/glyphs';
import { loadGlossary } from '../ui/term-tip';

/** One thing on the screen: its mark as drawn there (a glyph, or the text it carries), its name and its keys. */
interface HelpRow {
  readonly glyph?: GlyphId; readonly mark?: string; readonly name: string; readonly badge?: string; readonly keys?: string;
  /** Reached by its keys alone, so a touch screen leaves the row out. */
  readonly keyed?: true;
  /** Its keys work with single-key shortcuts off (arrows, Escape, modified keys). */
  readonly always?: true;
}

const channel = (key: 'clouds' | 'rain' | 'isobars' | 'convergenceLines' | 'wind'): HelpRow => {
  const record = WEATHER_CHANNELS[key];
  return { glyph: record.glyph, name: record.shortLabel, badge: record.experimental ? RIDGE_EXPERIMENTAL_LABEL : undefined, keys: record.shortcut };
};

const fieldRow = (field: (typeof ROW_FIELDS)[number]): HelpRow => {
  const record = fieldButton(field);
  return { glyph: field === 'star-rating' ? 'star' : record.glyph, name: record.title, badge: record.experimental ? RIDGE_EXPERIMENTAL_LABEL : undefined, keys: record.shortcut };
};

/**
 * The `?` sheet: a legend of the screen, group by group as it lies there, each mark with its name and key
 * (`app/shortcuts.ts` acts on them); a Field's or overlay's letter comes from its own record.
 */
const HELP_GROUPS: readonly { readonly title: string; readonly rows: readonly HelpRow[] }[] = [
  { title: 'Map', rows: [
    { glyph: 'aim', name: 'Point forecast', keys: 'F' },
    { glyph: 'search', name: 'Search', keys: '/' },
    { glyph: 'locate', name: 'Locate' },
    { mark: '3D', name: 'Terrain' },
    { glyph: 'orbit', name: 'Rotate and tilt', keys: 'Shift + arrows', always: true },
    { glyph: 'peek', name: 'Bare terrain', keys: 'P or hold Space' },
    { glyph: 'model', name: 'Model', keys: 'M' },
    { glyph: 'plus', name: 'Zoom', keys: '+ / −', keyed: true },
    { glyph: 'map', name: 'Map style', keys: '[ / ]' },
    { mark: 'km', name: 'Units', keys: 'U' },
    { glyph: 'settings', name: 'Settings' },
    { mark: '?', name: 'Help', keys: '?', keyed: true }
  ] },
  { title: 'Fields', rows: [
    ...ROW_FIELDS.map(fieldRow),
    { glyph: 'info', name: 'Opacity', keys: ', / .', keyed: true },
    { glyph: 'back', name: 'Last Field', keys: 'V', keyed: true },
    { glyph: 'peek', name: 'Hide Field', keys: 'H', keyed: true },
    channel('clouds'), channel('rain'),
    { glyph: 'field', name: 'Layers' },
    ...ROW_FIELDS.includes('thermal-velocity') ? [] : [fieldRow('thermal-velocity')],
    channel('isobars'), channel('convergenceLines'),
    ...AIRSPACE_TAG ? [{ glyph: 'airspace', name: 'Airspace', keys: 'Z' } as const] : [],
    { glyph: 'ascent', name: 'Ascent only', keys: 'S' }
  ] },
  { title: 'Wind', rows: [
    { mark: 'TOL', name: 'Top of lift' },
    { mark: 'SFC', name: 'Surface' },
    channel('wind'),
    { mark: 'AGL', name: 'AGL or MSL', keys: 'A' }
  ] },
  { title: 'Time', rows: [
    { glyph: 'day', name: 'Hour', keys: '← / →', keyed: true, always: true },
    { glyph: 'days', name: 'Day', keys: 'Page Up / Page Down', keyed: true, always: true }
  ] },
  { title: 'Place', rows: [
    { glyph: 'wind', name: 'Day wind' },
    { glyph: 'windgram', name: 'Windgram', keys: 'Enter, 1 / 3' },
    { glyph: 'sounding', name: 'Sounding' },
    { glyph: 'meteogram', name: 'Meteogram' },
    { glyph: 'models', name: 'Models' },
    { glyph: 'terrain', name: 'Ground heights' },
    { glyph: 'launch', name: 'Glide' },
    { glyph: 'star-outline', name: 'Save' },
    { glyph: 'close', name: 'Close', keys: 'Esc', keyed: true, always: true }
  ] },
  { title: 'Route', rows: [
    { glyph: 'route-planner', name: 'Route planner', keys: 'X' },
    { glyph: 'undo', name: 'Undo, delete point', keys: 'Ctrl+Z / Delete', keyed: true, always: true }
  ] }
];

/** The body of the `?` sheet, with the switch that turns single-character keys off (WCAG 2.1.4). */
export function Help() {
  const [enabled, setEnabled] = useState(singleKeysEnabled);
  const [TermsSection, setTermsSection] = useState<(() => JSX.Element) | null>(null);
  useEffect(() => {
    let alive = true;
    void loadGlossary().then(mod => { if (alive) setTermsSection(() => mod.HelpTerms); }, () => {});
    return () => { alive = false; };
  }, []);
  return (
    <div class="sh-help">
      {HELP_GROUPS.map(group => (
        <section key={group.title} aria-label={group.title} data-keyed={group.rows.every(row => row.keyed) ? '' : undefined}>
          <h3>{group.title}</h3>
          {group.rows.map(row => (
            <div key={row.name} class="sh-help-row" data-keyed={row.keyed ? '' : undefined}>
              <span class="sh-help-mark" aria-hidden="true">{row.glyph ? <Glyph id={row.glyph} width={18} height={18} /> : row.mark}</span>
              <b>{row.name}</b>
              {row.badge || row.keys ? <span class="sh-help-end">{row.badge ? <span class="exp-badge">{row.badge}</span> : null}{row.keys ? <kbd data-off={!enabled && !row.always ? '' : undefined}>{row.keys}</kbd> : null}</span> : null}
            </div>
          ))}
        </section>
      ))}
      {TermsSection ? <TermsSection /> : null}
      <button type="button" role="switch" class="more-row sh-help-keys" aria-checked={enabled} onClick={() => { setSingleKeysEnabled(!enabled); setEnabled(!enabled); }}>
        <span class="more-row-label">Single-key shortcuts</span><span class="switch" aria-hidden="true" />
      </button>
    </div>
  );
}
