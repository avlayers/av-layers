/** Plays the forecast from the current hour to the end of the last day. */
import type { IconSize } from '@av/tokens';
import { Icon } from '@av/ui';
import { S } from '../core/state.ts';

export const PlayButton = ({ size = 'md' }: { readonly size?: IconSize }) => (
  <button class="play" data-act="play" aria-label={S.play ? 'Stop' : 'Play the days'}>
    <Icon id={S.play ? 'pause' : 'play'} size={size} filled={!S.play} />
  </button>
);
