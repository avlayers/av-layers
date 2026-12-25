/** The pane for a position whose ground is still loading. */
import { xy } from '@av/pilot';
import { feed } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { nameAround } from '../map/near.ts';
import { Head } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';

export function LoadingPlace() {
  const { requested } = S;
  const name = requested ? (requested.name ?? nameAround(xy(requested.lat, requested.lon))) : '';
  return (
    <>
      <Head tone="plain" title={name} words={name} />
      <Nothing of={requested && feed().spot(requested, requested.name)} />
    </>
  );
}
