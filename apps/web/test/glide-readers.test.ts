/** Glide for screen readers: the buttons of a dial beside its slider, and what the pane says after a change. */
import { describe, expect, it } from 'vitest';
import { S } from '@av/state/testing';
import { find, go, headText, open, pass, press, settle, textOf } from './app.ts';
import { SCREENS } from './screens.ts';

describe('for screen readers', () => {
  const status = (): string => textOf('.sr-only[role=status]')!;
  it('has the buttons of a dial beside its slider', async () => {
    await open(...SCREENS['glide']!);
    const dial = find('[data-slide="dial:ratio"]');
    const slider = dial.querySelector(':scope > [role=slider]');
    const buttons = [...dial.querySelectorAll(':scope > button')].map(el => el.getAttribute('aria-label'));
    expect([slider?.getAttribute('aria-label'), buttons, dial.querySelector('[role=slider] button')]).toEqual([
      'Glide ratio',
      ['Glide ratio: less', 'Glide ratio: more'],
      null
    ]);
  });
  it('says a change once when the dial stops, and then forgets it', async () => {
    await open(...SCREENS['glide tuned']!);
    const verdict = headText();
    expect(status()).toBe('');
    const heard: string[] = [];
    for (let n = 0; n < 4; n++) {
      await go('dial:ratio,1');
      heard.push(status());
    }
    await pass(700);
    const words = status();
    await pass(4000);
    expect([heard, words, status()]).toEqual([
      ['', '', '', ''],
      `Glide ratio ${textOf('[data-slide="dial:ratio"] b')}, ${verdict}`,
      ''
    ]);
  });
  it('says nothing when the goal or the time moves', async () => {
    await open(...SCREENS['glide tuned']!);
    await go('glide-tune', 'later:1', 'later:1');
    await pass(1000);
    expect(status()).toBe('');
  });
  it('says only the verdict after a key on the focused slider, whose value the reader says', async () => {
    await open(...SCREENS['glide tuned']!);
    find('[data-slide="dial:ratio"] [role=slider]').focus();
    await press('ArrowUp');
    await pass(700);
    expect(status()).toBe(headText());
  });
  it('steps the dial with keys after a tap on its button', async () => {
    await open(...SCREENS['glide']!);
    const button = find('[aria-label="Glide ratio: more"]');
    button.click();
    button.focus();
    await settle();
    const [ratio, t] = [S.wing.ratio, S.t];
    await press('ArrowRight');
    expect([S.wing.ratio, S.t]).toEqual([ratio + 0.5, t]);
  });
});
