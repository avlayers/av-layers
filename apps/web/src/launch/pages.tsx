/** The pages of a launch. */
import type { ComponentType } from 'preact';
import type { Spot } from '@av/pilot';
import { Svg } from '@av/ui';
import { isLandscape, isWide } from '../core/size.ts';
import { LAUNCH_PAGES, type LaunchPage } from '../core/state.ts';
import { LivePage } from '../live/LivePage.tsx';
import { nearest } from '../live/stations.ts';
import { dayHeight } from '../parts/pane/index.ts';
import { checksChart } from './checks/index.ts';
import { ModelsPage } from './models.tsx';
import { PlacePage } from './PlacePage.tsx';
import { RunsPage } from './runs.tsx';
import { Sky } from './Sky.tsx';
import { sounding } from './sounding.ts';
import { throughTheDay } from './through.ts';

interface PageProps {
  readonly spot: Spot;
  readonly w: number;
}
export interface PageView {
  readonly id: LaunchPage;
  readonly name: string;
  /** For screen readers. */
  readonly label: string;
  readonly Body: ComponentType<PageProps>;
}
const Checks = ({ spot, w }: PageProps) => <Svg of={checksChart(spot, w)} />;
/** Height of the sounding in the wide layout, px. */
const WIDE_H = 268;
const Sounding = ({ spot, w }: PageProps) => (
  <>
    <Svg of={sounding(spot, w, isWide() ? WIDE_H : dayHeight())} />
    <Svg of={throughTheDay(spot, w)} />
  </>
);
const PAGES: Readonly<Record<LaunchPage, Omit<PageView, 'id'>>> = {
  sky: { name: 'Sky', label: 'Lift, cloud and wind by height', Body: Sky },
  why: { name: 'Checks', label: 'Checks for every hour', Body: Checks },
  sound: { name: 'Sounding', label: 'Temperature by height', Body: Sounding },
  models: { name: 'Models', label: 'Comparison of the models', Body: ModelsPage },
  runs: { name: 'Runs', label: 'Changes between model runs', Body: RunsPage },
  live: { name: 'Live', label: 'Measured wind', Body: LivePage },
  info: { name: 'Place', label: 'Launch and landing', Body: PlacePage }
};
/** False only if it is certain that no station is near. */
function mayHaveStation(spot: Spot): boolean {
  const near = nearest(spot, 1);
  return near.state !== 'ready' || near.value.length > 0;
}
export const pagesOf = (spot: Spot): readonly PageView[] =>
  LAUNCH_PAGES.filter(id => id !== 'live' || mayHaveStation(spot)).map(id => ({ id, ...PAGES[id] }));

/** One page. With `isOver` it covers the day. In landscape on a phone it scrolls; elsewhere the pane is pulled up instead. */
export function Page({
  of: { id, Body },
  isOver = false,
  spot,
  w
}: PageProps & { readonly of: PageView; readonly isOver?: boolean }) {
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
