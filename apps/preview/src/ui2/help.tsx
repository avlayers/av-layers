import { useState } from 'preact/hooks';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { ROW_FIELDS } from '../features/controls/field-overlays';
import { setSingleKeysEnabled, SHORTCUT_LIST, singleKeysEnabled } from '../features/controls/shortcut-list';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import type { PinnedBuild } from '@av/client';
import { Glyph, type GlyphId } from '../ui/glyphs';

/** One thing on the screen: its mark as drawn there (a glyph, or the text it carries), its name, what it does, and its keys. */
export interface HelpRow {
  readonly glyph?: GlyphId; readonly mark?: string; readonly name: string; readonly note?: string; readonly keys?: string;
  /** Reached by its keys alone, so a touch screen leaves the row out. */
  readonly keyed?: true;
}

const channel = (key: 'clouds' | 'rain' | 'isobars' | 'convergenceLines' | 'wind', note?: string): HelpRow => {
  const record = WEATHER_CHANNELS[key];
  return { glyph: record.glyph, name: record.shortLabel, note, keys: record.shortcut };
};

/**
 * The `?` sheet: everything on the screen, group by group as it lies there, each with the key that reaches it. Keys are
 * spelled as `SHORTCUT_LIST` spells them (help.test.ts holds the two together); a Field's or overlay's letter comes from its own record.
 */
export function helpGroups(build: PinnedBuild | null): readonly { readonly title: string; readonly note?: string; readonly rows: readonly HelpRow[] }[] {
  return [
    { title: 'Map', rows: [
      { glyph: 'aim', name: 'Tap the map', note: 'Forecast for that point', keys: 'F' },
      { glyph: 'wind-mini', name: 'Readout', note: 'Field and wind under the mouse, or at the ring as you pan' },
      { glyph: 'search', name: 'Search', note: 'Launches by name or nearby', keys: '/' },
      { glyph: 'locate', name: 'Locate', note: 'Go to where you are' },
      { glyph: 'peek', name: 'Peek', note: 'Bare terrain', keys: 'P or hold Space' },
      { glyph: 'model', name: 'Model', note: 'Which forecast draws', keys: 'M' },
      { glyph: 'plus', name: 'Zoom', keys: '+ / −', keyed: true },
      { glyph: 'map', name: 'Map style', note: 'Also in Settings', keys: '[ / ]' },
      { mark: 'km', name: 'Units', note: 'Metric or imperial, also in Settings', keys: 'U' }
    ] },
    { title: 'Fields', note: 'One draws at a time', rows: [
      ...ROW_FIELDS.map((field): HelpRow => { const record = fieldButton(field); return { glyph: field === 'star-rating' ? 'star' : record.glyph, name: record.title, note: record.detail(build), keys: record.shortcut }; }),
      { glyph: 'info', name: 'Key', note: 'Press the chosen Field again; opacity', keys: ', / .' },
      { glyph: 'back', name: 'Last Field', keys: 'V', keyed: true },
      { glyph: 'peek', name: 'Hide the Field', keys: 'H', keyed: true },
      channel('clouds'), channel('rain'),
      { glyph: 'field', name: 'Layers', note: 'CAPE, cloud base and the lines below' },
      channel('isobars'), channel('convergenceLines'),
      ...AIRSPACE_TAG ? [{ glyph: 'airspace', name: 'Airspace', keys: 'Z' } as const] : [],
      { glyph: 'ascent', name: 'Ascent only', note: 'Convergence without its sink', keys: 'S' }
    ] },
    { title: 'Wind', rows: [
      { mark: 'TOL', name: 'Top of lift', note: 'Wind where the lift ends' },
      { mark: '1k', name: 'Ladder', note: 'Wind at a height: drag, or press a rung' },
      { mark: 'SFC', name: 'Surface', note: 'Wind at the ground' },
      channel('wind', 'On or off; its style is in Layers'),
      { mark: 'AGL', name: 'AGL | MSL', note: 'Heights above the ground or sea level', keys: 'A' }
    ] },
    { title: 'Time', rows: [
      { glyph: 'day', name: 'Tape', note: 'Drag or scroll through the hours', keys: '← / →' },
      { glyph: 'star', name: 'Ribbon', note: 'Stars hour by hour; hatched is a hazard' },
      { glyph: 'days', name: 'Days', note: 'Press a day; the bracket is the tape in view', keys: 'Page Up / Page Down' },
      { mark: 'Now', name: 'Now', note: 'Back to the present hour' }
    ] },
    { title: 'Place', rows: [
      { glyph: 'windgram', name: 'Windgram', note: 'The day above the point', keys: 'Enter, 1 / 3' },
      { glyph: 'sounding', name: 'Sounding', note: 'The air at one hour' },
      { glyph: 'meteogram', name: 'Meteogram', note: 'The week at the ground' },
      { glyph: 'models', name: 'Models', note: 'Forecasts side by side' },
      { glyph: 'terrain', name: 'Ground heights', note: 'Launch, ground and the model\'s ground' },
      { glyph: 'close', name: 'Close or step back', keys: 'Esc', keyed: true }
    ] },
    { title: 'Route', rows: [
      { glyph: 'route-planner', name: 'Route planner', note: 'Press the map to add points', keys: 'X' },
      { glyph: 'undo', name: 'Undo, delete point', keys: 'Ctrl+Z / Delete' }
    ] }
  ];
}

/** Whether single-character keys are off for `keys`: the list says which shortcuts are single characters; a Field's or overlay's own letter is one. */
const single = (keys: string): boolean => SHORTCUT_LIST.find(item => item.keys === keys)?.character ?? true;

/** The body of the `?` sheet, with the switch that turns single-character keys off (WCAG 2.1.4). */
export function Help({ build }: { build: PinnedBuild | null }) {
  const [enabled, setEnabled] = useState(singleKeysEnabled);
  return (
    <div class="u2-help">
      {helpGroups(build).map(group => (
        <section key={group.title} aria-label={group.title}>
          <h3>{group.title}{group.note ? <span>{group.note}</span> : null}</h3>
          {group.rows.map(row => (
            <div key={row.name} class="u2-help-row" data-keyed={row.keyed ? '' : undefined}>
              <span class="u2-help-mark" aria-hidden="true">{row.glyph ? <Glyph id={row.glyph} class={row.glyph === 'star' ? 'star-glyph' : undefined} width={18} height={18} /> : row.mark}</span>
              <b>{row.name}</b>
              <span class="u2-help-note">{row.note}</span>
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
