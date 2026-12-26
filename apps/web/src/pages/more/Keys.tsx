/** The keyboard shortcuts (shell/keys.ts). */
import { Icon, Switch } from '@av/ui';
import { define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { PageHead } from '../../parts/Head.tsx';

export const KEYS: readonly { readonly keys: readonly string[]; readonly does: string }[] = [
  { keys: ['←', '→'], does: 'Hour' },
  { keys: ['PgUp', 'PgDn'], does: 'Day' },
  { keys: ['N'], does: 'Now' },
  { keys: ['/'], does: 'Search' },
  { keys: ['F'], does: 'Forecast at the centre of the map' },
  { keys: ['B'], does: 'Saved launches' },
  { keys: ['Enter', 'C'], does: 'All charts of the launch' },
  { keys: ['G'], does: 'Glide' },
  { keys: ['X'], does: 'Route' },
  { keys: ['Ctrl Z'], does: 'Undo (route)' },
  { keys: ['Esc'], does: 'Back' },
  { keys: ['L'], does: 'Layers' },
  { keys: ['T', 'K', 'S'], does: 'Thermals, star rating, vertical velocity' },
  { keys: ['W', 'R', 'O', 'I'], does: 'Wind, rain, clouds, isobars' },
  { keys: ['#'], does: 'Point values' },
  { keys: ['J'], does: 'Maximum and minimum' },
  { keys: ['V'], does: 'Previous layer' },
  { keys: ['H'], does: 'Hide the layer' },
  { keys: ['Space'], does: 'Hide the layer while held' },
  { keys: [',', '.'], does: 'Layer opacity' },
  { keys: ['A'], does: 'Altitudes MSL or above launch' },
  { keys: ['Z'], does: 'Airspace' },
  { keys: ['3'], does: '3D' },
  { keys: ['E'], does: 'Satellite' },
  { keys: ['[', ']'], does: 'Map style' },
  { keys: ['M'], does: 'Forecast model' },
  { keys: ['+', '−'], does: 'Zoom' },
  { keys: ['Shift ←', 'Shift →', 'Shift ↑', 'Shift ↓'], does: 'Pan the map, rotate in 3D' },
  { keys: ['U'], does: 'Metric or imperial units' },
  { keys: ['?'], does: 'Keyboard shortcuts' }
];
export const Keys = () => (
  <>
    <PageHead />
    <div class="keys" data-scroll>
      <dl>
        {KEYS.map(({ keys, does }) => (
          <div key={does}>
            <dt>
              {keys.map(key => (
                <kbd key={key}>{key}</kbd>
              ))}
            </dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
      <Switch act="single-keys" label="Shortcuts: single keys" on={!S.hasNoLetterKeys}>
        <Icon id="kbd" size="lg" />
        Shortcuts
      </Switch>
    </div>
  </>
);
define({
  'single-keys'() {
    S.hasNoLetterKeys = !S.hasNoLetterKeys;
  }
});
