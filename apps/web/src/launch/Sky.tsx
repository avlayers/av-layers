/** The sky of a launch: an hour, the day by height, or three days. It zooms with the height of the pane. */
import { useRef } from 'preact/hooks';
import { callText, type Spot } from '@av/pilot';
import type { Hits } from '@av/sky/svg';
import { nowGeo } from '@av/sky';
import { assess, cursorOver, dayLabel, dayOf, format, S, shownT, wholeHour } from '@av/state/view';
import { IconButton, Svg, Toggle } from '@av/ui';
import { GUTTER, PICTURE_H, sky } from '@av/charts';
import { picture, pictureArt } from '../paint/picture.ts';
import { airOf, placeOf } from '../paint/place.ts';
import { viewOf } from '../paint/view.ts';
import { useBeat } from '../parts/hooks.ts';
import { pictureHeight, unrolled } from '../parts/pane/index.ts';
import { ValuesAt } from './reading.tsx';
import { daysInPicture, isOnDays } from './skydays.ts';
import { isClosed, pointedAt } from './skytouch.ts';

/** The picture of the hour, in the drawing that opens into the days. */
const hourPicture = (spot: Spot, whole: number, w: number, hits: Hits) => ({
  geo: nowGeo(placeOf(spot), airOf(spot, whole), w, PICTURE_H),
  art: (down: number) =>
    pictureArt(spot, whole, assess(spot, whole), { w, h: PICTURE_H, hits, down, id: `o${spot.id}` })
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
  const hits: Hits = [];
  const art = isClosed()
    ? { still: picture(spot, whole, assess(spot, whole), { w, h: low, hits }), now: null, label: null, strip: null }
    : sky(viewOf(spot), {
        open,
        t,
        z: cursorOver(spot),
        w,
        h,
        ...daysInPicture(),
        hits,
        picture: () => hourPicture(spot, whole, w, hits)
      });
  const { strip } = art;
  const days = isOnDays();
  const style = strip && {
    '--days': `translateX(${strip.x}px) scaleX(${strip.scale})`,
    '--names': 1 - 2 * Math.abs(strip.scale - 1)
  };
  return (
    <>
      <ValuesAt spot={spot} chart={el} read={(at, chart) => pointedAt(spot, at, chart)}>
        <Toggle act={`span:${S.span === 3 ? 1 : 3}`} label="3 days" on={S.span === 3}>
          3 days
        </Toggle>
        <IconButton act="guide:windgram" icon="help" label="Symbols" word="" />
      </ValuesAt>
      <div
        class="sky"
        ref={el}
        style={style ?? undefined}
        data-explain="sky"
        data-w={w}
        aria-label={spot.name}
        data-slide={days ? 'sky' : 'turn'}
        data-gutter={days ? GUTTER : undefined}
        role="group"
      >
        <Svg
          of={art.still}
          hits={hits}
          surface={
            days
              ? undefined
              : { role: 'button', tabindex: 0, 'aria-label': spot.name, 'data-act': `page:${S.lastPage}` }
          }
          {...(art.label && { 'aria-label': labelAt(art.label, spot, whole) })}
        />
        {art.now && <Svg of={art.now} />}
      </div>
    </>
  );
}
