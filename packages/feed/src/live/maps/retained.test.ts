import { expect, it } from 'vitest';
import { blank } from '../../reading.ts';
import { loadRetained, type Retained } from './retained.ts';

it('gives everything back once, when the answer is let go of', async () => {
  const back: string[] = [];
  const held = (await loadRetained(async hold => {
    hold(() => back.push('winds'));
    hold(() => back.push('gusts'));
    return 7;
  })) as Retained<number>;
  expect([held.value, back]).toEqual([7, []]);
  held.free();
  held.free();
  expect(back).toEqual(['winds', 'gusts']);
});
it('keeps nothing of a load that finds nothing or breaks off, not even what comes later', async () => {
  const back: string[] = [];
  expect(
    await loadRetained(async hold => {
      hold(() => back.push('winds'));
      return blank('failed');
    })
  ).toEqual(blank('failed'));
  let later = (): void => {};
  await expect(
    loadRetained(async hold => {
      later = () => hold(() => back.push('late'));
      hold(() => back.push('gusts'));
      throw new Error('503');
    })
  ).rejects.toThrow('503');
  expect(back).toEqual(['winds', 'gusts']);
  later();
  expect(back).toEqual(['winds', 'gusts', 'late']);
});
