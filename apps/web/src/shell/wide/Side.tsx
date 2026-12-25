/** The right of a big screen: what is open. */
import { Icon } from '@av/ui';
import { S, type Pane } from '../../core/state.ts';
import { awaited, feed } from '../../core/world.ts';
import { Reading } from '../../launch/reading.tsx';
import { Nothing } from '../../parts/Nothing.tsx';
import { paneView, type PaneView } from '../../parts/panes.ts';
import { Column, Everything, Picture, WideHead } from './Everything.tsx';

/** Width of the side, as in styles/wide.css, px. */
const SIDE_W = 390;
const PICTURE_H = 150;
/** These have a place of their own on a big screen: the list on the left, the layers over the map, the launch on this side. */
const ELSEWHERE: ReadonlySet<Pane> = new Set(['launch', 'layers', 'board']);
/** A glide, a route, an airspace or an area to keep. */
export const openTool = (): PaneView | null => (S.pane && !ELSEWHERE.has(S.pane) ? paneView(S.pane) : null);

function NoLaunch() {
  const { want } = S;
  if (want) return <Nothing of={feed().spot(want, want.name)} />;
  return (
    <div class="wide-none">
      <Icon id="pin" size={34} weight={1.8} />
    </div>
  );
}
export function Side() {
  const tool = openTool();
  if (tool)
    return (
      <div class="wide-tool" data-scroll>
        <tool.Body w={SIDE_W} />
      </div>
    );
  const spot = S.site;
  if (!spot) return <NoLaunch />;
  if (S.big) return <Everything spot={spot} />;
  const wait = awaited(spot, true);
  return (
    <>
      <WideHead spot={spot} />
      {wait ? (
        <Nothing of={wait} />
      ) : (
        <Column spot={spot} w={SIDE_W} pages={['sky', 'why', 'models']}>
          <Picture spot={spot} w={SIDE_W} h={PICTURE_H} />
        </Column>
      )}
      <Reading />
    </>
  );
}
