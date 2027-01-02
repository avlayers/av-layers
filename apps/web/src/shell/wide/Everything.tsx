/** All charts of the open launch in two or three columns, in place of the map. */
import type { ComponentChildren } from 'preact';
import type { Hits } from '@av/sky/svg';
import type { Spot } from '@av/pilot';
import { assess, frame, listWidth, S, type LaunchPage } from '@av/state/view';
import { IconButton, Svg } from '@av/ui';
import { LaunchHead, RouteButton, SaveButton, ShareButton } from '../../launch/LaunchHead.tsx';
import { Page } from '../../launch/pages.tsx';
import { offerBelow } from '../../map/tools.ts';
import { hourScale } from '../../paint/chart.ts';
import { picture } from '../../paint/picture.ts';
import { paneIcons } from '@av/tokens/pane-icons';

/** Least width for three columns, px. */
const THIRD_FROM = 1700;
/** The pages of three columns. The last two are one if there are only two. */
const [LEFT, ...OTHERS]: readonly (readonly LaunchPage[])[] = [
  ['windgram', 'meteogram'],
  ['sounding', 'models'],
  ['runs', 'info']
];
const HIGH_PICTURE = 160;

export const WideHead = ({ spot, full }: { readonly spot: Spot; readonly full: boolean }) => (
  <LaunchHead spot={spot}>
    <SaveButton spot={spot} />
    {/* the charts cover the button of the map */}
    {full && !S.words && !offerBelow() && <RouteButton />}
    <ShareButton />
    {full ? (
      <IconButton act="whole" icon={paneIcons.shrink} label="Back to the map" word="Map" />
    ) : (
      <IconButton act="whole" icon={paneIcons.grow} label="All charts" word="Charts" />
    )}
  </LaunchHead>
);
export function Picture({ spot, w, h }: { readonly spot: Spot; readonly w: number; readonly h: number }) {
  const hits: Hits = [];
  return <Svg of={picture(spot, S.t, assess(spot, S.t), { w, h, id: 'wide', hits })} hits={hits} />;
}
interface ColumnProps {
  readonly spot: Spot;
  readonly w: number;
  readonly pages: readonly LaunchPage[];
  /** Above the first page. */
  readonly children?: ComponentChildren;
}
/** Pages with the hours of the open day from left to right. Three days have numbers of their own. */
const HOURLY: readonly LaunchPage[] = ['windgram', 'meteogram', 'models'];
const isHourly = (page: LaunchPage): boolean => HOURLY.includes(page) && !(page === 'windgram' && S.span > 1);
/** Pages above a common scale of hours. */
export function Column({ spot, w, pages, children }: ColumnProps) {
  return (
    <div class="wide-column">
      <div data-scroll>
        {children}
        {pages.map(id => (
          <Page key={id} id={id} spot={spot} w={w} />
        ))}
      </div>
      {pages.some(isHourly) && <Svg of={hourScale(w)} />}
    </div>
  );
}
export function Everything({ spot }: { readonly spot: Spot }) {
  const columns = [LEFT!, ...(frame.w >= THIRD_FROM ? OTHERS : [OTHERS.flat()])];
  const w = Math.floor((frame.w - listWidth()) / columns.length);
  return (
    <div class="wide-columns">
      {columns.map((pages, i) => (
        // eslint-disable-next-line av/no-index-key -- positional
        <Column key={i} spot={spot} w={w} pages={pages}>
          {i === 2 && <Picture spot={spot} w={w} h={HIGH_PICTURE} />}
        </Column>
      ))}
    </div>
  );
}
