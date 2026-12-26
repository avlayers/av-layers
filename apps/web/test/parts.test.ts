// @vitest-environment happy-dom
/** A long press on a number of the picture of an hour explains that number. */
import { expect, it, vi } from 'vitest';
import { valueOf } from '@av/feed';
import { checkOf, type Reason } from '@av/pilot';
import { assess, type Assessment } from '../src/core/assessment.ts';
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
  const hours = [0, 1, 2, 3].flatMap(day => dayHours().map(hour => day * 24 + hour));
  const all = valueOf(phone.feed.launches([190_000, 120_000, 200_000, 135_000]))!;
  /* a cloud around the launch hides its wind */
  const isInCloud = ({ call }: Assessment): boolean => checkOf(call, ['cloud'])?.verdict === 'no';
  const cases = all
    .flatMap(spot => hours.map(t => ({ spot, t, assessment: assess(spot, t) })))
    .filter(({ assessment }) => !isInCloud(assessment));
  for (const [reason, mark] of Object.entries(MARKS)) {
    const { spot, t, assessment } = cases.find(one => one.assessment.call.reason === reason)!;
    expect(pictureArt(spot, t, assessment), `${spot.name} ${t}: ${reason}`).toMatch(mark);
  }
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
