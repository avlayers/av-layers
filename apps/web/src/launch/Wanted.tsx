/** A place that is only known by its position, until the ground there has loaded. */
import { xy } from '@av/pilot';
import { S } from '../core/state.ts';
import { feed } from '../core/world.ts';
import { nameAround } from '../map/near.ts';
import { Head } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';

export function Wanted() {
  const { want } = S;
  const name = want ? (want.name ?? nameAround(xy(want.lat, want.lon))) : '';
  return (
    <>
      <Head tone="plain" title={name} words={name} />
      <Nothing of={want && feed().spot(want, want.name)} />
    </>
  );
}
