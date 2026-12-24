/** The reading under a finger: how high it is, what the wind, the air and the lift do there, and what the thing under it is called. */
import { nowGeo, probe, RULES, shapes, topicOf, WORDS, type Air, type Topic } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import type { Spot } from '@av/pilot';
import { Icon, Svg } from '@av/ui';
import { heightText, U } from '../core/world.ts';
import { S } from '../core/state.ts';
import { dayOf, heldToDay, hourOf } from '../core/time.ts';
import { airOf, placeOf } from '../paint/place.ts';
import { scaleOf, zOf } from '../paint/sky.ts';
import { explain } from '../shell/hands.ts';
import { paneWidth } from '../shell/size.ts';
import { useBeat } from '../shell/hooks.ts';

const NEAR = 60;
/** The thing you point at, and the one number that says how much of it there is. */
function thingAt(air: Air, z: number): { readonly topic: Topic; readonly much: string } | null {
  const [kind] = probe(air, z).inside;
  const format = U();
  if (!kind) return null;
  const lid = kind === 'lid' ? air.lids.find(one => z >= one.lo - NEAR && z <= one.hi + NEAR) : undefined;
  const deck = kind === 'deck' ? air.decks.find(one => z >= one.lo && z <= one.hi) : undefined;
  const topic: Topic = lid?.onGround
    ? 'cold'
    : kind === 'lift' && air.lift?.torn
      ? 'shear'
      : topicOf(kind, kind === 'heap' ? { kind: air.heap?.kind } : {});
  const much = lid
    ? `+${lid.gain.toFixed(lid.gain < 3 ? 1 : 0)}°`
    : deck
      ? `${Math.round(deck.cover * 10) * 10}%`
      : kind === 'lift' && air.lift
        ? format.climbRate(air.lift.climb)
        : kind === 'wave'
          ? format.climbRate(Math.max(...air.wave.map(one => one.k)))
          : '';
  return { topic, much };
}

interface Pointed {
  readonly spot: Spot;
  readonly t: number;
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly ringX: number;
  readonly ringY: number;
}
let pointed: Pointed | null = null;
/** Height for a place on the paper of the day by height, `h` pixels tall. */
export const heightAt = (spot: Spot, y: number, h: number): number => zOf(scaleOf(spot), h)(clamp(y, 2, h - 9));
export function pointAt(now: Pointed | null): void {
  pointed = now;
}

/** What the air does at one height: the numbers a finger on the sky, or on a picture of the guide, reads out. */
export function AirWords({ air, z, spot }: { readonly air: Air; readonly z: number; readonly spot: Spot | null }) {
  const format = U();
  const at = probe(air, z);
  const thing = thingAt(air, z);
  const { wind } = at;
  const limit = S.limits.wind;
  const over = !wind
    ? undefined
    : wind.speed > limit * RULES.farOver
      ? 'no'
      : wind.speed > limit * RULES.over
        ? 'care'
        : undefined;
  return (
    <>
      <b>{heightText(z, spot)}</b>
      <span data-over={over}>
        {wind ? (
          <>
            <Svg
              of={`<svg width="20" height="20" viewBox="-10 -10 20 20">${shapes.arrow(0, 0, wind, 'currentColor', 0.8)}</svg>`}
            />
            {format.wind(wind.speed)}
          </>
        ) : (
          '?'
        )}
      </span>
      {at.temp !== null && <span>{format.temp(at.temp).replace(/[CF]$/, '')}</span>}
      {at.rh !== null && (
        <span>
          <Icon id="rain" size={15} weight={2.4} />
          {Math.round(at.rh * 20) * 5}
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
export function Reading() {
  useBeat();
  if (!pointed) return null;
  const { spot, t, z, x, y, ringX, ringY } = pointed;
  return (
    <>
      <div
        class="reading"
        style={{ '--x': `${f(clamp(x, 90, innerWidth - 90))}px`, '--y': `${f(Math.max(48, y - 46))}px` }}
      >
        <AirWords air={airOf(spot, t)} z={z} spot={spot} />
      </div>
      <i class="reading-ring" style={{ '--x': `${f(ringX)}px`, '--y': `${f(ringY)}px` }} />
    </>
  );
}

/** A finger that waits asks: what is this? */
explain('sky', (_x, clientY, el) => {
  const spot = S.site;
  if (!spot || S.week) return '';
  const box = el.getBoundingClientRect();
  const scale = box.width / (Number(el.dataset['w']) || paneWidth());
  const h = box.height / scale;
  const y = (clientY - box.top) / scale;
  const whole = dayOf(S.t) * 24 + heldToDay(Math.round(hourOf(S.t)));
  const air = airOf(spot, whole);
  let z: number;
  if (S.page) z = heightAt(spot, y, h);
  else {
    if (spot.flat) return '';
    const geo = nowGeo(placeOf(spot), air, paneWidth(), h);
    z = geo.lo + ((geo.y(geo.lo) - y) / (geo.y(geo.lo) - geo.y(geo.lo + 100))) * 100;
  }
  const thing = thingAt(air, z);

  return thing ? `${WORDS[thing.topic].name}${thing.much ? ` ${thing.much}` : ''}. ${WORDS[thing.topic].means}` : '';
});
