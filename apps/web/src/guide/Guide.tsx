/**
 * The guide. Nothing in it is a screenshot: every picture is drawn by the code that draws the real thing, from example skies.
 * First what you see and what it means for a flight, then, smaller, how it is worked out and how far to trust it.
 */
import type { ComponentType } from 'preact';
import { Icon, Loading } from '@av/ui';
import { render } from '../core/run.ts';
import { S, type GuidePage } from '../core/state.ts';
import './commands.ts';
import { DaysPage } from './pages/DaysPage.tsx';
import { HandsPage } from './pages/HandsPage.tsx';
import { MapPage } from './pages/MapPage.tsx';
import { NumbersPage } from './pages/NumbersPage.tsx';
import { SkyPage } from './pages/SkyPage.tsx';
import { TrustPage } from './pages/TrustPage.tsx';
import { loadSkies, skies } from './skies/library.ts';

interface Tab {
  readonly id: GuidePage;
  readonly name: string;
  readonly Page: ComponentType;
  /** Waits for the example skies. */
  readonly hasSkies?: true;
}
const TABS: readonly Tab[] = [
  { id: 'sky', name: 'Sky', Page: SkyPage, hasSkies: true },
  { id: 'days', name: 'Days', Page: DaysPage, hasSkies: true },
  { id: 'map', name: 'Map', Page: MapPage },
  { id: 'nums', name: 'Numbers', Page: NumbersPage },
  { id: 'trust', name: 'Trust', Page: TrustPage },
  { id: 'hands', name: 'Hands', Page: HandsPage }
];
/** Lines of words get no wider than this on a big screen, px. */
const WIDEST = 720;
export function Guide() {
  const { id: open, Page, hasSkies = false } = TABS.find(({ id }) => id === S.guide.page)!;
  const isWaiting = hasSkies && !skies();
  if (isWaiting) void loadSkies().then(render);
  return (
    <>
      <header class="page-head">
        <button class="icon-button" data-act="shut" aria-label="Back">
          <Icon id="back" size={26} weight={2.6} />
        </button>
        <div class="page-names" role="tablist">
          {TABS.map(({ id, name }) => (
            <button key={id} role="tab" aria-selected={id === open} data-act={`guide:${id}`}>
              {name}
            </button>
          ))}
        </div>
      </header>
      <div class="guide" data-scroll key={open} style={{ '--most': `${WIDEST}px` }}>
        {isWaiting ? <Loading label="Loading" /> : <Page />}
      </div>
    </>
  );
}
