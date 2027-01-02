/** Glide for screen readers: the buttons of a dial beside its slider, and the verdict said when it changes. */
import { describe, expect, it } from 'vitest';
import { blank, LOADING } from '@av/feed';
import { VERDICTS, type Verdict } from '@av/pilot';
import { S } from '@av/state/testing';
import { changed, feed, find, go, has, headMark, open, press, settle, textOf, use } from './app.ts';
import { finger } from './hand.ts';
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
  it('says the verdict only when it changes, and nothing during a drag that keeps it', async () => {
    await open(...SCREENS['glide tuned']!);
    const first = status();
    const hand = finger(find('[data-slide="dial:ratio"]')).down(100, 700);
    const heard = new Set<string>();
    for (let x = 110; x <= 150; x += 10) {
      hand.to(x, 700);
      await settle();
      heard.add(status());
    }
    hand.up();
    await go('dial:sink,20');
    const mark = headMark() as Verdict;
    expect([first, [...heard], mark !== 'ok', status()]).toEqual(['In limits', ['In limits'], true, VERDICTS[mark]]);
  });
  it('says nothing while the verdict loads or has no data', async () => {
    const quiet: string[] = [];
    for (const along of [LOADING, blank('offline')]) {
      use(changed({ along: () => along }));
      await open(...SCREENS['glide tuned']!);
      quiet.push(status());
    }
    use(feed);
    await settle();
    expect([quiet, status()]).toEqual([['', ''], 'In limits']);
  });
  it('keeps its place when the glide replaces the wait for the ground', async () => {
    use(changed({ relief: () => LOADING }));
    await open(...SCREENS['glide']!);
    const region = find('.sr-only[role=status]');
    const waiting = [has('.glide-hint .loading'), status()];
    use(feed);
    await settle();
    expect([waiting, region.isConnected, status()]).toEqual([[true, ''], true, 'In limits']);
  });
  it('keeps the focus on a dial when the ground arrives and the pane is drawn again', async () => {
    use(changed({ relief: () => LOADING }));
    await open(...SCREENS['glide']!);
    find('[data-slide="dial:ratio"] [role=slider]').focus();
    use(feed);
    await settle();
    expect(document.activeElement).toBe(find('[data-slide="dial:ratio"] > [role=slider]'));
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
