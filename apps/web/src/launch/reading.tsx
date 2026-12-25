/** The reading under a finger: how high it is, what the wind, the air and the lift do there, and what the thing under it is called. */
import { windVerdict, type Spot } from '@av/pilot';
import { nowGeo, probe, shapes, WORDS, type Air } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { Icon, Svg } from '@av/ui';
import { paneWidth } from '../core/size.ts';
import { S } from '../core/state.ts';
import { wholeHour } from '../core/time.ts';
import { explain } from '../core/touch.ts';
import { heightText, limitsNow, U } from '../core/world.ts';
import { airOf, placeOf } from '../paint/place.ts';
import { heightAt } from '../paint/sky/index.ts';
import { useBeat } from '../parts/hooks.ts';
import { thingAt } from './thing.ts';

/** What the air does at one height: the numbers a finger on the sky, or on a picture of the guide, reads out. */
export function AirWords({ air, z, spot }: { readonly air: Air; readonly z: number; readonly spot: Spot | null }) {
  const format = U();
  const { wind, temp, rh } = probe(air, z);
  const thing = thingAt(air, z);
  const verdict = wind ? windVerdict(limitsNow(), wind.speed) : 'ok';
  return (
    <>
      <b>{heightText(z, spot)}</b>
      <span data-over={verdict === 'ok' ? undefined : verdict}>
        {wind && (
          <Svg
            of={`<svg width="20" height="20" viewBox="-10 -10 20 20">${shapes.arrow(0, 0, wind, 'currentColor', 0.8)}</svg>`}
          />
        )}
        {wind ? format.wind(wind.speed) : '?'}
      </span>
      {temp !== null && <span>{format.degrees(temp)}</span>}
      {rh !== null && (
        <span>
          <Icon id="rain" size={15} weight={2.4} />
          {Math.round(rh * 20) * 5}
        </span>
      )}
      {thing && (
        <em>
          {WORDS[thing.topic].name} {thing.much}
        </em>
      )}
    </>
  );
}

/** A finger on the day by height: the hour and the height under it, and where the numbers and the ring stand on the screen. */
interface Pointed {
  readonly spot: Spot;
  readonly t: number;
  readonly z: number;
  readonly finger: readonly [x: number, y: number];
  readonly ring: readonly [x: number, y: number];
}
let pointed: Pointed | null = null;
export function pointAt(now: Pointed | null): void {
  pointed = now;
}
/** Half the width of the numbers, their distance from the finger, and the least from the top of the screen, px. */
const HALF = 90;
const OVER_FINGER = 46;
const TOP = 48;
export function Reading() {
  useBeat();
  if (!pointed) return null;
  const { spot, t, z, finger, ring } = pointed;
  const [x, y] = finger;
  const [ringX, ringY] = ring;
  const left = clamp(x, HALF, innerWidth - HALF);
  const top = Math.max(TOP, y - OVER_FINGER);
  return (
    <>
      <div class="reading" style={{ '--x': `${f(left)}px`, '--y': `${f(top)}px` }}>
        <AirWords air={airOf(spot, t)} z={z} spot={spot} />
      </div>
      <i class="reading-ring" style={{ '--x': `${f(ringX)}px`, '--y': `${f(ringY)}px` }} />
    </>
  );
}

/** Height for a place on the picture of the hour, which keeps its own scale. */
function heightInPicture(spot: Spot, air: Air, y: number, h: number): number {
  const geo = nowGeo(placeOf(spot), air, paneWidth(), h);
  const floor = geo.y(geo.lo);
  const perMetre = (floor - geo.y(geo.lo + 100)) / 100;
  return geo.lo + (floor - y) / perMetre;
}
/** A finger that waits asks: what is this? */
explain('sky', (_x, clientY, el) => {
  const spot = S.site;
  if (!spot || S.week || (spot.flat && !S.page)) return '';
  const box = el.getBoundingClientRect();
  const scale = box.width / (Number(el.dataset['w']) || paneWidth());
  const h = box.height / scale;
  const y = (clientY - box.top) / scale;
  const air = airOf(spot, wholeHour(S.t));
  const thing = thingAt(air, S.page ? heightAt(spot, y, h) : heightInPicture(spot, air, y, h));
  if (!thing) return '';
  const { name, means } = WORDS[thing.topic];
  return `${name}${thing.much ? ` ${thing.much}` : ''}. ${means}`;
});
