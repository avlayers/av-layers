// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { IMPERIAL, METRIC, type Units } from '@av/pilot';
import { WORDS, type Topic } from '@av/sky';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { written } from '../src/guide/parts.tsx';
import { SKY_TOPICS } from '../src/guide/words.ts';
import { openPhone, quietly } from './phone.ts';

quietly();
it('requests the example skies once, reports a failure, and tries again on a tap', async () => {
  let asked = 0;
  const phone = await openPhone();
  const { fetch: works } = globalThis;
  globalThis.fetch = async () => {
    asked++;
    return new Response('<html>', { status: 200 });
  };
  await phone.walk(['show:guide']);
  await phone.settle();
  expect(asked).toBe(1);
  const again = phone.root.querySelector<HTMLElement>('.guide [data-act=retry]')!;
  globalThis.fetch = works;
  again.click();
  await phone.settle();
  await phone.settle();
  expect(phone.root.querySelectorAll('.guide-card').length).toBeGreaterThan(5);
});
it('has weather in its example days, and no forecasts with gaps', async () => {
  const phone = await openPhone();
  await phone.walk(['guide:examples']);
  await phone.settle();
  const names = [...phone.root.querySelectorAll('.guide-card b')].map(({ textContent }) => textContent);
  expect(names.length).toBeGreaterThan(30);
  expect(names).toEqual(expect.arrayContaining(['Annecy, France', 'Cold front', 'Freezing rain']));
  expect(names.filter(name => /data|Outlook/.test(name))).toEqual([]);
});
it('opens every example of the sky at its topic', async () => {
  const phone = await openPhone();
  await phone.walk(['show:guide']);
  await phone.settle();
  /* these are not layers of the air, and high cloud is above the heights of the picture */
  const ELSEWHERE: ReadonlySet<Topic> = new Set(['high-cloud', 'freeze', 'limit', 'valley', 'missing', 'outlook']);
  const topics = SKY_TOPICS.flatMap(([, own]) => own.map(([topic]) => topic)).filter(topic => !ELSEWHERE.has(topic));
  for (const topic of topics) {
    await phone.go(`guide-topic:${topic}`);
    const readout = phone.root.querySelector('.guide-card[data-open] .guide-read em')?.textContent;
    expect(readout, topic).toContain(WORDS[topic].name);
  }
  expect(topics.length).toBeGreaterThan(20);
});
it('has all quantities in the units of the pilot', async () => {
  const phone = await openPhone();
  const read = async (units: Units): Promise<string> => {
    let all = '';
    for (const page of ['symbols', 'map', 'accuracy', 'controls']) {
      await phone.walk([`guide:${page}`]);
      S.units = units;
      await phone.settle();
      all += phone.root.querySelector('.guide')!.textContent;
    }
    const skies = Object.values(WORDS).map(({ how }) => written(how));
    return (all + skies.join(' ')).replaceAll('\u00a0', ' ');
  };
  const [metric, imperial] = [await read(METRIC), await read(IMPERIAL)];
  expect(metric + imperial).not.toMatch(/[{}]|undefined|NaN/);
  expect(metric).toContain('Between 50 m and 300 m');
  expect(imperial).toContain('Between 160 ft and 980 ft');
  expect([metric, imperial].map(text => text.match(/.{12}\d (?:km\/h|m\/s|m|°C)\b/g))).toEqual([
    expect.any(Array),
    null
  ]);
});
it('lists the gestures of a mouse in the wide layout', async () => {
  const phone = await openPhone();
  Object.assign(frame, { w: 1280, h: 800 });
  await phone.walk(['guide:controls']);
  const text = phone.root.querySelector('.guide')!.textContent!;
  Object.assign(frame, { w: 390, h: 844 });
  expect(text).toContain('Click the map');
  expect(text).not.toMatch(/Tap|Swipe|Pull|Touch|finger/);
});
