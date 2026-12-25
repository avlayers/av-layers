// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { openPhone, quietly } from './phone.ts';

quietly();
it('asks once for the example skies, says when they did not come, and asks again on a tap', async () => {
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
