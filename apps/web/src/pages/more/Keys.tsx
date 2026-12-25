/** Shortcut keys (shell/keys.ts), the ones for the hour first. */
import { Icon, Switch } from '@av/ui';
import { define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { PageHead } from '../../parts/Head.tsx';

export const KEYS: readonly { readonly keys: readonly string[]; readonly does: string }[] = [
  { keys: ['←', '→'], does: 'Hour' },
  { keys: ['PgUp', 'PgDn'], does: 'Day' },
  { keys: ['N'], does: 'Now' },
  { keys: ['/'], does: 'Find' },
  { keys: ['F'], does: 'Forecast in the middle of the map' },
  { keys: ['B'], does: 'My launches' },
  { keys: ['Enter'], does: 'Charts for the open launch' },
  { keys: ['C'], does: 'Every chart' },
  { keys: ['G'], does: 'Glide' },
  { keys: ['X'], does: 'Route' },
  { keys: ['Ctrl Z'], does: 'Undo in the route' },
  { keys: ['Esc'], does: 'Back' },
  { keys: ['L'], does: 'Layers' },
  { keys: ['I'], does: 'Live wind' },
  { keys: ['K'], does: 'Numbers on the map' },
  { keys: ['J'], does: 'Highest and lowest' },
  { keys: ['V'], does: 'Last layer' },
  { keys: ['H'], does: 'Hide the layer' },
  { keys: ['Space'], does: 'Bare map while held' },
  { keys: [',', '.'], does: 'Fade the layer' },
  { keys: ['S'], does: 'Rising and sinking air' },
  { keys: ['W'], does: 'Wind on the map' },
  { keys: ['A'], does: 'Heights above sea or launch' },
  { keys: ['Z'], does: 'Airspace' },
  { keys: ['E'], does: 'Satellite' },
  { keys: ['[', ']'], does: 'Map look' },
  { keys: ['M'], does: 'Forecast model' },
  { keys: ['+', '−'], does: 'Zoom' },
  { keys: ['U'], does: 'Metres or feet' },
  { keys: ['?'], does: 'These keys' }
];
export const Keys = () => (
  <>
    <PageHead title="" />
    <div class="keys" data-scroll>
      <dl style={{ '--rows': String(Math.ceil(KEYS.length / 2)) }}>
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
      <Switch act="single-keys" label="Single keys work" on={!S.keysOff}>
        <Icon id="kbd" size={24} weight={2} />
        Single keys
      </Switch>
    </div>
  </>
);
define({
  'single-keys'() {
    S.keysOff = !S.keysOff;
  }
});
