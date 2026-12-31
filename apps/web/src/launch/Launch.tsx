/**
 * The pane of a launch. Low: a picture of the hour. Half: one page of the day. Full screen, or in landscape: all pages in one scroll, with tabs
 * to jump to them.
 * The height is controlled by parts/pane.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Spot } from '@av/pilot';
import { IconButton } from '@av/ui';
import { stillLoading } from '../core/assessment.ts';
import { foldPages } from '../core/navigation.ts';
import { define, named } from '../core/run.ts';
import { isLandscape, isPaneBeside, isWide, paneWidth } from '../core/size.ts';
import { LAUNCH_PAGES, launchPage, S, SPANS, type LaunchPage } from '../core/state.ts';
import { offerBelow } from '../map/tools.ts';
import { startsOnMap } from '../map/starts.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { isDeep, scrollTo, showPage } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { Tabs } from '../parts/Tabs.tsx';
import { Away } from './Away.tsx';
import { GlideButton, LaunchHead, OfferButton, RouteButton, SaveButton, ShareButton } from './LaunchHead.tsx';
import { LoadingPlace } from './LoadingPlace.tsx';
import { Page, pageTabs } from './pages.tsx';

/** The next step of the pane. In landscape it has one height, with all pages. */
function StepButton() {
  const isLast = isLandscape() ? S.page !== null : S.tall;
  const higher = S.page ? 'All charts' : pageTabs.find(({ id }) => id === S.lastPage)!.name;
  const [label, word] = isLast ? ['Collapse', 'Less'] : [higher, 'Charts'];
  return <IconButton act="step" icon={isLast ? 'down' : 'up'} label={label} word={word} bold />;
}
/** Least width of the pane for the last button, px. */
const ROOMY = 350;
const PhoneHead = ({ spot }: { readonly spot: Spot }) => (
  <LaunchHead spot={spot} act={`page:${S.page ? '' : S.lastPage}`}>
    <SaveButton spot={spot} />
    {!startsOnMap() &&
      (offerBelow() ? (
        <OfferButton />
      ) : (
        <>
          <GlideButton />
          {paneWidth() >= (S.words ? 380 : ROOMY) && <RouteButton />}
        </>
      ))}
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
/** Whether the open page fades in over the windgram. It does not in place of another page or after the full screen, or the windgram would flash. */
function useFade(open: LaunchPage, deep: boolean): boolean {
  const last = useRef({ open, deep, fades: false });
  const { current } = last;
  if (current.open !== open || current.deep !== deep)
    last.current = { open, deep, fades: current.open === FIRST && !current.deep };
  return last.current.fades;
}
/**
 * At half height the open page covers the day. On the full screen the view starts at the open page, and the pages below it are added one per
 * frame to keep the pane responsive.
 */
function Pages({ spot, w, open }: PagesProps) {
  const deep = isDeep();
  const fades = useFade(open, deep);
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
    <div
      class="story"
      data-deep={deep ? '' : undefined}
      data-scroll={deep ? '' : undefined}
      data-fades={fades ? '' : undefined}
    >
      <Page id={FIRST} spot={spot} w={w} />
      {shown.map(id => (
        <Page key={id} id={id} isOver={!deep} spot={spot} w={w} />
      ))}
    </div>
  );
}
/** Info needs only the selected place. The other pages need weather. */
function Story(props: PagesProps) {
  const wait = stillLoading(props.spot, S.page !== null);
  if (!wait) return <Pages {...props} />;
  if (props.open !== 'info') return <Nothing of={wait} />;
  return (
    <div class="story" data-deep data-scroll>
      <Page id="info" spot={props.spot} w={props.w} />
    </div>
  );
}
function Launch({ w }: { readonly w: number }) {
  const spot = S.site;
  if (!spot) return <LoadingPlace />;
  if (S.naming) return <PhoneHead spot={spot} />;
  const open = launchPage(S) ?? FIRST;
  return (
    <>
      <PhoneHead spot={spot} />
      {/* hidden until a page is open */}
      <Tabs of={pageTabs} open={open} act="page" inert={!S.page} />
      <Story spot={spot} w={w} open={open} />
    </>
  );
}

define({
  /** Opens a page of the launch, or without a name the current hour. The tab of the open page opens all pages. */
  page(name) {
    if (!name) {
      foldPages();
      return;
    }
    const page = named(LAUNCH_PAGES, name);
    const isOpen = S.pane === 'launch';
    if (isOpen && S.page === page && !isPaneBeside()) S.tall = true;
    S.page = page;
    if (isOpen && (S.tall || isDeep())) scrollTo(page);
  },
  /** The number of days in the windgram. */
  span(days) {
    S.span = SPANS.find(count => count === Number(days)) ?? 1;
    if (!isWide()) S.page = 'windgram';
  }
});
export const launchPane: PaneView = { Body: Launch, Left: Away, scrolls: true };
