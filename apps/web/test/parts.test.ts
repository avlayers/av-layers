// @vitest-environment happy-dom
/** A long press on a number of the picture of an hour explains that number. */
import { expect, it, vi } from 'vitest';
import type { PartName } from '@av/sky';
import { S } from '../src/core/state.ts';
import { partAt, partText } from '../src/launch/parts.ts';
import { NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { root } = phone;
const partsOf = (): readonly SVGElement[] => [...root.querySelectorAll<SVGElement>('.sky [data-part]')];

it('names every number that the picture shows', async () => {
  await phone.walk(['open:elfer']);
  const said = partsOf().map(el => {
    const text = partText(el.dataset['part'] as PartName, S.site!, NOON)!;
    const numbers = [...el.innerHTML.matchAll(/>([\d,.]+)</g)].map(([, number]) => number!);
    for (const number of numbers) expect(text).toContain(number);
    return text;
  });
  expect([...new Set(said)].toSorted()).toEqual([
    expect.stringMatching(/^Cloud base [\d,]+ m$/),
    expect.stringMatching(/^Thermals up to [\d,]+ m, climbs [\d.]+ m\/s$/),
    expect.stringMatching(/^Wind at launch \d+, gusts \d+ km\/h, from the front$/),
    expect.stringMatching(/^Wind at the landing NE \d+ km\/h$/),
    expect.stringMatching(/^Wind from NE\. Green: directions this launch works in$/)
  ]);
});
it('takes the part nearest to the finger', async () => {
  await phone.walk(['open:elfer']);
  const places = { wind: [100, 40], land: [30, 90] } as const;
  for (const el of partsOf()) {
    const [x, y] = places[el.dataset['part'] as 'wind'] ?? [-999, -999];
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, y, 40, 20));
  }
  const drawing = root.querySelector('.sky')!;
  expect([
    partAt(drawing, 110, 50),
    partAt(drawing, 152, 50),
    partAt(drawing, 60, 100),
    partAt(drawing, 85, 75)
  ]).toEqual(['wind', 'wind', 'land', null]);
});
