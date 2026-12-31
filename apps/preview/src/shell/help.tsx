import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { SATELLITE_TILES } from '../features/map/basemap';
import { ROW_FIELDS } from '../features/controls/field-overlays';
import { setSingleKeysEnabled, singleKeysEnabled } from '../features/controls/single-keys';
import { RIDGE_EXPERIMENTAL_LABEL } from '../features/ridge/ridge-status';
import { fieldButton, WEATHER_CHANNELS } from '../layers/channels';
import { Glyph, type GlyphId } from '../ui/glyphs';
import { loadGlossary } from '../ui/term-tip';

/** `[name, glyphOrMark, keys?, flags?]` (`1` = keyed-only, `2` = works with single-key shortcuts off, `4` = text mark). */
type Row = readonly [name: string, icon: string, keys?: string, flags?: number, badge?: string];

const channel = (key: 'clouds' | 'rain' | 'isobars' | 'convergenceLines' | 'wind'): Row => {
  const r = WEATHER_CHANNELS[key];
  return [r.shortLabel, r.glyph, r.shortcut, 0, r.experimental ? RIDGE_EXPERIMENTAL_LABEL : undefined];
};

const fieldRow = (field: (typeof ROW_FIELDS)[number]): Row => {
  const r = fieldButton(field);
  return [r.title, field === 'star-rating' ? 'star' : r.glyph!, r.shortcut, 0, r.experimental ? RIDGE_EXPERIMENTAL_LABEL : undefined];
};

/**
 * The `?` sheet: a legend of the screen, group by group as it lies there, each mark with its name and key
 * (`app/shortcuts.ts` acts on them); a Field's or overlay's letter comes from its own record.
 */
const HELP_GROUPS: readonly (readonly [title: string, rows: readonly Row[]])[] = [
  ['Map', [
    ['Point forecast', 'aim', 'F'],
    ['Search', 'search', '/'],
    ['Locate', 'locate'],
    ['Terrain', '3D', undefined, 4],
    ['Rotate and tilt', 'orbit', 'Shift + arrows', 2],
    ['Bare terrain', 'peek', 'P or hold Space'],
    ['Model', 'model', 'M'],
    ['Zoom', 'plus', '+ / −', 1],
    ['Map style', 'map', '[ / ]'],
    ['Units', 'km', 'U', 4],
    ['Settings', 'settings'],
    ['Help', '?', '?', 5]
  ]],
  ['Fields', [
    ...ROW_FIELDS.map(fieldRow),
    ['Opacity', 'info', ', / .', 1],
    ['Last Field', 'back', 'V', 1],
    ['Hide Field', 'peek', 'H', 1],
    channel('clouds'), channel('rain'),
    ['Layers', 'field'],
    ...ROW_FIELDS.includes('thermal-velocity') ? [] : [fieldRow('thermal-velocity')],
    channel('isobars'), channel('convergenceLines'),
    ...SATELLITE_TILES ? [['Satellite', 'satellite', 'E'] as const] : [],
    ...AIRSPACE_TAG ? [['Airspace', 'airspace', 'Z'] as const] : [],
    ['Launches', 'launch'],
    ['Ascent only', 'ascent', 'S']
  ]],
  ['Wind', [
    ['Top of lift', 'TOL', undefined, 4],
    ['Surface', 'SFC', undefined, 4],
    channel('wind'),
    ['AGL or MSL', 'AGL', 'A', 4]
  ]],
  ['Time', [
    ['Hour', 'day', '← / →', 3],
    ['Day', 'days', 'Page Up / Page Down', 3]
  ]],
  ['Place', [
    ['Day wind', 'wind'],
    ['Windgram', 'windgram', 'Enter, 1 / 3'],
    ['Sounding', 'sounding'],
    ['Meteogram', 'meteogram'],
    ['Models', 'models'],
    ['Ground heights', 'terrain'],
    ['Glide', 'launch'],
    ['Save', 'star-outline'],
    ['Close', 'close', 'Esc', 3]
  ]],
  ['Route', [
    ['Route planner', 'route-planner', 'X'],
    ['Undo, delete point', 'undo', 'Ctrl+Z / Delete', 3]
  ]]
];

/** The body of the `?` sheet, with the switch that turns single-character keys off (WCAG 2.1.4). */
export function Help({ onGuide, guideLoading }: { readonly onGuide?: () => void; readonly guideLoading?: boolean } = {}) {
  const [enabled, setEnabled] = useState(singleKeysEnabled);
  const [TermsSection, setTermsSection] = useState<(() => JSX.Element) | null>(null);
  useEffect(() => {
    let alive = true;
    void loadGlossary().then(mod => { if (alive) setTermsSection(() => mod.HelpTerms); }, () => {});
    return () => { alive = false; };
  }, []);
  return (
    <div class="sh-help">
      {onGuide ? (
        <button id="help-guide" type="button" class="more-row" aria-haspopup="dialog" aria-busy={guideLoading || undefined} onClick={onGuide}>
          <Glyph id="book" width={20} height={20} />
          <span class="more-row-label">Guide</span>
        </button>
      ) : null}
      {HELP_GROUPS.map(([title, rows]) => (
        <section key={title} aria-label={title} data-keyed={rows.every(([, , , f = 0]) => f & 1) ? '' : undefined}>
          <h3>{title}</h3>
          {rows.map(([name, icon, keys, f = 0, badge]) => (
            <div key={name} class="sh-help-row" data-keyed={f & 1 ? '' : undefined}>
              <span class="sh-help-mark" aria-hidden="true">{f & 4 ? icon : <Glyph id={icon as GlyphId} width={18} height={18} />}</span>
              <b>{name}</b>
              {badge || keys ? <span class="sh-help-end">{badge ? <span class="exp-badge">{badge}</span> : null}{keys ? <kbd data-off={!enabled && !(f & 2) ? '' : undefined}>{keys}</kbd> : null}</span> : null}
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
