/** The pages of a launch. */
import type { ComponentType } from 'preact';
import type { Hits } from '@av/sky/svg';
import type { Spot } from '@av/pilot';
import { isLandscape, LAUNCH_PAGES, type LaunchPage } from '@av/state/view';
import { Svg } from '@av/ui';
import { meteogram } from './meteogram/index.ts';
import { ModelsPage } from './models.tsx';
import { PlacePage } from './PlacePage.tsx';
import { RunsPage } from './runs.tsx';
import { Sky } from './Sky.tsx';
import { Sounding } from './Sounding.tsx';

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
function Meteogram({ spot, w }: PageProps) {
  const hits: Hits = [];
  return <Svg of={meteogram(spot, w, hits)} hits={hits} />;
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
  inert,
  spot,
  w
}: PageProps & { readonly id: LaunchPage; readonly isOver?: boolean; readonly inert?: boolean }) {
  const { Body } = PAGES[id];
  return (
    <section
      class={isOver ? 'over' : undefined}
      data-section={id}
      inert={inert}
      data-scroll={isOver && isLandscape() ? '' : undefined}
    >
      <Body spot={spot} w={w} />
    </section>
  );
}
