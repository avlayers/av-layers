/** The right of a big screen: what is open. */
import { Icon } from '@av/ui';
import { BIG } from '../../core/size.ts';
import { launchPage, S, type LaunchPage, type Pane } from '../../core/state.ts';
import { awaited } from '../../core/world.ts';
import { Reading } from '../../launch/reading.tsx';
import { Wanted } from '../../launch/Wanted.tsx';
import { Nothing } from '../../parts/Nothing.tsx';
import { paneView, type PaneView } from '../../parts/panes.ts';
import { Column, Everything, Picture, WideHead } from './Everything.tsx';

const PICTURE_H = 150;
/** The day of a launch, which always stands beside the map. */
const DAY: readonly LaunchPage[] = ['sky', 'why', 'models'];
/** These have a place of their own on a big screen: the list on the left, the layers over the map, the launch on this side. */
const ELSEWHERE: ReadonlySet<Pane> = new Set(['launch', 'layers', 'board']);
/** A glide, a route, an airspace or an area to keep. */
export const openTool = (): PaneView | null => (S.pane && !ELSEWHERE.has(S.pane) ? paneView(S.pane) : null);

const NoLaunch = () =>
  S.want ? (
    <Wanted />
  ) : (
    <div class="wide-none">
      <Icon id="pin" size={34} weight={1.8} />
    </div>
  );
export function Side() {
  const tool = openTool();
  if (tool)
    return (
      <div class="wide-tool" data-scroll>
        <tool.Body w={BIG.side} />
      </div>
    );
  const spot = S.site;
  if (!spot) return <NoLaunch />;
  if (S.big) return <Everything spot={spot} />;
  const wait = awaited(spot, true);
  /* a link, or a wind station on the map, asks for a page that is not part of the day: it goes on top */
  const page = launchPage(S);
  const asked = page && !DAY.includes(page) ? [page] : [];
  return (
    <>
      <WideHead spot={spot} />
      {wait ? (
        <Nothing of={wait} />
      ) : (
        <Column key={asked[0]} spot={spot} w={BIG.side} pages={[...asked, ...DAY]}>
          <Picture spot={spot} w={BIG.side} h={PICTURE_H} />
        </Column>
      )}
      <Reading />
    </>
  );
}
