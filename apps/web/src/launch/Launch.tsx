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
import { LAUNCH_PAGES, S } from '../core/state.ts';
import { LayersButton, ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { isDeep, isTight, scrollTo, showPage } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { Away } from './Away.tsx';
import { GlideButton, LaunchHead, SaveButton, ShareButton } from './LaunchHead.tsx';
import { LoadingPlace } from './LoadingPlace.tsx';
import { Page, pagesOf, type PageView } from './pages.tsx';
import { Reading } from './reading.tsx';

function StepButton() {
  const higher = S.page ? 'All pages' : 'Whole day';
  return <IconButton act="step" icon={S.tall ? 'down' : 'up'} label={S.tall ? 'Smaller' : higher} bold />;
}
/** Least width of the pane for the last button, px. */
const ROOMY = 350;
const PhoneHead = ({ spot }: { readonly spot: Spot }) => (
  <LaunchHead spot={spot} act={S.page ? 'page:' : 'page:sky'}>
    <SaveButton spot={spot} />
    <GlideButton />
    <ShareButton />
    {paneWidth() >= ROOMY && <StepButton />}
  </LaunchHead>
);
interface PagesProps {
  readonly spot: Spot;
  readonly w: number;
  readonly pages: readonly PageView[];
  readonly open: PageView;
}
/**
 * At half height the open page covers the day. On the full screen the view starts at the open page, and the pages below it are added one per
 * frame to keep the pane responsive.
 */
function Pages({ spot, w, pages, open }: PagesProps) {
  const [sky, ...others] = pages;
  const deep = isDeep();
  const [added, setAdded] = useState(0);
  const count = Math.max(added, pages.indexOf(open));
  const openId = useRef(open.id);
  openId.current = open.id;
  useLayoutEffect(() => {
    if (deep) showPage(openId.current);
    else setAdded(0);
  }, [deep, added]);
  useEffect(() => {
    if (deep && added < others.length) setAdded(count + 1);
  }, [deep, added, count, others.length]);
  const shown = deep ? others.slice(0, count) : others.filter(page => page === open);
  return (
    <div class="story" data-deep={deep ? '' : undefined} data-scroll={deep ? '' : undefined}>
      <Page of={sky!} spot={spot} w={w} />
      {shown.map(page => (
        <Page key={page.id} of={page} isOver={!deep} spot={spot} w={w} />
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
  const pages = pagesOf(spot);
  const open = pages.find(({ id }) => id === S.page) ?? pages[0]!;
  return (
    <>
      <PhoneHead spot={spot} />
      {/* hidden until a page is open */}
      <div class="page-names" role="tablist" inert={!S.page}>
        {pages.map(({ id, name, label }) => (
          <button key={id} role="tab" aria-selected={id === open.id} aria-label={label} data-act={`page:${id}`}>
            {name}
          </button>
        ))}
      </div>
      <Pages spot={spot} w={w} pages={pages} open={open} />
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
