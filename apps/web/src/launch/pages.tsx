/** The pages of a launch, in the order they are read. */
import type { ComponentType } from 'preact';
import type { Spot } from '@av/pilot';
import { Svg } from '@av/ui';
import { isLow, isWide } from '../core/size.ts';
import type { LaunchPage } from '../core/state.ts';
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
  /** The question it answers, for screen readers. */
  readonly say: string;
  readonly Body: ComponentType<PageProps>;
}
const Checks = ({ spot, w }: PageProps) => <Svg of={checksChart(spot, w)} />;
/** Height of the sounding on a big screen, px. */
const WIDE_H = 268;
const Sounding = ({ spot, w }: PageProps) => (
  <>
    <Svg of={sounding(spot, w, isWide() ? WIDE_H : dayHeight())} />
    <Svg of={throughTheDay(spot, w)} />
  </>
);
const PAGES: readonly PageView[] = [
  { id: 'sky', name: 'Sky', say: 'Lift, cloud and wind by height', Body: Sky },
  { id: 'why', name: 'Checks', say: 'Every check, every hour', Body: Checks },
  { id: 'sound', name: 'Sounding', say: 'Temperature by height', Body: Sounding },
  { id: 'models', name: 'Models', say: 'Do the forecasts agree?', Body: ModelsPage },
  { id: 'runs', name: 'Runs', say: 'How the forecast changed', Body: RunsPage },
  { id: 'live', name: 'Live', say: 'Measured wind', Body: LivePage },
  { id: 'info', name: 'Place', say: 'Launch and landing', Body: PlacePage }
];
/** Somebody measures here, or nobody can tell. */
function mayMeasure(spot: Spot): boolean {
  const near = nearest(spot, 1);
  return near.state !== 'ready' || near.value.length > 0;
}
export const pagesOf = (spot: Spot): readonly PageView[] => PAGES.filter(({ id }) => id !== 'live' || mayMeasure(spot));

/** One page. `isOver`: it lies over the day, which stays drawn below it. Beside the map it scrolls by itself, elsewhere the pane is pulled up. */
export function Page({
  of: { id, Body },
  isOver = false,
  spot,
  w
}: PageProps & { readonly of: PageView; readonly isOver?: boolean }) {
  return (
    <section class={isOver ? 'over' : undefined} data-section={id} data-scroll={isOver && isLow() ? '' : undefined}>
      <Body spot={spot} w={w} />
    </section>
  );
}
