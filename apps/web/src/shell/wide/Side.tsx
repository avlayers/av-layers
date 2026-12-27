/** The column of the wide layout: the open launch, glide, route or airspace. */
import { stillLoading } from '../../core/assessment.ts';
import { isPaneFull, paneWidth } from '../../core/size.ts';
import { launchPage, S } from '../../core/state.ts';
import { LoadingPlace } from '../../launch/LoadingPlace.tsx';
import { pageTabs } from '../../launch/pages.tsx';
import { PICTURE_H } from '../../paint/sheet.ts';
import { Nothing } from '../../parts/Nothing.tsx';
import { paneView } from '../../parts/panes.ts';
import { Tabs } from '../../parts/Tabs.tsx';
import { Waiting } from '../../parts/Waiting.tsx';
import { Column, Everything, Picture, WideHead } from './Everything.tsx';

/** The picture of the hour, and one page. */
function LaunchSide() {
  const { site: spot } = S;
  if (!spot) return <LoadingPlace />;
  if (isPaneFull()) return <Everything spot={spot} />;
  const w = paneWidth();
  const page = launchPage(S) ?? 'windgram';
  const wait = stillLoading(spot, true);
  return (
    <>
      <WideHead spot={spot} />
      {!stillLoading(spot, false) && <Picture spot={spot} w={w} h={PICTURE_H} />}
      {wait ? (
        <Nothing of={wait} />
      ) : (
        <>
          <Tabs of={pageTabs} open={page} act="page" />
          <Column key={page} spot={spot} w={w} pages={[page]} />
        </>
      )}
    </>
  );
}
export function Side() {
  const pane = S.pane;
  if (!pane) return null;
  if (pane === 'launch') return <LaunchSide />;
  const view = paneView(pane);
  return (
    <div class="wide-tool" data-scroll>
      {view ? <view.Body w={paneWidth()} /> : <Waiting />}
    </div>
  );
}
