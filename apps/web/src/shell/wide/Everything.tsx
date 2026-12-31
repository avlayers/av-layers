/** All charts of the open launch in two or three columns, in place of the map. */
import type { ComponentChildren } from 'preact';
import type { Spot } from '@av/pilot';
import { IconButton, Svg } from '@av/ui';
import { assess } from '../../core/assessment.ts';
import { frame, isPaneFull, listWidth } from '../../core/size.ts';
import { S, type LaunchPage } from '../../core/state.ts';
import { LaunchHead, RouteButton, SaveButton, ShareButton } from '../../launch/LaunchHead.tsx';
import { Page } from '../../launch/pages.tsx';
import { offerBelow } from '../../map/tools.ts';
import { hourScale } from '../../paint/chart.ts';
import { picture } from '../../paint/picture.ts';

/** Least width for three columns, px. */
const THIRD_FROM = 1700;
/** The pages of three columns. The last two are one if there are only two. */
const [LEFT, ...OTHERS]: readonly (readonly LaunchPage[])[] = [
  ['windgram', 'meteogram'],
  ['sounding', 'models'],
  ['runs', 'info']
];
const HIGH_PICTURE = 160;

export const WideHead = ({ spot }: { readonly spot: Spot }) => (
  <LaunchHead spot={spot}>
    <SaveButton spot={spot} />
    {/* the charts cover the button of the map */}
    {isPaneFull() && !S.words && !offerBelow() && <RouteButton />}
    <ShareButton />
    {isPaneFull() ? (
      <IconButton act="whole" icon="shrink" label="Back to the map" word="Map" />
    ) : (
      <IconButton act="whole" icon="grow" label="All charts" word="Charts" />
    )}
  </LaunchHead>
);
export const Picture = ({ spot, w, h }: { readonly spot: Spot; readonly w: number; readonly h: number }) => (
  <Svg of={picture(spot, S.t, assess(spot, S.t), { w, h, id: 'wide' })} />
);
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
    <>
      <WideHead spot={spot} />
      <div class="wide-columns">
        {columns.map((pages, i) => (
          <Column key={i} spot={spot} w={w} pages={pages}>
            {i === 2 && <Picture spot={spot} w={w} h={HIGH_PICTURE} />}
          </Column>
        ))}
      </div>
    </>
  );
}
