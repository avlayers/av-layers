/** The sky of a launch: an hour, the day by height, or three days. It zooms with the height of the pane. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { Spot } from '@av/pilot';
import { assess, S, shownT, wholeHour } from '@av/state';
import { IconButton, Svg, Toggle } from '@av/ui';
import { picture } from '../paint/picture.ts';
import { GUTTER } from '../paint/sheet.ts';
import { sky, type Strip } from '../paint/sky/index.ts';
import { useBeat } from '../parts/hooks.ts';
import { pictureHeight, unrolled } from '../parts/pane/index.ts';
import { ValuesAt } from './reading.tsx';
import { daysInPicture, isOnDays } from './skydays.ts';
import { isClosed, pointedAt } from './skytouch.ts';

/** Moves the days of a drawing, which stays the same meanwhile. Their names appear when they have their width. */
function moveDays(el: HTMLElement, strip: Strip | null): void {
  for (const days of el.querySelectorAll<SVGGElement>('.sky-days, .sky-names')) {
    days.style.transform = strip ? `translateX(${strip.x}px) scaleX(${strip.scale})` : '';
    if (days.matches('.sky-names')) days.style.opacity = strip ? String(1 - 2 * Math.abs(strip.scale - 1)) : '';
  }
}

/** The slider of the drawing. */
function actionOf() {
  if (!isOnDays())
    return { 'data-slide': 'turn', 'data-act': `page:${S.lastPage}`, role: 'button', tabIndex: 0 } as const;
  return { 'data-slide': 'sky', 'data-gutter': GUTTER, role: 'group' } as const;
}
export function Sky({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  useBeat();
  const el = useRef<HTMLDivElement>(null);
  const { open, h } = unrolled();
  const t = shownT();
  const low = pictureHeight();
  const whole = wholeHour(t);
  const art = isClosed()
    ? { still: picture(spot, whole, assess(spot, whole), { w, h: low }), now: '', label: null, strip: null }
    : sky(spot, { open, t, w, h, ...daysInPicture() });
  useLayoutEffect(() => {
    moveDays(el.current!, art.strip);
    if (!art.label) return;
    const svg = el.current!.querySelector('.sky-art');
    if (svg && svg.getAttribute('aria-label') !== art.label) svg.setAttribute('aria-label', art.label);
  });
  return (
    <>
      <ValuesAt spot={spot} chart={el} read={(at, chart) => pointedAt(spot, at, chart)}>
        <Toggle act={`span:${S.span === 3 ? 1 : 3}`} label="3 days" on={S.span === 3}>
          3 days
        </Toggle>
        <IconButton act="guide:windgram" icon="help" label="Symbols" word="" />
      </ValuesAt>
      <div class="sky" ref={el} data-explain="sky" data-w={w} aria-label={spot.name} {...actionOf()}>
        <Svg of={art.still} />
        <Svg of={art.now} />
      </div>
    </>
  );
}
