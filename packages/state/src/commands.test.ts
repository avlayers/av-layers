import { expect, it } from 'vitest';
import { placeText, type Command, type Slide } from './commands.ts';
import { positionIn } from './run.ts';

it('has a name and an argument of its kind', () => {
  const written: readonly Command[] = [
    'glide-wind',
    'glide-at:300',
    'show:share',
    'route-pick:',
    'retry',
    'retry:Rain'
  ];
  const wrong: readonly Command[] = [
    // @ts-expect-error a name that does not exist
    'glide-wnd',
    // @ts-expect-error a page that does not exist
    'show:shares',
    // @ts-expect-error a word for a number
    'glide-at:far',
    // @ts-expect-error no argument
    'glide-at',
    // @ts-expect-error an argument too many
    'play:1'
  ];
  expect(new Set([...written, ...wrong]).size).toBe(11);
});
it('names a slider, with or without its argument', () => {
  const slides: readonly Slide[] = [
    'fade',
    'bar:main',
    'route:360',
    // @ts-expect-error a slider that does not exist
    'barr:main',
    // @ts-expect-error a command is no slider
    'glide-at:300'
  ];
  expect(slides).toHaveLength(5);
});
it('reads a position as it writes it', () => {
  expect(positionIn(placeText([196_000.5, -3e-7]))).toEqual([196_000.5, -3e-7]);
});
