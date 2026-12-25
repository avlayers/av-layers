// @vitest-environment happy-dom
import { expect, it } from 'vitest';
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
  await phone.walk(['guide:days']);
  await phone.settle();
  const names = [...phone.root.querySelectorAll('.guide-card b')].map(({ textContent }) => textContent);
  expect(names.length).toBeGreaterThan(30);
  expect(names).toEqual(expect.arrayContaining(['Annecy, FR', 'Cold front', 'Freezing rain']));
  expect(names.filter(name => /data|Outlook/.test(name))).toEqual([]);
});
