/** The guide. Its pictures are drawn by the code of the app from example skies. */
import type { ComponentType } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { lackOf } from '@av/feed';
import { GUIDE_PAGES, S, type GuidePage } from '@av/state/view';
import { PageHead } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { Tabs } from '../parts/Tabs.tsx';
import './commands.ts';
import { AccuracyPage } from './pages/AccuracyPage.tsx';
import { ControlsPage } from './pages/ControlsPage.tsx';
import { ExamplesPage } from './pages/ExamplesPage.tsx';
import { MapPage } from './pages/MapPage.tsx';
import { SymbolsPage } from './pages/SymbolsPage.tsx';
import { WindgramPage } from './pages/WindgramPage.tsx';
import { skies } from './skies/library.ts';

interface Tab {
  readonly name: string;
  readonly Page: ComponentType;
  /** Needs the example skies. */
  readonly hasSkies?: true;
}
const PAGES: Readonly<Record<GuidePage, Tab>> = {
  windgram: { name: 'Windgram', Page: WindgramPage, hasSkies: true },
  examples: { name: 'Examples', Page: ExamplesPage, hasSkies: true },
  symbols: { name: 'Symbols', Page: SymbolsPage },
  map: { name: 'Map', Page: MapPage },
  accuracy: { name: 'Accuracy', Page: AccuracyPage },
  controls: { name: 'Controls', Page: ControlsPage }
};
const TABS = GUIDE_PAGES.map(id => ({ id, name: PAGES[id].name }));
export function Guide() {
  const { page: open, part } = S.guide;
  const { Page, hasSkies = false } = PAGES[open];
  const lack = hasSkies ? lackOf(skies()) : null;
  const sheet = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (part) sheet.current?.querySelector(`[data-part="${part}"]`)?.scrollIntoView();
  }, [open, part]);
  /* Tab stops at the text to scroll it, unless a control in it takes the stop */
  useLayoutEffect(() => {
    const text = sheet.current!;
    text.tabIndex = text.querySelector('button, a, input') ? -1 : 0;
  });
  return (
    <>
      <PageHead tabs={<Tabs of={TABS} open={open} act={id => `guide:${id}`} />} />
      <div class="guide" data-scroll key={open} ref={sheet}>
        {lack ? <Nothing of={lack} /> : <Page />}
      </div>
    </>
  );
}
