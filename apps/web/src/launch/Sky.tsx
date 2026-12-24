/** The drawing of a launch that unrolls: this hour, the day by height, the whole week. It follows the thumb on the pane, frame by frame. */
import { clamp } from '@av/sky/math';
import type { Spot } from '@av/pilot';
import { Svg } from '@av/ui';
import { shownHour, shownT, stopPlay, toward } from '../core/clockwork.ts';
import { animate, calm } from '../core/motion.ts';
import { beat } from '../core/beat.ts';
import { beforeDraw, render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { DAYS, dayOf, FIRST_HOUR, heldToDay, hourOf, HOURS } from '../core/time.ts';
import { liveTag } from '../live/live.ts';
import { sky } from '../paint/sky.ts';
import { picture } from '../paint/picture.ts';
import { EDGE, GUTTER } from '../paint/text.ts';
import { look } from '../core/world.ts';
import { useBeat } from '../shell/hooks.ts';
import { pictureHeight, unrolled } from '../shell/pane.ts';
import { isWide } from '../shell/size.ts';
import { slider, type Touch } from '../shell/sliders.ts';
import { heightAt, pointAt } from './reading.tsx';

/* ---- a day slides in from the side it lies on ---- */
let pan = 0;
let lastDay: number | null = null;
beforeDraw(() => {
  const day = dayOf(S.t);
  const was = lastDay;
  lastDay = day;
  if (was === null || was === day || !S.page || S.pane !== 'launch' || S.week || S.play || calm()) return;
  const start = (pan = pan + (was - day));
  animate('spin', 300 + 60 * Math.min(3, Math.abs(day - was)), u => {
    pan = start * (1 - u);
    beat();
  });
});

/* ---- fingers: on the day a finger picks the hour and reads the height, on the picture it turns the clock ---- */
function pick(touch: Touch): void {
  const w = Number(touch.arg);
  const hours = ((touch.x * w - GUTTER) / (w - GUTTER - EDGE)) * HOURS.length;
  const day = dayOf(S.t) * 24;
  const hour = heldToDay(Math.floor(hours) + FIRST_HOUR);
  const spot = S.site;
  toward(day + heldToDay(FIRST_HOUR + hours - 0.5), day + shownHour());
  if (day + hour !== S.t) {
    S.t = day + hour;
    render();
  }
  if (!spot) return;
  const box = touch.el.getBoundingClientRect();
  const scale = box.width / w;
  const h = box.height / scale;
  const y = touch.y * h;
  const inside = y > -30 && y < h + 60;
  pointAt(
    inside
      ? {
          spot,
          t: day + hour,
          z: heightAt(spot, y, h),
          x: touch.clientX,
          y: touch.clientY,
          ringX: box.left + (GUTTER + ((hour - FIRST_HOUR + 0.5) * (w - GUTTER - EDGE)) / HOURS.length) * scale,
          ringY: box.top + clamp(y, 2, h - 9) * scale
        }
      : null
  );
  beat();
}
const rest = (): void => {
  S.scrub = false;
  pointAt(null);
  toward(S.t);
  render();
};
slider('sky', {
  sideways: true,
  start(touch) {
    stopPlay();
    S.scrub = true;
    pick(touch);
  },
  move: pick,
  end: rest
});
const PIXELS_PER_HOUR = 26;
let turned = 0;
slider('turn', {
  sideways: true,
  pullOnly: true,
  start() {
    stopPlay();
    S.scrub = true;
    turned = shownT();
  },
  move({ dx }) {
    const day = dayOf(turned) * 24;
    const hour = heldToDay(turned - day + dx / PIXELS_PER_HOUR);
    toward(day + hour);
    if (day + Math.round(hour) !== S.t) {
      S.t = day + Math.round(hour);
      render();
    }
  },
  end: rest
});
slider('week', {
  sideways: true,
  move({ x }) {
    const day = Math.floor(clamp(x, 0, 0.999) * DAYS) + Math.min(0, dayOf(S.t));
    const t = day * 24 + hourOf(S.t);
    if (t !== S.t) {
      S.t = t;
      render();
    }
  },
  end() {
    S.week = false;
    render();
  }
});

export function Sky({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  useBeat();
  const { zoom, h } = unrolled();
  const t = shownT();
  const day = S.page || isWide();
  const does = !day
    ? { 'data-slide': 'turn', 'data-act': 'page:sky', role: 'button' as const, tabIndex: 0 }
    : { 'data-slide': S.week ? 'week' : `sky:${w}`, role: 'group' as const };
  const whole = dayOf(t) * 24 + heldToDay(Math.round(hourOf(t)));
  const art =
    zoom <= 0.004
      ? picture(spot, whole, look(spot, whole), { w, h: pictureHeight(), over: liveTag(spot, w, pictureHeight()) })
      : sky(spot, { zoom, t, w, h, h2: h, pan });
  return (
    <div
      class="sky"
      data-explain="sky"
      data-w={w}
      data-gutter={day && !S.week ? GUTTER : undefined}
      aria-label={spot.name}
      {...does}
    >
      <Svg of={art} />
    </div>
  );
}
