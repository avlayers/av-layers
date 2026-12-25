/** An example sky as a small card; open, it answers to a finger like the real one. */
import type { ComponentChildren } from 'preact';
import type { Limits } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import { Icon, Svg } from '@av/ui';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { AirWords } from '../launch/reading.tsx';
import { airAt, paintSky, WHOLE, type Paper, type View } from './skies/paint.ts';
import { pointAt } from './skies/point.ts';

const SMALL = { w: 172, h: 104, detail: 1 } as const;
const LARGE = { w: 366, h: 196, detail: 2 } as const;
/** Hours with wind barbs on the open picture, those near its edges left out. */
const BARBS = [7, 10, 13, 16, 19] as const;
const RIM = 0.6;
/** The ring stays over the ground, share of the picture. */
const LOWEST = 0.95;
const svg = (w: number, h: number, body: string): string =>
  `<svg viewBox="0 0 ${w} ${h}" width="100%" preserveAspectRatio="xMidYMid slice">${body}</svg>`;

interface PictureProps {
  readonly sky: string;
  readonly view: View;
  /** What it is about: the finger points there first. */
  readonly topic: string;
  /** What the open picture compares the wind with. The small one only shows the weather. */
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
  const [x, y] = [f(point.u * w), f(Math.min(point.v, LOWEST) * h)];
  const finger = `<path d="M${x} 0V${h}" stroke="#fff" stroke-width="4.600" stroke-opacity=".85"/><path d="M${x} 0V${h}" stroke="${light.time}" stroke-width="2.200"/><circle cx="${x}" cy="${y}" r="6" fill="#fff" stroke="${light.time}" stroke-width="3"/>`;
  return (
    <>
      <div
        class="guide-live"
        data-slide={`probe:${key}`}
        role="slider"
        tabIndex={0}
        aria-label="Touch the picture to read it"
        aria-valuenow={Math.round(hour)}
      >
        <Svg of={svg(w, h, paintSky(sky, paper) + finger)} />
      </div>
      <div class="guide-read">
        <time>{Math.round(hour)}</time>
        <AirWords air={air} z={z} spot={null} />
      </div>
    </>
  );
}
interface ExampleProps extends PictureProps {
  readonly id: string;
  readonly name: string;
  /** The words under the open picture. */
  readonly children?: ComponentChildren;
}
export function Example({ id, name, children, ...picture }: ExampleProps) {
  const { sky, view } = picture;
  const isOpen = S.guide.topic === id;
  return (
    <div class="guide-card" data-open={isOpen ? '' : undefined}>
      <button data-act={`guide-topic:${id}`} aria-expanded={isOpen}>
        {!isOpen && <Svg of={svg(SMALL.w, SMALL.h, paintSky(sky, { ...view, ...SMALL }))} />}
        <b>{name}</b>
        <Icon id={isOpen ? 'up' : 'down'} size={16} weight={2.8} />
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
/** One step of an arrow key, a share of the picture. */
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
