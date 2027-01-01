/** Plays the forecast from the current hour to the end of the last day. */
import { S } from '@av/state/view';
import type { IconSize } from '@av/tokens';
import { Icon } from '@av/ui';

export const PlayButton = ({ size = 'md' }: { readonly size?: IconSize }) => (
  <button class="play" data-act="play" aria-label={S.play ? 'Stop' : 'Play'}>
    <Icon id={S.play ? 'pause' : 'play'} size={size} filled={!S.play} />
  </button>
);
