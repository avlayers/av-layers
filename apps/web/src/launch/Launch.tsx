/**
 * The pane of a launch. Low: a picture of the hour. Half: one page of the day. Full screen, or in landscape: all pages in one scroll, with tabs
 * to jump to them.
 * The height is controlled by parts/pane.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Spot } from '@av/pilot';
import { isLandscape, LAUNCH_PAGES, launchPage, S, stillLoading, type LaunchPage } from '@av/state/view';
import { IconButton } from '@av/ui';
import { Nothing } from '../parts/Nothing.tsx';
import { isDeep } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { Tabs } from '../parts/Tabs.tsx';
import { Away } from './Away.tsx';
import { readSection } from './commands.ts';
import { useStory } from './story.ts';
import { FromHead, FromHere, LaunchHead, Naming, SaveButton, ShareButton } from './LaunchHead.tsx';
import { LoadingPlace } from './LoadingPlace.tsx';
import { Page, pageTabs } from './pages.tsx';
import { paneIcons } from '@av/tokens/pane-icons';

/** The next step of the pane. In landscape it has one height, with all pages. */
function StepButton({ collapse, higher }: { readonly collapse: boolean; readonly higher: string }) {
  const [label, word] = collapse ? ['Collapse', 'Less'] : [higher, 'Charts'];
  return <IconButton act="step" icon={collapse ? paneIcons.down : paneIcons.up} label={label} word={word} bold />;
}
/** Least width of the pane for the last button, px. */
const ROOMY = 350;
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
  const fades =
    current.open === open && current.deep === deep ? current.fades : current.open === FIRST && !current.deep;
  useLayoutEffect(() => {
    last.current = { open, deep, fades };
  }, [open, deep, fades]);
  return fades;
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
  const story = useStory(open, deep, added, readSection);
  useLayoutEffect(() => {
    if (!deep) setAdded(0);
  }, [deep]);
  useEffect(() => {
    if (deep && added < OTHERS.length) setAdded(count + 1);
  }, [deep, added, count]);
  const shown = deep ? OTHERS.slice(0, count) : OTHERS.filter(id => id === open);
  return (
    <div
      class="story"
      {...story}
      data-deep={deep ? '' : undefined}
      data-scroll={deep ? '' : undefined}
      data-fades={fades ? '' : undefined}
    >
      <Page id={FIRST} inert={!deep && open !== FIRST} spot={spot} w={w} />
      {shown.map(id => (
        <Page key={id} id={id} isOver={!deep} spot={spot} w={w} />
      ))}
    </div>
  );
}
/** Info needs only the selected place. The other pages need weather. */
function Story({ expanded, ...props }: PagesProps & { readonly expanded: boolean }) {
  const wait = stillLoading(props.spot, expanded);
  if (!wait) return <Pages {...props} />;
  if (props.open !== 'info') return <Nothing of={wait} />;
  return (
    <div class="story" data-deep data-scroll>
      <Page id="info" spot={props.spot} w={props.w} />
    </div>
  );
}
function Launch({ w }: { readonly w: number }) {
  const { site: spot, nameDraft, tall, lastPage } = S;
  if (!spot) return <LoadingPlace />;
  if (nameDraft) return <Naming spot={spot} />;
  const page = launchPage(S);
  const open = page ?? FIRST;
  const collapse = isLandscape() ? page !== null : tall;
  const higher = page ? 'All charts' : pageTabs.find(({ id }) => id === lastPage)!.name;
  return (
    <>
      <LaunchHead spot={spot} act={`page:${page ? '' : lastPage}`} expanded={!!S.page}>
        <SaveButton spot={spot} />
        <FromHead w={w} />
        <ShareButton />
        {w >= ROOMY && <StepButton collapse={collapse} higher={higher} />}
      </LaunchHead>
      <Tabs of={pageTabs} open={open} act={id => `page:${id}`} inert={!page} />
      <Story spot={spot} w={w} open={open} expanded={page !== null} />
    </>
  );
}

export const launchPane: PaneView = { Body: Launch, Left: Away, Right: FromHere, scrolls: true };
