// @vitest-environment happy-dom
/** A long press on a number of the picture of an hour explains that number. */
import { expect, it, vi } from 'vitest';
import { valueOf } from '@av/feed';
import { checkOf, kmh, type Reason } from '@av/pilot';
import { assess, type Assessment } from '../src/core/assessment.ts';
import { heightText } from '../src/core/format.ts';
import { S } from '../src/core/state.ts';
import { dayHours } from '../src/core/time.ts';
import { partAt, partText } from '../src/launch/parts.ts';
import { pictureArt } from '../src/paint/picture.ts';
import { NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { root } = phone;
const partsOf = (): readonly SVGElement[] => [...root.querySelectorAll<SVGElement>('.sky [data-part]')];

it('names every number that the picture shows', async () => {
  await phone.walk(['open:elfer']);
  const said = partsOf().map(el => {
    const text = partText(el, S.site!, NOON)!;
    const numbers = [...el.innerHTML.matchAll(/>([\d,.]+)</g)].map(([, number]) => number!);
    for (const number of numbers) expect(text).toContain(number);
    return text;
  });
  expect([...new Set(said)].toSorted()).toEqual([
    expect.stringMatching(/^Cloud base [\d,]+ m$/),
    expect.stringMatching(/^Thermals up to [\d,]+ m, climbs [\d.]+ m\/s$/),
    expect.stringMatching(/^Wind at launch \d+, gusts \d+ km\/h, from the front$/),
    expect.stringMatching(/^Wind at the landing NE \d+ km\/h$/),
    expect.stringMatching(/^Wind from NE\. Green: directions the launch takes$/)
  ]);
});
it('names the top of a layer below the launch', async () => {
  await phone.walk(['open:kreuzjoch']);
  S.t = 7;
  await phone.settle();
  const cloud = partsOf().find(el => el.dataset['part'] === 'cloud-top')!;
  expect(partText(cloud, S.site!, S.t)).toBe(`Cloud top ${cloud.textContent} m`);
});
/** Every launch around the Stubai valley in every hour of the first four days. */
function allCases() {
  const hours = [0, 1, 2, 3].flatMap(day => dayHours().map(hour => day * 24 + hour));
  const all = valueOf(phone.feed.launches([190_000, 120_000, 200_000, 135_000]))!;
  return all.flatMap(spot => hours.map(t => ({ spot, t, assessment: assess(spot, t) })));
}
it('has the cloud base of the check and of the lists', async () => {
  await phone.walk([]);
  let count = 0;
  for (const { spot, t, assessment } of allCases()) {
    const { air, storm } = assessment.facts ?? {};
    if (!air || spot.flat || (storm ?? 0) >= 2) continue;
    const art = pictureArt(spot, t, assessment);
    const numbers = (part: string): readonly string[] =>
      [...art.matchAll(new RegExp(`data-part="${part}">(.*?)</g>`, 'g'))].flatMap(
        ([, body]) => /[\d,]{3,}(?=<)/.exec(body!) ?? []
      );
    const check = checkOf(assessment.call, ['cloud'])!;
    const text = (height: number): string => heightText(height, spot);
    const shown = [...numbers('cloud'), ...numbers('cloud-top')];
    if (check.verdict !== 'ok' && check.value !== undefined)
      expect(shown, `${spot.name} ${t}`).toContain(text(check.value));
    else if (numbers('cloud').length) expect(shown, `${spot.name} ${t}`).toEqual([text(air.cloudBase!)]);
    count += shown.length;
  }
  expect(count).toBeGreaterThan(100);
});
it('has the wind from the side that the launch directions say', async () => {
  await phone.walk([]);
  const wind = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  wind.dataset['part'] = 'wind';
  const seen = new Set<string>();
  for (const { spot, t, assessment } of allCases()) {
    const { fit, wind: blows } = assessment.facts ?? {};
    if (spot.flat || !blows || blows.speed < 2) continue;
    const [, side] = /from (?:the )?(\w+)$/.exec(partText(wind, spot, t)!)!;
    const [, tail, tip] =
      /class="launch-wind"[^>]* d="M([\d.]+) [\d.]+H([\d.]+)M/.exec(pictureArt(spot, t, assessment)) ?? [];
    if (tail) expect(Number(tip) > Number(tail), `${spot.name} ${t}`).toBe(side === 'front');
    seen.add(`${fit} ${side}`);
  }
  expect([...seen].toSorted()).toEqual(['0 behind', '0 side', '1 front', '1 side', '2 front']);
});
it('marks the wind that decided: its number for a speed, its arrow for a direction', async () => {
  await phone.walk([]);
  const MARKS: Partial<Record<Reason, RegExp>> = {
    wind: /data-part="wind">.*class="plate"/,
    'wind-far': /data-part="wind">.*class="plate"/,
    'gust-far': /data-part="wind">.*class="plate"/,
    behind: /class="needle" data-verdict/,
    across: /class="needle" data-verdict/,
    lee: /data-part="lee"/,
    aloft: /data-part="aloft"/
  };
  /* a cloud around the launch hides its wind */
  const isInCloud = ({ call }: Assessment): boolean => checkOf(call, ['cloud'])?.verdict === 'no';
  const { limits } = S;
  /* the gusts of the sample are over the limit only for a careful pilot */
  for (const [gust, reasons] of [
    [limits.gust, Object.keys(MARKS).filter(reason => reason !== 'gust-far')],
    [kmh(12), ['gust-far']]
  ] as const) {
    S.limits = { ...limits, gust };
    const cases = allCases().filter(({ assessment }) => !isInCloud(assessment));
    for (const reason of reasons) {
      const { spot, t, assessment } = cases.find(one => one.assessment.call.reason === reason)!;
      expect(pictureArt(spot, t, assessment), `${spot.name} ${t}: ${reason}`).toMatch(MARKS[reason as Reason]!);
    }
  }
  S.limits = limits;
});
it('takes the part nearest to the finger', async () => {
  await phone.walk(['open:elfer']);
  const places = { wind: [100, 40], land: [30, 90] } as const;
  for (const el of partsOf()) {
    const [x, y] = places[el.dataset['part'] as 'wind'] ?? [-999, -999];
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, y, 40, 20));
  }
  const drawing = root.querySelector('.sky')!;
  const nameAt = (x: number, y: number) => partAt(drawing, x, y)?.dataset['part'];
  expect([nameAt(110, 50), nameAt(152, 50), nameAt(60, 100), nameAt(85, 75)]).toEqual([
    'wind',
    'wind',
    'land',
    undefined
  ]);
});
