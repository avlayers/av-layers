/**
 * The pane of a launch. Low: a picture of the hour. Half: one page of the day. Full screen: all pages in one scroll, with tabs to jump to them.
 * The height is controlled by parts/pane.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Spot } from '@av/pilot';
import { IconButton } from '@av/ui';
import { stillLoading } from '../core/assessment.ts';
import { define, named } from '../core/run.ts';
import { isWide, paneWidth } from '../core/size.ts';
import { LAUNCH_PAGES, launchPage, S, type LaunchPage } from '../core/state.ts';
import { LayersButton, ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { isDeep, isTight, scrollTo, showPage } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { Tabs } from '../parts/Tabs.tsx';
import { Away } from './Away.tsx';
import { GlideButton, LaunchHead, SaveButton, ShareButton } from './LaunchHead.tsx';
import { LoadingPlace } from './LoadingPlace.tsx';
import { Page, pageTabs } from './pages.tsx';
import { Reading } from './reading.tsx';

function StepButton() {
  const higher = S.page ? 'All charts' : 'Windgram';
  return <IconButton act="step" icon={S.tall ? 'down' : 'up'} label={S.tall ? 'Collapse' : higher} bold />;
}
/** Least width of the pane for the last button, px. */
const ROOMY = 350;
const PhoneHead = ({ spot }: { readonly spot: Spot }) => (
  <LaunchHead spot={spot} act={S.page ? 'page:' : 'page:windgram'}>
    <SaveButton spot={spot} />
    <GlideButton />
    <ShareButton />
    {paneWidth() >= ROOMY && <StepButton />}
  </LaunchHead>
);
interface PagesProps {
  readonly spot: Spot;
  readonly w: number;
  readonly open: LaunchPage;
}
const [FIRST, ...OTHERS] = LAUNCH_PAGES;
/**
 * At half height the open page covers the day. On the full screen the view starts at the open page, and the pages below it are added one per
 * frame to keep the pane responsive.
 */
function Pages({ spot, w, open }: PagesProps) {
  const deep = isDeep();
  const [added, setAdded] = useState(0);
  const count = Math.max(added, LAUNCH_PAGES.indexOf(open));
  const openId = useRef(open);
  openId.current = open;
  useLayoutEffect(() => {
    if (deep) showPage(openId.current);
    else setAdded(0);
  }, [deep, added]);
  useEffect(() => {
    if (deep && added < OTHERS.length) setAdded(count + 1);
  }, [deep, added, count]);
  const shown = deep ? OTHERS.slice(0, count) : OTHERS.filter(id => id === open);
  return (
    <div class="story" data-deep={deep ? '' : undefined} data-scroll={deep ? '' : undefined}>
      <Page id={FIRST} spot={spot} w={w} />
      {shown.map(id => (
        <Page key={id} id={id} isOver={!deep} spot={spot} w={w} />
      ))}
    </div>
  );
}
function Launch({ w }: { readonly w: number }) {
  const spot = S.site;
  if (!spot) return <LoadingPlace />;
  const wait = stillLoading(spot, S.page !== null);
  if (wait || S.naming)
    return (
      <>
        <PhoneHead spot={spot} />
        {wait && <Nothing of={wait} />}
      </>
    );
  const open = launchPage(S) ?? FIRST;
  return (
    <>
      <PhoneHead spot={spot} />
      {/* hidden until a page is open */}
      <Tabs of={pageTabs} open={open} act="page" inert={!S.page} />
      <Pages spot={spot} w={w} open={open} />
      <Reading />
    </>
  );
}

/** Above the pane. */
const Low = () => (
  <>
    <div data-side="left">
      <Away />
    </div>
    {!S.tall && (
      <div>
        {!isTight() && (
          <>
            <ReliefTools />
            <ReliefButton />
          </>
        )}
        <LayersButton />
      </div>
    )}
  </>
);

define({
  /** Opens a page of the launch, or without a name the current hour. The tab of the open page opens all pages. */
  page(name) {
    const page = name ? named(LAUNCH_PAGES, name) : null;
    if (page && isWide() && S.isLarge) {
      scrollTo(page);
      return;
    }
    const isOpen = S.pane === 'launch';
    if (isOpen && page && S.page === page && !S.tall) {
      S.tall = true;
      return;
    }
    S.page = page;
    S.week = false;
    if (!page) S.tall = false;
    else if (isOpen && S.tall) scrollTo(page);
  }
});
export const launchPane: PaneView = { Body: Launch, Low, scrolls: true };
