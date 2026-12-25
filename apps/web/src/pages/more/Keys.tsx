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
  { keys: ['Enter'], does: 'Charts of the launch' },
  { keys: ['C'], does: 'All charts' },
  { keys: ['G'], does: 'Glide' },
  { keys: ['X'], does: 'Route' },
  { keys: ['Ctrl Z'], does: 'Undo in the route' },
  { keys: ['Esc'], does: 'Back' },
  { keys: ['L'], does: 'Layers' },
  { keys: ['I'], does: 'Measured wind' },
  { keys: ['K'], does: 'Values on the map' },
  { keys: ['J'], does: 'Highest and lowest value' },
  { keys: ['V'], does: 'Last layer' },
  { keys: ['H'], does: 'Hide the layer' },
  { keys: ['Space'], does: 'Hide the layer while held' },
  { keys: [',', '.'], does: 'Opacity of the layer' },
  { keys: ['S'], does: 'Rising and sinking air' },
  { keys: ['W'], does: 'Wind on the map' },
  { keys: ['A'], does: 'Heights above the sea or launch' },
  { keys: ['Z'], does: 'Airspace' },
  { keys: ['E'], does: 'Satellite' },
  { keys: ['[', ']'], does: 'Map style' },
  { keys: ['M'], does: 'Forecast model' },
  { keys: ['+', '−'], does: 'Zoom' },
  { keys: ['Shift ←', 'Shift →', 'Shift ↑', 'Shift ↓'], does: 'Move the map' },
  { keys: ['U'], does: 'Metres or feet' },
  { keys: ['?'], does: 'This list' }
];
export const Keys = () => (
  <>
    <PageHead title="" />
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
