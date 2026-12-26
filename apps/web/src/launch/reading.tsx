/** The values at a position of the sky: height, wind, temperature, dew point, and what is there. */
import type { ComponentChildren } from 'preact';
import { windVerdict, type Facts, type Spot } from '@av/pilot';
import { NO_DATA, nowGeo, probe, verdictOf, WORDS, type Air, type Day, type Topic } from '@av/sky';
import { minBy } from '@av/sky/math';
import { Icon } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { cursorOver } from '../core/cursor.ts';
import { format, heightText } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';
import { paneWidth } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, wholeHour } from '../core/time.ts';
import { explain } from '../core/touch.ts';
import { airOf, airOfDay, placeOf, strainAt } from '../paint/place.ts';
import { heightAt } from '../paint/sky/index.ts';
import { useBeat } from '../parts/hooks.ts';
import { WindValue } from '../parts/Values.tsx';
import { findingAt, type Finding } from './finding.ts';
import { partAt, partText } from './parts.ts';

interface AirProps {
  readonly day: Day;
  readonly hour: number;
  readonly z: number;
  /** Null for the examples of the guide. */
  readonly spot: Spot | null;
  /** The wind on launch, which is not that of the free air at this height. */
  readonly ground?: Pick<Facts, 'wind' | 'gust'> | undefined;
  /** Named rather than another feature at the same position. */
  readonly topic?: Topic | undefined;
}
/** The air at an hour and a height, as a line above its picture. What has no room is left out from the end. */
export function AirValues({ day, hour, z, spot, ground, topic }: AirProps) {
  const air = minBy(day.airs, one => Math.abs(one.hour.hour - hour))!;
  const { temp, dew, wind: aloft } = probe(air, z);
  const { wind, gust = null } = ground ?? { wind: aloft };
  const finding = findingAt(day, hour, z, topic);
  const verdictFor = (speed: number) => (spot ? verdictOf(strainAt(spot)(z, speed)) : windVerdict(limitsNow(), speed));
  const verdict = wind ? verdictFor(wind.speed) : 'ok';
  const { units, degrees } = format();
  return (
    <>
      <b>
        {heightText(z, spot)} <small>{units.height}</small>
      </b>
      <WindValue wind={wind} gust={gust} verdict={verdict === 'ok' ? undefined : verdict} />
      {temp !== null && (
        <span>
          <span class="sr-only">Temperature and dew point </span>
          {degrees(temp)}
          {dew !== null && <i>{degrees(dew)}</i>}
        </span>
      )}
      {finding && <Found {...finding} />}
    </>
  );
}
/** Lift has its sign in place of a name. */
function Found({ topic, amount }: Finding) {
  if (topic !== 'lift' && topic !== 'shear')
    return (
      <em>
        {WORDS[topic].name} {amount}
      </em>
    );
  return (
    <span>
      <span class="sr-only">{WORDS[topic].name} </span>
      <Icon id={topic} size="sm" />
      {amount}
    </span>
  );
}
interface ValuesProps {
  readonly spot: Spot;
  /** Buttons at the end of the line. */
  readonly children?: ComponentChildren;
}
/** The values at the cursor: at the current time, and at the height of the last touch or of the launch. */
export function ValuesAt({ spot, children }: ValuesProps) {
  useBeat();
  const t = wholeHour(S.t);
  const z = cursorOver(spot);
  const { facts } = assess(spot, t);
  return (
    <div class="values" role="group" aria-label={`Values at ${format().clock(hourOf(t))}`}>
      <div>
        <AirValues
          day={airOfDay(spot, dayOf(t))}
          hour={hourOf(t)}
          z={z ?? spot.alt}
          spot={spot}
          ground={(z === null && facts) || undefined}
        />
      </div>
      {children}
    </div>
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
  if (!spot || S.span > 1) return '';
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
