/** The right column of the wide layout: the open launch, glide, route or airspace. */
import { Icon } from '@av/ui';
import { stillLoading } from '../../core/assessment.ts';
import { BIG } from '../../core/size.ts';
import { launchPage, S, type LaunchPage, type Pane } from '../../core/state.ts';
import { LoadingPlace } from '../../launch/LoadingPlace.tsx';
import { Reading } from '../../launch/reading.tsx';
import { Nothing } from '../../parts/Nothing.tsx';
import { paneView, type PaneView } from '../../parts/panes.ts';
import { Column, Everything, Picture, WideHead } from './Everything.tsx';

const PICTURE_H = 150;
/** Pages of a launch that are always visible. */
const DAY: readonly LaunchPage[] = ['sky', 'why', 'models'];
/** Panes with their own place in the wide layout: the list on the left, the layers over the map, the launch in this column. */
const PLACED: ReadonlySet<Pane> = new Set(['launch', 'layers', 'board']);
/** The pane that replaces the launch in this column. */
export const sidePane = (): PaneView | null => (S.pane && !PLACED.has(S.pane) ? paneView(S.pane) : null);

const NoLaunch = () =>
  S.requested ? (
    <LoadingPlace />
  ) : (
    <div class="wide-none">
      <Icon id="pin" size="xl" />
    </div>
  );
export function Side() {
  const pane = sidePane();
  if (pane)
    return (
      <div class="wide-tool" data-scroll>
        <pane.Body w={BIG.side} />
      </div>
    );
  const spot = S.site;
  if (!spot) return <NoLaunch />;
  if (S.isLarge) return <Everything spot={spot} />;
  const wait = stillLoading(spot, true);
  /* a link or a wind station can open another page, which then comes first */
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
