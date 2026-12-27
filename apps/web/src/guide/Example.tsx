/** An example sky as a card. The open card has a readout for a touched place, like the real picture. */
import type { ComponentChildren } from 'preact';
import type { Limits } from '@av/pilot';
import type { Topic } from '@av/sky';
import { clamp } from '@av/sky/math';
import { asSlider, circle, drawing } from '@av/sky/svg';
import { Icon, Svg } from '@av/ui';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { AirValues } from '../launch/reading.tsx';
import { timeLine } from '../paint/sheet.ts';
import { dayOf } from './skies/library.ts';
import { paintSky, placeIn, WHOLE, type Paper, type View } from './skies/paint.ts';
import { pointAt } from './skies/point.ts';

const SMALL = { w: 172, h: 104, detail: 'card' } as const;
const LARGE = { w: 366, h: 250, detail: 'full' } as const;
/** Hours with wind barbs in the open picture, except near its edges, and on the card about the limits. */
const BARBS = [8, 10, 12, 14, 16, 18, 20] as const;
const ON_CARD = [8, 11, 14, 17] as const;
const RIM = 0.4;
/** The marker stays above the ground, as a share of the picture. */
const LOWEST = 0.95;

interface PictureProps {
  readonly sky: string;
  readonly view: View;
  /** The marker starts at this topic, or in the middle. */
  readonly topic?: Topic;
  /** Compared with the wind in the open picture. */
  readonly limits?: Limits | undefined;
}
function OpenPicture({ sky, view, topic, limits }: PictureProps) {
  const { from = WHOLE.from, to = WHOLE.to, key = sky } = view;
  const barbs = BARBS.filter(hour => hour > from + RIM && hour < to - RIM);
  const paper: Paper = { ...view, ...LARGE, barbs, key: `${key}-open`, ...(limits ? { limits } : {}) };
  const { probe } = S.guide;
  const isMoved = probe?.id === key;
  const point = isMoved ? probe : pointAt(sky, paper, topic);
  const { hour, z } = placeIn(sky, paper, point);
  const { w, h } = LARGE;
  const x = point.u * w;
  const marker = timeLine(x, h) + circle('time-dot', x, Math.min(point.v, LOWEST) * h, 6);
  return (
    <>
      <div
        class="guide-live"
        data-slide={`probe:${key}`}
        {...asSlider({ label: 'Values at the cursor', now: Math.round(hour), range: [from, to] })}
      >
        <Svg of={drawing('sky-art', { width: w, height: h }, paintSky(sky, paper) + marker)} />
      </div>
      <div class="guide-read">
        <time>{Math.round(hour)}</time>
        <AirValues day={dayOf(sky)} hour={hour} z={z} spot={null} topic={isMoved ? undefined : topic} />
      </div>
    </>
  );
}
function SmallPicture({ sky, view }: Pick<PictureProps, 'sky' | 'view'>) {
  const paper: Paper = { ...view, ...SMALL, ...(view.limits && { barbs: ON_CARD }) };
  return <Svg of={drawing('sky-art', { width: SMALL.w, height: SMALL.h }, paintSky(sky, paper))} />;
}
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
