/** The values at a position of the sky: height, wind, temperature, humidity, and what is there. */
import { windVerdict, type Spot } from '@av/pilot';
import { NO_DATA, nowGeo, probe, shapes, UNKNOWN, verdictOf, WORDS, type Air, type Day, type Topic } from '@av/sky';
import { minBy } from '@av/sky/math';
import { drawing } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { format, heightText } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';
import { paneWidth } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, wholeHour } from '../core/time.ts';
import { explain } from '../core/touch.ts';
import { airOf, airOfDay, placeOf, strainAt } from '../paint/place.ts';
import { heightAt } from '../paint/sky/index.ts';
import { findingAt } from './finding.ts';
import { partAt, partText } from './parts.ts';

const ARROW = { width: 20, height: 20, view: [-10, -10, 20, 20] } as const;
interface AirProps {
  readonly day: Day;
  readonly hour: number;
  readonly z: number;
  /** Null for the examples of the guide. */
  readonly spot: Spot | null;
  /** Named rather than another feature at the same position. */
  readonly topic?: Topic | undefined;
}
/** The air at an hour and a height. */
export function AirValues({ day, hour, z, spot, topic }: AirProps) {
  const air = minBy(day.airs, one => Math.abs(one.hour.hour - hour))!;
  const { wind, temp, rh } = probe(air, z);
  const finding = findingAt(day, hour, z, topic);
  const verdictFor = (speed: number) => (spot ? verdictOf(strainAt(spot)(z, speed)) : windVerdict(limitsNow(), speed));
  const verdict = wind ? verdictFor(wind.speed) : 'ok';
  return (
    <>
      <b>{heightText(z, spot)}</b>
      <span data-verdict={verdict === 'ok' ? undefined : verdict}>
        {wind && <Svg of={drawing('wind-sign', ARROW, shapes.arrow(0, 0, wind, 0.8))} />}
        {wind ? format().wind(wind.speed) : UNKNOWN}
      </span>
      {temp !== null && <span>{format().degrees(temp)}</span>}
      {rh !== null && (
        <span>
          <span class="sr-only">Humidity </span>
          {Math.round(rh * 20) * 5}%
        </span>
      )}
      {finding && (
        <em>
          {WORDS[finding.topic].name} {finding.amount}
        </em>
      )}
    </>
  );
}

/** The height at a position of the picture of the hour, which has its own scale. */
function heightInPicture(spot: Spot, air: Air, y: number, h: number): number {
  const geo = nowGeo(placeOf(spot), air, paneWidth(), h);
  const floor = geo.y(geo.lo);
  const perMetre = (floor - geo.y(geo.lo + 100)) / 100;
  return geo.lo + (floor - y) / perMetre;
}
explain('sky', (clientX, clientY, el) => {
  const spot = S.site;
  if (!spot || S.week) return '';
  const part = partAt(el, clientX, clientY);
  if (part) return partText(part, spot, wholeHour(S.t)) ?? NO_DATA;
  if (spot.flat && !S.page) return '';
  const box = el.getBoundingClientRect();
  const scale = box.width / (Number(el.dataset['w']) || paneWidth());
  const h = box.height / scale;
  const y = (clientY - box.top) / scale;
  const t = wholeHour(S.t);
  const z = S.page ? heightAt(spot, y, h) : heightInPicture(spot, airOf(spot, t), y, h);
  const finding = findingAt(airOfDay(spot, dayOf(t)), hourOf(t), z);
  if (!finding) return '';
  const { name, means } = WORDS[finding.topic];
  return `${name}${finding.amount ? ` ${finding.amount}` : ''}. ${means}`;
});
