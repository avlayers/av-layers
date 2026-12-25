import { Blank, Svg } from '@av/ui';
import { S } from '../../core/state.ts';
import { waveThrough } from './cut.ts';
import { wavePicture } from './picture.ts';

export function WavePage({ w }: { readonly w: number }) {
  const wave = waveThrough(S.route.points[0]!);
  if (wave.state === 'ready') return <Svg of={wavePicture(wave.value, w)} />;
  const isComing = wave.state === 'loading';
  return (
    <div class="wave-blank">
      <Blank
        icon="ridge"
        label={isComing ? 'Loading' : 'Mountain wave needs a finer forecast than this region has'}
        size="pane"
      />
    </div>
  );
}
