/** The sounding of the current hour. A drag up or down moves the height of the values above it. */
import { useRef } from 'preact/hooks';
import type { Spot } from '@av/pilot';
import { asSlider, type Hits } from '@av/sky/svg';
import { cursorOver, heightText, isAbove, S } from '@av/state/view';
import { sounding } from '@av/charts';
import { IconButton, Svg } from '@av/ui';
import { viewOf } from '../paint/view.ts';
import { useBeat } from '../parts/hooks.ts';
import { dayHeight, isDeep, tallHeight } from '../parts/pane/index.ts';
import { ValuesAt } from './reading.tsx';
import { heightIn, heightRange } from './soundingtouch.ts';

export function Sounding({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  useBeat();
  const hits: Hits = [];
  const chart = useRef<HTMLDivElement>(null);
  const h = isDeep() ? tallHeight() : dayHeight();
  const z = cursorOver(spot);
  const view = viewOf(spot);
  const [low, high] = heightRange(view, h);
  const text = `${heightText(z, spot)} ${S.units.height} ${isAbove(spot) ? 'AGL' : 'MSL'}`;
  return (
    <>
      <ValuesAt spot={spot} chart={chart} read={({ y }) => ({ t: S.t, z: heightIn(spot, y, h) })}>
        <IconButton act="guide:symbols,Sounding" icon="help" label="Symbols" word="" />
      </ValuesAt>
      <div data-slide={`column:${h}`} data-explain="column" ref={chart}>
        <Svg
          of={sounding(view, { t: S.t, z, w, h, hits })}
          hits={hits}
          surface={{
            'aria-orientation': 'vertical',
            ...asSlider({ label: 'Sounding height', now: z, range: [Math.min(low, z), Math.max(high, z)], text })
          }}
        />
      </div>
    </>
  );
}
