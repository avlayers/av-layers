/** All charts of the open launch in two or three columns, in place of the map. */
import type { ComponentChildren } from 'preact';
import type { Spot } from '@av/pilot';
import { IconButton, Svg } from '@av/ui';
import { assess } from '../../core/assessment.ts';
import { BIG, frame } from '../../core/size.ts';
import { S, type LaunchPage } from '../../core/state.ts';
import { GlideButton, LaunchHead, SaveButton, ShareButton } from '../../launch/LaunchHead.tsx';
import { Page, pagesOf } from '../../launch/pages.tsx';
import { Reading } from '../../launch/reading.tsx';
import { hourScale } from '../../paint/chart.ts';
import { picture } from '../../paint/picture.ts';

/** Least width for three columns, px. */
const THIRD_FROM = 1700;
const COLUMNS: Readonly<Record<2 | 3, readonly (readonly LaunchPage[])[]>> = {
  2: [
    ['sky', 'why', 'live'],
    ['sound', 'models', 'runs', 'info']
  ],
  3: [
    ['sky', 'why'],
    ['sound', 'models'],
    ['runs', 'live', 'info']
  ]
};
const PICTURE_H = 160;

export const WideHead = ({ spot }: { readonly spot: Spot }) => (
  <LaunchHead spot={spot}>
    <SaveButton spot={spot} />
    {!S.isLarge && <GlideButton />}
    <ShareButton />
    {S.isLarge && <IconButton act="show:brief" icon="screen" label="Briefing" />}
    <IconButton act="big" icon={S.isLarge ? 'shrink' : 'grow'} label={S.isLarge ? 'Back to the map' : 'All charts'} />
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
/** Pages above a common scale of hours. */
export function Column({ spot, w, pages, children }: ColumnProps) {
  const has = pagesOf(spot);
  return (
    <div class="wide-column">
      <div data-scroll>
        {children}
        {pages.map(id => {
          const page = has.find(one => one.id === id);
          return page && <Page key={id} of={page} spot={spot} w={w} />;
        })}
      </div>
      <Svg of={hourScale(w)} />
    </div>
  );
}
export function Everything({ spot }: { readonly spot: Spot }) {
  const count = frame.w >= THIRD_FROM ? 3 : 2;
  const w = Math.floor((frame.w - BIG.list - 1) / count);
  return (
    <>
      <WideHead spot={spot} />
      <div class="wide-columns">
        {COLUMNS[count].map((pages, i) => (
          <Column key={i} spot={spot} w={w} pages={pages}>
            {i === 2 && <Picture spot={spot} w={w} h={PICTURE_H} />}
          </Column>
        ))}
      </div>
      <Reading />
    </>
  );
}
