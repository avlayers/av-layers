/** The guide. Its pictures are drawn by the code of the app from example skies. */
import type { ComponentType } from 'preact';
import { lackOf } from '@av/feed';
import { GUIDE_PAGES, S, type GuidePage } from '../core/state.ts';
import { PageHead } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { Tabs } from '../parts/Tabs.tsx';
import './commands.ts';
import { AccuracyPage } from './pages/AccuracyPage.tsx';
import { ControlsPage } from './pages/ControlsPage.tsx';
import { DaysPage } from './pages/DaysPage.tsx';
import { MapPage } from './pages/MapPage.tsx';
import { SignsPage } from './pages/SignsPage.tsx';
import { SkyPage } from './pages/SkyPage.tsx';
import { skies } from './skies/library.ts';

interface Tab {
  readonly name: string;
  readonly Page: ComponentType;
  /** Needs the example skies. */
  readonly hasSkies?: true;
}
const PAGES: Readonly<Record<GuidePage, Tab>> = {
  sky: { name: 'Sky', Page: SkyPage, hasSkies: true },
  days: { name: 'Days', Page: DaysPage, hasSkies: true },
  signs: { name: 'Signs', Page: SignsPage },
  map: { name: 'Map', Page: MapPage },
  accuracy: { name: 'Accuracy', Page: AccuracyPage },
  controls: { name: 'Controls', Page: ControlsPage }
};
const TABS = GUIDE_PAGES.map(id => ({ id, name: PAGES[id].name }));
export function Guide() {
  const { page: open } = S.guide;
  const { Page, hasSkies = false } = PAGES[open];
  const lack = hasSkies ? lackOf(skies()) : null;
  return (
    <>
      <PageHead>
        <Tabs of={TABS} open={open} act="guide" />
      </PageHead>
      <div class="guide" data-scroll key={open}>
        {lack ? <Nothing of={lack} /> : <Page />}
      </div>
    </>
  );
}
