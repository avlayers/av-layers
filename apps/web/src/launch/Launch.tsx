/**
 * One place, told in three depths. Low: this hour as a picture. Middle: one page of the day. Full screen: every page in one long scroll, with
 * the page names as places to jump to. The pane decides how deep (parts/pane), this file says what is on it.
 */
import type { Spot } from '@av/pilot';
import { IconButton } from '@av/ui';
import { useLayoutEffect } from 'preact/hooks';
import { define, named } from '../core/run.ts';
import { isWide, paneWidth } from '../core/size.ts';
import { LAUNCH_PAGES, S } from '../core/state.ts';
import { awaited } from '../core/world.ts';
import { LayersButton, ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { isDeep, isTight, scrollTo, showPage } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { Away } from './Away.tsx';
import { GlideButton, LaunchHead, SaveButton, ShareButton } from './LaunchHead.tsx';
import { Page, pagesOf, type PageView } from './pages.tsx';
import { Reading } from './reading.tsx';
import { Wanted } from './Wanted.tsx';

/** Up a step, or back down from the full screen. */
function StepButton() {
  const higher = S.page ? 'Everything, on the full screen' : 'The day, by height';
  return <IconButton act="step" icon={S.tall ? 'down' : 'up'} label={S.tall ? 'Lower' : higher} weight={2.6} />;
}
/** On a narrower phone the name needs the room of the last button, px. */
const ROOMY = 350;
const PhoneHead = ({ spot }: { readonly spot: Spot }) => (
  <LaunchHead spot={spot} act={S.page ? 'page:' : 'page:sky'}>
    <SaveButton spot={spot} />
    <GlideButton />
    <ShareButton />
    {paneWidth() >= ROOMY && <StepButton />}
  </LaunchHead>
);
interface StoryProps {
  readonly spot: Spot;
  readonly w: number;
  readonly pages: readonly PageView[];
  readonly open: PageView;
}
/** At the middle stop the open page lies over the day. On the full screen all pages follow each other, starting at the open one. */
function Story({ spot, w, pages: [sky, ...others], open }: StoryProps) {
  const deep = isDeep();
  useLayoutEffect(() => {
    if (deep) showPage(open.id);
  }, [deep]);
  const shown = deep ? others : others.filter(page => page === open);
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
  if (!spot) return <Wanted />;
  const wait = awaited(spot, S.page !== null);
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
      {/* folded away until a page is open */}
      <div class="page-names" role="tablist" inert={!S.page}>
        {pages.map(({ id, name, say }) => (
          <button key={id} role="tab" aria-selected={id === open.id} aria-label={say} data-act={`page:${id}`}>
            {name}
          </button>
        ))}
      </div>
      <Story spot={spot} w={w} pages={pages} open={open} />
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
  /** Opens a page of the launch; without a name goes back to the picture of the hour. The open page, tapped again, shows all of them. */
  page(name) {
    const page = name ? named(LAUNCH_PAGES, name) : null;
    if (page && isWide() && S.big) {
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
export const launchPane: PaneView = { Body: Launch, Low };
