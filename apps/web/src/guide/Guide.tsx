/** The guide: symbols, numbers, accuracy and controls. Its pictures are drawn by the code of the app from example skies. */
import type { ComponentType } from 'preact';
import { lackOf } from '@av/feed';
import { S, type GuidePage } from '../core/state.ts';
import { PageHead } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { Tabs } from '../parts/Tabs.tsx';
import './commands.ts';
import { AccuracyPage } from './pages/AccuracyPage.tsx';
import { ControlsPage } from './pages/ControlsPage.tsx';
import { DaysPage } from './pages/DaysPage.tsx';
import { MapPage } from './pages/MapPage.tsx';
import { NumbersPage } from './pages/NumbersPage.tsx';
import { SkyPage } from './pages/SkyPage.tsx';
import { skies } from './skies/library.ts';

interface Tab {
  readonly id: GuidePage;
  readonly name: string;
  readonly Page: ComponentType;
  /** Needs the example skies. */
  readonly hasSkies?: true;
}
const TABS: readonly Tab[] = [
  { id: 'sky', name: 'Sky', Page: SkyPage, hasSkies: true },
  { id: 'days', name: 'Days', Page: DaysPage, hasSkies: true },
  { id: 'map', name: 'Map', Page: MapPage },
  { id: 'numbers', name: 'Numbers', Page: NumbersPage },
  { id: 'accuracy', name: 'Accuracy', Page: AccuracyPage },
  { id: 'controls', name: 'Controls', Page: ControlsPage }
];
export function Guide() {
  const { id: open, Page, hasSkies = false } = TABS.find(({ id }) => id === S.guide.page)!;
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
