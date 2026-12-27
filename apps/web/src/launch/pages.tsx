/** The pages of a launch. */
import type { ComponentType } from 'preact';
import { useRef } from 'preact/hooks';
import type { Spot } from '@av/pilot';
import { IconButton, Svg } from '@av/ui';
import { isLandscape } from '../core/size.ts';
import { LAUNCH_PAGES, S, type LaunchPage } from '../core/state.ts';
import { useBeat } from '../parts/hooks.ts';
import { dayHeight, isDeep, tallHeight } from '../parts/pane/index.ts';
import { meteogram } from './meteogram/index.ts';
import { ModelsPage } from './models.tsx';
import { PlacePage } from './PlacePage.tsx';
import { ValuesAt } from './reading.tsx';
import { RunsPage } from './runs.tsx';
import { Sky } from './Sky.tsx';
import { heightIn, sounding } from './sounding.ts';

interface PageProps {
  readonly spot: Spot;
  readonly w: number;
}
interface PageView {
  readonly name: string;
  /** For screen readers. */
  readonly label: string;
  readonly Body: ComponentType<PageProps>;
}
const Meteogram = ({ spot, w }: PageProps) => <Svg of={meteogram(spot, w)} />;
function Sounding({ spot, w }: PageProps) {
  useBeat();
  const chart = useRef<HTMLDivElement>(null);
  const h = isDeep() ? tallHeight() : dayHeight();
  return (
    <>
      <ValuesAt spot={spot} chart={chart} read={({ y }) => ({ t: S.t, z: heightIn(spot, y, h) })}>
        <IconButton act="guide:symbols,Sounding" icon="help" label="Symbols" word="" />
      </ValuesAt>
      <div data-slide={`column:${h}`} data-explain="column" ref={chart}>
        <Svg of={sounding(spot, w, h)} />
      </div>
    </>
  );
}
const PAGES: Readonly<Record<LaunchPage, PageView>> = {
  windgram: { name: 'Windgram', label: 'Wind, thermals and cloud by height', Body: Sky },
  meteogram: { name: 'Meteogram', label: 'Hourly values and limits', Body: Meteogram },
  sounding: { name: 'Sounding', label: 'Temperature by height', Body: Sounding },
  models: { name: 'Models', label: 'Model comparison', Body: ModelsPage },
  runs: { name: 'Runs', label: 'Previous model runs', Body: RunsPage },
  info: { name: 'Info', label: 'Launch', Body: PlacePage }
};
export const pageTabs = LAUNCH_PAGES.map(id => ({ id, name: PAGES[id].name, label: PAGES[id].label }));

/** One page. With `isOver` it covers the day. In landscape on a phone it scrolls; elsewhere the pane is pulled up instead. */
export function Page({
  id,
  isOver = false,
  spot,
  w
}: PageProps & { readonly id: LaunchPage; readonly isOver?: boolean }) {
  const { Body } = PAGES[id];
  return (
    <section
      class={isOver ? 'over' : undefined}
      data-section={id}
      data-scroll={isOver && isLandscape() ? '' : undefined}
    >
      <Body spot={spot} w={w} />
    </section>
  );
}
