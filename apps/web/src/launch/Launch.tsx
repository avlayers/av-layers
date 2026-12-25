/**
 * One place, told in three depths. Low: this hour as a picture. Middle: one page of the day. Full screen: every page in one long scroll, with
 * the page names as places to jump to. The pane decides how deep (parts/pane), this file says what is on it.
 */
import type { Spot } from '@av/pilot';
import { IconButton } from '@av/ui';
import { define, named } from '../core/run.ts';
import { paneWidth } from '../core/size.ts';
import { LAUNCH_PAGES, S } from '../core/state.ts';
import { awaited, feed } from '../core/world.ts';
import { LayersButton, ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { Head } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { isDeep, isTight, scrollTo } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { Away } from './Away.tsx';
import { GlideButton, LaunchHead, SaveButton, ShareButton } from './LaunchHead.tsx';
import { Page, pagesOf } from './pages.tsx';
import { Reading } from './reading.tsx';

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
/** A place that is only known by its position, until the ground there has loaded. */
function Wanted() {
  const { want } = S;
  return (
    <>
      <Head tone="plain" title={want?.name ?? ' '} words={want?.name ?? ''} />
      <Nothing of={want && feed().spot(want, want.name)} />
    </>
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
  const [sky, ...others] = pages;
  const open = others.find(({ id }) => id === S.page) ?? sky!;
  const deep = isDeep();
  const shown = deep ? others : others.filter(page => page === open);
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
      <div class="story" data-deep={deep ? '' : undefined} data-scroll={deep ? '' : undefined}>
        <Page of={sky!} spot={spot} w={w} />
        {shown.map(page => (
          <Page key={page.id} of={page} isOver={!deep} spot={spot} w={w} />
        ))}
      </div>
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
