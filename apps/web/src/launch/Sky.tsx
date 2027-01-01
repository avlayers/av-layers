/** The sky of a launch: an hour, the day by height, or three days. It zooms with the height of the pane. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { callText, type Spot } from '@av/pilot';
import { nowGeo } from '@av/sky';
import { assess, cursorOver, dayLabel, dayOf, format, S, shownT, wholeHour } from '@av/state/view';
import { IconButton, Svg, Toggle } from '@av/ui';
import { GUTTER, PICTURE_H, sky, type Strip } from '@av/charts';
import { picture, pictureArt } from '../paint/picture.ts';
import { airOf, placeOf } from '../paint/place.ts';
import { viewOf } from '../paint/view.ts';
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
/** The picture of the hour, in the drawing that opens into the days. */
const hourPicture = (spot: Spot, whole: number, w: number) => ({
  geo: nowGeo(placeOf(spot), airOf(spot, whole), w, PICTURE_H),
  art: () => pictureArt(spot, whole, assess(spot, whole), { w, h: PICTURE_H, id: `o${spot.id}` })
});
/** The name of the drawing with its hour and verdict. */
const labelAt = (label: string, spot: Spot, whole: number): string =>
  `${label} ${dayLabel(dayOf(whole)).long}, ${format().clock(whole)}: ${callText(assess(spot, whole).call)}`;
export function Sky({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  useBeat();
  const el = useRef<HTMLDivElement>(null);
  const { open, h } = unrolled();
  const t = shownT();
  const low = pictureHeight();
  const whole = wholeHour(t);
  const art = isClosed()
    ? { still: picture(spot, whole, assess(spot, whole), { w, h: low }), now: '', label: null, strip: null }
    : sky(viewOf(spot), {
        open,
        t,
        z: cursorOver(spot),
        w,
        h,
        ...daysInPicture(),
        picture: () => hourPicture(spot, whole, w)
      });
  useLayoutEffect(() => {
    moveDays(el.current!, art.strip);
    if (!art.label) return;
    const label = labelAt(art.label, spot, whole);
    const svg = el.current!.querySelector('.sky-art');
    if (svg && svg.getAttribute('aria-label') !== label) svg.setAttribute('aria-label', label);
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
