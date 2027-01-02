/** Glide for screen readers: the buttons of a dial beside its slider, and what the pane says after a change. */
import { describe, expect, it } from 'vitest';
import { LOADING } from '@av/feed';
import { S } from '@av/state/testing';
import { changed, feed, find, go, headText, open, pass, press, settle, textOf, use } from './app.ts';
import { finger } from './hand.ts';
import { SCREENS } from './screens.ts';

describe('for screen readers', () => {
  /** A dial as its slider says it. */
  const spoken = (id: string): string => {
    const slider = find(`[data-slide="dial:${id}"] > [role=slider]`);
    return `${slider.getAttribute('aria-label')} ${slider.getAttribute('aria-valuetext')}`.trim();
  };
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
    expect([heard, words, status()]).toEqual([['', '', '', ''], `${spoken('ratio')}, ${verdict}`, '']);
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
  it('says a drag once when it ends, also with pauses shorter than the wait', async () => {
    await open(...SCREENS['glide tuned']!);
    const hand = finger(find('[data-slide="dial:sink"]')).down(100, 700);
    const heard: string[] = [];
    for (let x = 120; x <= 200; x += 20) {
      hand.to(x, 700);
      await pass(500);
      heard.push(status());
    }
    hand.up();
    await pass(700);
    expect([heard.every(words => words === ''), status()]).toEqual([true, `${spoken('sink')}, ${headText()}`]);
  });
  it('says the new verdict when the dial changes it', async () => {
    await open(...SCREENS['glide tuned']!);
    const before = headText();
    for (let n = 0; n < 10; n++) await go('dial:sink,1');
    await pass(700);
    expect([headText() !== before, status().endsWith(`, ${headText()}`)]).toEqual([true, true]);
  });
  it('forgets a change when the pane closes, or when the system cancels the drag', async () => {
    await open(...SCREENS['glide tuned']!);
    await go('dial:sink,1', 'close');
    await pass(800);
    await go('glide');
    const reopened = status();
    const el = find('[data-slide="dial:sink"]');
    finger(el).down(100, 700).to(160, 700);
    await pass(100);
    el.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }));
    await pass(1000);
    expect([reopened, status()]).toEqual(['', '']);
  });
  it('keeps the focus on a dial when the ground arrives and the pane is drawn again', async () => {
    use(changed({ relief: () => LOADING }));
    await open(...SCREENS['glide']!);
    find('[data-slide="dial:ratio"] [role=slider]').focus();
    use(feed);
    await settle();
    expect([find('.glide-hint').textContent !== '', document.activeElement]).toEqual([
      true,
      find('[data-slide="dial:ratio"] > [role=slider]')
    ]);
  });
});
