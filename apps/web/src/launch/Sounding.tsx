/** The sounding of the current hour. A drag up or down moves the height of the values above it. */
import { useRef } from 'preact/hooks';
import type { Spot } from '@av/pilot';
import { cursorOver, S } from '@av/state';
import { sounding } from '@av/charts';
import { IconButton, Svg } from '@av/ui';
import { viewOf } from '../paint/view.ts';
import { useBeat } from '../parts/hooks.ts';
import { dayHeight, isDeep, tallHeight } from '../parts/pane/index.ts';
import { ValuesAt } from './reading.tsx';
import { heightIn } from './soundingtouch.ts';

export function Sounding({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  useBeat();
  const chart = useRef<HTMLDivElement>(null);
  const h = isDeep() ? tallHeight() : dayHeight();
  return (
    <>
      <ValuesAt spot={spot} chart={chart} read={({ y }) => ({ t: S.t, z: heightIn(spot, y, h) })}>
        <IconButton act="guide:symbols,Sounding" icon="help" label="Symbols" word="" />
      </ValuesAt>
      <div data-slide={`column:${h}`} data-explain="column" ref={chart}>
        <Svg of={sounding(viewOf(spot), { t: S.t, z: cursorOver(spot), w, h })} />
      </div>
    </>
  );
}
