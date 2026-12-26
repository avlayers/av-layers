/** The keyboard shortcuts (shell/keys.ts). */
import { Icon, Switch } from '@av/ui';
import { define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { PageHead } from '../../parts/Head.tsx';

export const KEYS: readonly { readonly keys: readonly string[]; readonly does: string }[] = [
  { keys: ['←', '→'], does: 'Hour' },
  { keys: ['PgUp', 'PgDn'], does: 'Day' },
  { keys: ['N'], does: 'Now' },
  { keys: ['/'], does: 'Find' },
  { keys: ['F'], does: 'Forecast at the centre of the map' },
  { keys: ['B'], does: 'My launches' },
  { keys: ['Enter', 'C'], does: 'All pages of the launch' },
  { keys: ['G'], does: 'Glide' },
  { keys: ['X'], does: 'Route' },
  { keys: ['Ctrl Z'], does: 'Undo in the route' },
  { keys: ['Esc'], does: 'Back' },
  { keys: ['L'], does: 'Layers' },
  { keys: ['T', 'K', 'S'], does: 'Climb, stars, rising air' },
  { keys: ['W', 'R', 'O', 'I'], does: 'Wind, rain, cloud, pressure' },
  { keys: ['D'], does: 'Measured wind' },
  { keys: ['#'], does: 'Values on the map' },
  { keys: ['J'], does: 'Highest and lowest value' },
  { keys: ['V'], does: 'Previous layer' },
  { keys: ['H'], does: 'Hide the layer' },
  { keys: ['Space'], does: 'Hide the layer while held' },
  { keys: [',', '.'], does: 'Opacity of the layer' },
  { keys: ['A'], does: 'Heights above the sea or launch' },
  { keys: ['Z'], does: 'Airspace' },
  { keys: ['3'], does: '3D' },
  { keys: ['E'], does: 'Satellite' },
  { keys: ['[', ']'], does: 'Map style' },
  { keys: ['M'], does: 'Forecast model' },
  { keys: ['+', '−'], does: 'Zoom' },
  { keys: ['Shift ←', 'Shift →', 'Shift ↑', 'Shift ↓'], does: 'Move the map, turn in 3D' },
  { keys: ['U'], does: 'Metric or imperial' },
  { keys: ['?'], does: 'This list' }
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
      <Switch act="single-keys" label="Shortcuts without Ctrl" on={!S.hasNoLetterKeys}>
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
