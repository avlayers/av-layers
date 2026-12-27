/** All charts of the open launch in two or three columns, in place of the map. */
import type { ComponentChildren } from 'preact';
import type { Spot } from '@av/pilot';
import { IconButton, Svg } from '@av/ui';
import { assess } from '../../core/assessment.ts';
import { frame, isPaneFull, listWidth } from '../../core/size.ts';
import { S, type LaunchPage } from '../../core/state.ts';
import { LaunchHead, SaveButton, ShareButton } from '../../launch/LaunchHead.tsx';
import { Page } from '../../launch/pages.tsx';
import { hourScale } from '../../paint/chart.ts';
import { picture } from '../../paint/picture.ts';

/** Least width for three columns, px. */
const THIRD_FROM = 1700;
const COLUMNS: Readonly<Record<2 | 3, readonly (readonly LaunchPage[])[]>> = {
  2: [
    ['windgram', 'meteogram'],
    ['sounding', 'models', 'runs', 'info']
  ],
  3: [
    ['windgram', 'meteogram'],
    ['sounding', 'models'],
    ['runs', 'info']
  ]
};
const HIGH_PICTURE = 160;

export const WideHead = ({ spot }: { readonly spot: Spot }) => (
  <LaunchHead spot={spot}>
    <SaveButton spot={spot} />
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
  const count = frame.w >= THIRD_FROM ? 3 : 2;
  const w = Math.floor((frame.w - listWidth()) / count);
  return (
    <>
      <WideHead spot={spot} />
      <div class="wide-columns">
        {COLUMNS[count].map((pages, i) => (
          <Column key={i} spot={spot} w={w} pages={pages}>
            {i === 2 && <Picture spot={spot} w={w} h={HIGH_PICTURE} />}
          </Column>
        ))}
      </div>
    </>
  );
}
