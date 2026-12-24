/**
 * The measured page of a launch: now, the day so far against the forecast, and who else is measuring. On a day gone by it is the debrief:
 * what was measured at the hour you look at, and how the whole day ran.
 */
import { valueOf } from '@av/feed';
import { clamp, f } from '@av/sky/math';
import { shapes, streamer } from '@av/sky';
import { blankAt, Blank, Icon, Svg } from '@av/ui';
import type { Observation, Spot } from '@av/pilot';
import { clockNow, dayLooks, feed, nowT, U } from '../core/world.ts';
import { S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, hourOf, HOURS, LAST_HOUR } from '../core/time.ts';
import { BAR, chart, EDGE, GUTTER, limitLine, rule, sign } from '../launch/chart.ts';
import { INK, SOFT } from '../paint/text.ts';
import { ageText, freshOf, isOver, minutesOld, nearest, ranAt, sideways } from './live.ts';

const HIGH = 150;
const mark = (seen: Observation, fresh: ReturnType<typeof freshOf>, w: number, h: number, size: number): string =>
  `<svg viewBox="${-w / 2} ${-h / 2} ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">${streamer(0, 0, seen, fresh, { over: isOver(seen), size })}</svg>`;

export function LivePage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const reading = nearest(spot);
  const day = dayOf(S.t);
  const now = nowT();
  const today = dayOf(now);
  const gone = day < today;
  const format = U();
  const { limits } = S;
  if (reading.state !== 'ready')
    return (
      <Blank
        icon="live"
        label="Measured wind"
        size="tile"
        act={reading.state === 'blank' && reading.why !== 'unserved' ? 'retry' : undefined}
      />
    );
  const [first, ...others] = reading.value;
  if (!first)
    return (
      <div class="nobody" role="img" aria-label="No station measures wind within 15 km">
        <Icon id="live" size={30} />
        <Icon id="close" size={20} weight={2.6} />
      </div>
    );

  const clock = clockNow();
  const seen = (valueOf(feed().observed(first.station)) ?? [])
    .flatMap(one => (one.at === null ? [] : [{ ...one, t: clock.t(one.at) }]))
    .filter(one => dayOf(one.t) === day);
  const looks = dayLooks(spot, day);
  const winds = looks.map(({ facts }) => facts?.wind ?? null);
  const gusts = looks.map(({ facts }) => facts?.gust ?? facts?.wind?.speed ?? 0);
  const top = Math.max(limits.gust * 1.35, ...gusts, ...seen.map(one => one.gust ?? one.speed ?? 0)) * 1.06;
  const y = (v: number) => HIGH - 30 - clamp(v / top) * (HIGH - 42);
  const art = chart(w, HIGH, 'Measured wind against the forecast', (_, at) => {
    const known = HOURS.flatMap((hour, i) => (winds[i] ? [{ hour, wind: winds[i], gust: gusts[i]! }] : []));
    const measured = seen
      .filter(one => one.speed !== null && hourOf(one.t) >= FIRST_HOUR && hourOf(one.t) <= LAST_HOUR)
      .filter((_one, i) => i % 2 === 0);
    const band = known.length
      ? `<path d="${known.map(({ hour, gust }, i) => `${i ? 'L' : 'M'}${f(at(hour))} ${f(y(gust))}`).join('')}${[
          ...known
        ]
          .reverse()
          .map(({ hour, wind }) => `L${f(at(hour))} ${f(y(wind.speed))}`)
          .join('')}Z" fill="${BAR}" fill-opacity=".5"/>`
      : blankAt('live-said', GUTTER, 4, w - GUTTER - EDGE, HIGH - 34);
    const arrows = HOURS.map((hour, i) => {
      const mine = seen.find(one => Math.abs(hourOf(one.t) - hour) < 0.2 && one.from !== null && one.speed !== null);
      const said = winds[i];
      return (
        (said ? `<g opacity=".45">${shapes.arrow(at(hour), HIGH - 13, said, SOFT, 0.74)}</g>` : '') +
        (mine ? shapes.arrow(at(hour), HIGH - 13, { speed: mine.speed!, from: mine.from! }, INK, 0.74) : '')
      );
    }).join('');
    return (
      sign(
        'sock',
        0,
        HIGH - 26,
        'Band: forecast wind up to gusts. Dots: measured, with a line up to the gust. Dotted: your limit'
      ) +
      band +
      limitLine(y(limits.gust), w) +
      `<path d="${measured.map(one => `M${f(at(hourOf(one.t)))} ${f(y(one.speed!))}V${f(y(one.gust ?? one.speed!))}`).join('')}" stroke="${INK}" stroke-width="1.700" stroke-linecap="round" stroke-opacity=".7"/><g fill="${INK}">${measured.map(one => `<circle cx="${f(at(hourOf(one.t)))}" cy="${f(y(one.speed!))}" r="2.700"/>`).join('')}</g>${rule(HIGH - 26, w)}${arrows}`
    );
  });

  /* on a day gone by: what stood there at the hour on the screen */
  const then = gone
    ? seen.reduce<Observation | null>(
        (best, one) => (!best || Math.abs(one.t - S.t) < Math.abs(clock.t(best.at!) - S.t) ? one : best),
        null
      )
    : null;
  const shown = gone ? then : first.now;
  const fresh = gone ? 'live' : freshOf(first);
  const stale = fresh === 'stale' || !shown || shown.speed === null;
  const ran = day <= today ? ranAt(first.station, day, seen) : null;
  const much = ran === null ? 0 : Math.round(Number(format.wind(Math.abs(ran))));
  const far = `${format.distance(first.metres)}${first.up !== null && Math.abs(first.up) > 40 ? `  ${first.up > 0 ? '+' : '−'}${format.rise(Math.abs(first.up))}` : ''}`;
  return (
    <>
      {day <= today && (
        <div class="live-now">
          <Svg
            of={mark(
              shown
                ? {
                    ...shown,
                    speed: shown.speed === null ? null : Math.min(shown.speed, 11),
                    gust: shown.gust === null ? null : Math.min(shown.gust, 15)
                  }
                : first.now,
              fresh,
              74,
              52,
              1.25
            )}
          />
          <output data-over={!stale && isOver(shown!) ? '' : undefined}>
            {stale ? '–' : format.wind(shown!.speed!)}
            <small>{stale || shown!.gust === null ? '' : format.wind(shown!.gust)}</small>
          </output>
          <div>
            <b>{first.station.name}</b>
            <span>{`${gone ? format.clock(hourOf(S.t)) : ageText(minutesOld(first.now))}  ${far}`}</span>
          </div>
          {ran !== null &&
            (much >= 2 ? (
              <span
                class="ran"
                role="img"
                aria-label={`${much} ${format.units.wind} ${ran > 0 ? 'stronger' : 'weaker'} than forecast`}
                data-ran={ran > 0 ? 'more' : 'less'}
              >
                <Icon id={ran > 0 ? 'up' : 'down'} size={18} weight={3} />
                <b>{much}</b>
              </span>
            ) : (
              <span class="ran" role="img" aria-label="Running as forecast">
                <Icon id="check" size={20} weight={3} />
              </span>
            ))}
        </div>
      )}
      <Svg of={art} />
      {day === today && others.length > 0 && (
        <div class="live-rest">
          {others.map(near => {
            const age = freshOf(near);
            const old = age === 'stale' || near.now.speed === null;
            return (
              <button key={near.station.id} data-act={`station:${near.station.id}`} aria-label={near.station.name}>
                <Svg
                  of={mark(
                    near.now.speed === null
                      ? near.now
                      : { ...near.now, speed: Math.min(near.now.speed, 7), gust: null },
                    age,
                    46,
                    34,
                    1
                  )}
                />
                <b>
                  {old ? '–' : format.wind(near.now.speed!)}
                  <small>{old || near.now.gust === null ? '' : format.wind(near.now.gust)}</small>
                </b>
                <span>{near.station.name}</span>
                <i>{near.up === null ? '' : `${near.up > 0 ? '+' : '−'}${format.rise(Math.abs(near.up))}`}</i>
                <i>{ageText(minutesOld(near.now))}</i>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

/** In a list: the same mark, small, with its speed. */
export function LiveChip({ spot }: { readonly spot: Spot }) {
  const near = valueOf(nearest(spot, 1))?.[0];
  if (!near || near.as !== 'here' || near.now.speed === null || freshOf(near) === 'stale') return null;
  const over = isOver(near.now);
  return (
    <span class="live-chip" data-over={over ? '' : undefined}>
      <Svg
        of={`<svg viewBox="-13 -9 34 18" width="34" height="18" aria-hidden="true">${streamer(-6, 0, sideways(near.now, 1.7), freshOf(near), { over, size: 0.8 })}</svg>`}
      />
      {U().wind(near.now.speed)}
    </span>
  );
}
