/** Naming a saved place: the new name is a draft until it is done. */
import { describe, expect, it } from 'vitest';
import { S, UNNAMED } from '@av/state/testing';
import { find, go, open, press, settle, tap } from './app.ts';

describe('renaming a saved place', () => {
  const type = async (text: string): Promise<void> => {
    const field = find<HTMLInputElement>('[data-type=name]');
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  let pin = '';
  const saved = (): string | undefined => S.saved.find(({ id }) => id === pin)?.name;
  /** A saved pin is being named, and a new name is typed. */
  const typed = async (text: string): Promise<string> => {
    await open('here:195999,129510', 'save');
    pin = S.site!.id;
    const before = S.site!.name;
    await type(text);
    expect([S.nameDraft, saved(), find<HTMLInputElement>('[data-type=name]').value]).toEqual([
      { name: text },
      before,
      text
    ]);
    return before;
  };
  it.each([
    ['Escape', () => press('Escape')],
    ['Back', () => go('back')]
  ])('keeps the old name on %s', async (_, end) => {
    const before = await typed('Hang');
    await end();
    expect([S.nameDraft, saved(), S.site?.name]).toEqual([null, before, before]);
  });
  it.each([
    ['Done', () => tap('[data-act=named]')],
    ['Enter', () => press('Enter')],
    ['a tap on the map', () => go(`tap:${S.map.x + 60},${S.map.y + 60}`)],
    ['closing', () => go('close')],
    ['a step back from the pane', () => go('leave')],
    ['opening another place', () => go('open:elfer')]
  ])('saves the new name on %s', async (_, end) => {
    await typed('Hang');
    await end();
    expect([S.nameDraft, saved()]).toEqual([null, 'Hang']);
  });
  it('leaves a name from another window as it is when nothing was typed', async () => {
    const before = await typed('Hang');
    await type(before);
    S.saved = S.saved.map(one => (one.id === pin ? { ...one, name: 'Elsewhere' } : one));
    await press('Enter');
    expect(saved()).toBe('Elsewhere');
    await go('rename');
    await type('Hang');
    S.saved = S.saved.map(one => (one.id === pin ? { ...one, name: 'Elsewhere 2' } : one));
    await press('Escape');
    expect(saved()).toBe('Elsewhere 2');
  });
  it('saves an empty name as unnamed', async () => {
    await typed(' ');
    await press('Enter');
    expect([S.nameDraft, saved()]).toEqual([null, UNNAMED]);
  });
});
