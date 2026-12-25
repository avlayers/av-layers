/** An example sky as a card. The open card has a readout for a touched place, like the real picture. */
import type { ComponentChildren } from 'preact';
import type { Limits } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { circle, drawing } from '@av/sky/svg';
import { Icon, Svg } from '@av/ui';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { AirValues } from '../launch/reading.tsx';
import { timeLine } from '../paint/sheet.ts';
import { airAt, paintSky, WHOLE, type Paper, type View } from './skies/paint.ts';
import { pointAt } from './skies/point.ts';

const SMALL = { w: 172, h: 104, detail: 'card' } as const;
const LARGE = { w: 366, h: 196, detail: 'full' } as const;
/** Hours with wind barbs in the open picture, except near its edges. */
const BARBS = [7, 10, 13, 16, 19] as const;
const RIM = 0.6;
/** The marker stays above the ground, as a share of the picture. */
const LOWEST = 0.95;

interface PictureProps {
  readonly sky: string;
  readonly view: View;
  /** The marker starts at this topic. */
  readonly topic: string;
  /** Compared with the wind in the open picture. */
  readonly limits?: Limits | undefined;
}
function OpenPicture({ sky, view, topic, limits }: PictureProps) {
  const { from = WHOLE.from, to = WHOLE.to, key = sky } = view;
  const barbs = BARBS.filter(hour => hour > from + RIM && hour < to - RIM);
  const paper: Paper = { ...view, ...LARGE, barbs, key: `${key}-open`, ...(limits ? { limits } : {}) };
  const { probe } = S.guide;
  const point = probe?.id === key ? probe : pointAt(sky, paper, topic);
  const { hour, air, z } = airAt(sky, paper, point);
  const { w, h } = LARGE;
  const x = point.u * w;
  const marker = timeLine(x, h) + circle('time-dot', x, Math.min(point.v, LOWEST) * h, 6);
  return (
    <>
      <div
        class="guide-live"
        data-slide={`probe:${key}`}
        role="slider"
        tabIndex={0}
        aria-label="Readout of the picture"
        aria-valuenow={Math.round(hour)}
      >
        <Svg of={drawing('sky-art', { width: w, height: h }, paintSky(sky, paper) + marker)} />
      </div>
      <div class="guide-read">
        <time>{Math.round(hour)}</time>
        <AirValues air={air} z={z} spot={null} />
      </div>
    </>
  );
}
const SmallPicture = ({ sky, view }: Pick<PictureProps, 'sky' | 'view'>) => (
  <Svg of={drawing('sky-art', { width: SMALL.w, height: SMALL.h }, paintSky(sky, { ...view, ...SMALL }))} />
);
interface ExampleProps extends PictureProps {
  readonly id: string;
  readonly name: string;
  /** Text below the open picture. */
  readonly children?: ComponentChildren;
}
export function Example({ id, name, children, ...picture }: ExampleProps) {
  const { sky, view } = picture;
  const isOpen = S.guide.topic === id;
  return (
    <div class="guide-card" data-open={isOpen ? '' : undefined}>
      <button data-act={`guide-topic:${id}`} aria-expanded={isOpen}>
        {!isOpen && <SmallPicture sky={sky} view={view} />}
        <b>{name}</b>
        <Icon id={isOpen ? 'up' : 'down'} size="sm" bold />
      </button>
      {isOpen && (
        <>
          <OpenPicture {...picture} />
          {children}
        </>
      )}
    </div>
  );
}
/** Step of an arrow key as a share of the picture. */
const STEP = 1 / 12;
const probeAt = (id: string, u: number, v: number): void => {
  S.guide = { ...S.guide, probe: { id, u: clamp(u), v: clamp(v) } };
};
slider('probe', {
  sideways: true,
  move({ x, y, arg }) {
    probeAt(arg, x, y);
    render();
  },
  step(by, arg) {
    const { u, v } = S.guide.probe?.id === arg ? S.guide.probe : { u: 0.5, v: 0.5 };
    probeAt(arg, u + by * STEP, v);
  }
});
