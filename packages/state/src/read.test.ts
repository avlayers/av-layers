import { expect, expectTypeOf, it } from 'vitest';
import { frame, S } from './index.ts';
import * as view from './read.ts';

it('lets a view read the same state without giving it a writer', () => {
  expect(view.S).toBe(S);
  expect(view.frame).toBe(frame);
  expect(view).not.toHaveProperty('act');
  expect(view).not.toHaveProperty('assign');

  expectTypeOf(view.S).toEqualTypeOf<Readonly<typeof view.S>>();
  expectTypeOf(view.S.map).toEqualTypeOf<Readonly<typeof view.S.map>>();
  expectTypeOf(view.S.route).toEqualTypeOf<Readonly<typeof view.S.route>>();
  expectTypeOf(view.frame).toEqualTypeOf<Readonly<typeof frame>>();
});
