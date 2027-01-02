/** The launch in the wide layout, beside the map or across the screen. */
import type { Spot } from '@av/pilot';
import { launchPage, paneWidth, S, stillLoading } from '@av/state/view';
import { PICTURE_H } from '@av/charts';
import { Naming } from '../../launch/LaunchHead.tsx';
import { LoadingPlace } from '../../launch/LoadingPlace.tsx';
import { pageTabs } from '../../launch/pages.tsx';
import { Nothing } from '../../parts/Nothing.tsx';
import { Tabs } from '../../parts/Tabs.tsx';
import { Column, Everything, Picture, WideHead } from './Everything.tsx';

/** The picture of the hour, and one page. */
function LaunchColumn({ spot }: { readonly spot: Spot }) {
  const w = paneWidth();
  const page = launchPage(S) ?? 'windgram';
  const wait = stillLoading(spot, true);
  return (
    <>
      {!stillLoading(spot, false) && <Picture spot={spot} w={w} h={PICTURE_H} />}
      <Tabs of={pageTabs} open={page} act={id => `page:${id}`} />
      {wait && page !== 'info' ? <Nothing of={wait} /> : <Column key={page} spot={spot} w={w} pages={[page]} />}
    </>
  );
}

export function LaunchSide({ full }: { readonly full: boolean }) {
  const { site: spot } = S;
  if (!spot) return <LoadingPlace />;
  return (
    <>
      {S.nameDraft ? <Naming spot={spot} /> : <WideHead spot={spot} full={full} />}
      {full ? <Everything spot={spot} /> : <LaunchColumn spot={spot} />}
    </>
  );
}
