import { Blank, Svg } from '@av/ui';
import { S } from '../../core/state.ts';
import { Nothing } from '../../parts/Nothing.tsx';
import { placeNow } from '../flight.ts';
import { waveThrough } from './cut.ts';
import { wavePicture } from './picture.ts';

export function WavePage({ w }: { readonly w: number }) {
  const wave = waveThrough(placeNow()?.at ?? S.route.points[0]!);
  if (wave.state === 'ready') return <Svg of={wavePicture(wave.value, w)} />;
  const isElsewhere = wave.state === 'blank' && (wave.why === 'outside' || wave.why === 'unserved');
  if (!isElsewhere) return <Nothing of={wave} />;
  return (
    <div class="wave-blank">
      <Blank icon="ridge" label="Grid too coarse for wave here" size="pane" />
    </div>
  );
}
