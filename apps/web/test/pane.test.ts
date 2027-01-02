/** The panes: their heights, the way back from one to another, and one that fails. */
import { describe, expect, it, vi } from 'vitest';
import { xy } from '@av/pilot';
import { act, drawNow, endScrub, inPane, onBeat, render, S, scrubTo, shownT, startScrub } from '@av/state/testing';
import { stops } from '../src/parts/pane/stops.ts';
import { changed, DESKTOP, feed, find, findAll, go, has, nameOf, open, pass, resize, settle, tap, use } from './app.ts';

describe('a pane', () => {
  it('rests higher at each stop, also on half a screen', async () => {
    for (const h of [330, 400, 700, 844]) {
      resize({ w: 412, h });
      await open('open:elfer', 'page:windgram');
      const heights = stops();
      expect(heights, String(h)).toEqual(heights.toSorted((a, b) => a - b));
    }
  });
  it('returns to the one it was opened from', async () => {
    /** The panes that open one after another while the current one is closed. */
    const closing = async (...acts: readonly string[]): Promise<readonly unknown[]> => {
      await open(...acts);
      const seen: unknown[] = [];
      for (; inPane(); await go('leave')) seen.push(inPane());
      return seen;
    };
    expect(await closing('open:elfer', 'glide', 'layers')).toEqual(['layers', 'glide', 'launch']);
    expect(await closing('open:elfer', 'route', 'layers', 'glide')).toEqual(['glide', 'route', 'launch']);
    await open('open:elfer', 'glide', 'layers', 'close');
    expect([inPane(), S.paneHistory]).toEqual([null, []]);
  });
  it('returns to the start of a route from a place with other daylight hours', async () => {
    await open('route', 'route-load:stubai');
    S.t = 6.25;
    await go(`here:${xy(47, -5).join()}`, 'leave');
    expect([S.pane, S.t]).toEqual(['route', 6.25]);
  });
  it('that was lowered to the picture of the hour opens again on the page it had', async () => {
    for (const lowers of ['lower', 'back', 'page:', 'rest:1']) {
      await open('open:elfer', 'page:sounding', lowers);
      expect(S.page, lowers).toBeNull();
      await go('step');
      expect(S.page, lowers).toBe('sounding');
    }
  });
  it('has all charts or none in landscape, where it cannot grow', async () => {
    const isWhole = (): boolean => findAll('[data-section]').length > 1;
    await open('open:elfer', 'page:windgram');
    expect(isWhole()).toBe(false);
    resize({ w: 844, h: 390 });
    /* also if it was at full height before the phone was turned */
    S.tall = true;
    for (const closes of ['step', 'lower', 'page:']) {
      await settle();
      expect([nameOf('[data-act=step]'), isWhole()], closes).toEqual(['Less: Collapse', true]);
      await go(closes);
      expect(S.page, closes).toBeNull();
      await go('step');
    }
  });
  it('keeps a tab tapped during expansion at its start as the rest of the charts mount', async () => {
    await open('open:elfer', 'page:windgram');
    act('step');
    await vi.waitFor(() => expect(has('[data-section=meteogram]')).toBe(true), { interval: 10 });
    const story = find('.story[data-scroll]');
    Object.defineProperties(story, {
      scrollHeight: { get: () => (has('[data-section=info]') ? 3000 : 1000) },
      clientHeight: { value: 750 }
    });
    Object.defineProperty(find('[data-section=meteogram]'), 'offsetTop', { value: 500 });
    expect(story.scrollHeight).toBe(1000);
    await go('page:meteogram');
    expect(story.scrollTop).toBe(500);
  });
  it('tracks the section being read in landscape without snapping back, and lets a tab return to its start', async () => {
    // Start on the last page so every section is mounted before assigning its measured position.
    await open('open:elfer', 'page:info');
    resize({ w: 844, h: 390 });
    await settle();
    const story = find('.story[data-scroll]');
    Object.defineProperties(story, { scrollHeight: { value: 3000 }, clientHeight: { value: 400 } });
    findAll('.story > [data-section]').forEach((part, i) =>
      Object.defineProperty(part, 'offsetTop', { value: 500 * i })
    );
    story.scrollTop = 1100;
    story.dispatchEvent(new Event('scroll'));
    await settle();
    expect(S.page).toBe('sounding');
    expect(story.scrollTop).toBe(1100);
    await tap('[data-act="page:sounding"]');
    expect(story.scrollTop).toBe(1000);
    await tap('[data-act="page:models"]');
    expect([S.page, story.scrollTop]).toEqual(['models', 1500]);
    // The next deliberate scroll counts even if it comes immediately after a tap.
    story.scrollTop = 100;
    story.dispatchEvent(new Event('scroll'));
    expect(S.page).toBe('windgram');
  });
  it('ignores a scroll from a departing panel while the next launch is open', async () => {
    await open('open:elfer', 'page:sounding', 'step');
    const story = find('.story');
    const leaving = story.cloneNode(true) as HTMLElement;
    leaving.dataset['leaving'] = '';
    story.after(leaving);
    try {
      leaving.dispatchEvent(new Event('scroll'));
      expect(S.page).toBe('sounding');
    } finally {
      leaving.remove();
    }
  });
  it('tracks the pointer and stops at the selected hour on release', async () => {
    resize(DESKTOP);
    await open('open:elfer');
    S.hasNoMotion = false;
    S.t = 11;
    startScrub();
    scrubTo(0, 15.3);
    expect([shownT(), S.t]).toEqual([15.3, 15]);
    scrubTo(0, 14.8);
    expect([shownT(), S.t]).toEqual([14.8, 15]);
    endScrub();
    expect(shownT()).toBe(15);
    S.t = 12;
    await pass(100);
    expect(shownT()).toBe(12);
  });
  it('draws nothing while a finger rests in a drag of the time', async () => {
    await open('open:elfer');
    S.hasNoMotion = false;
    startScrub();
    scrubTo(0, 14.3);
    await pass(1000);
    let beats = 0;
    const stop = onBeat(() => void beats++);
    await pass(500);
    expect([beats, shownT()]).toEqual([0, 14.3]);
    endScrub();
    await pass(1000);
    stop();
    expect(shownT()).toBe(14);
  });
  it('has a full hour, except for a route', async () => {
    const startAtHalfPast = async (...then: readonly string[]): Promise<number> => {
      await open('open:elfer', 'route', 'route-load:stubai');
      startScrub();
      scrubTo(0, 13.5);
      endScrub();
      await go(...then);
      return S.t;
    };
    expect([await startAtHalfPast(), await startAtHalfPast('layers', 'layers')]).toEqual([13.5, 13.5]);
    expect([await startAtHalfPast('open:elfer'), await startAtHalfPast('close')]).toEqual([14, 14]);
  });
  it('keeps a failed page closed to unrelated draws, allows Retry, and keeps Back available', async () => {
    const complaints = vi.mocked(console.error);
    let broken = true;
    use(
      changed({
        areas(...args) {
          if (broken) throw new Error('broken on purpose');
          return feed.areas(...args);
        }
      })
    );
    await open('show:offline');
    for (let i = 0; i < 100; i++) {
      render();
      drawNow();
    }
    await settle();
    expect(complaints).toHaveBeenCalledTimes(1);
    await tap('.page .nothing button');
    expect(complaints).toHaveBeenCalledTimes(2);
    broken = false;
    await tap('.page .nothing button');
    expect(has('.page .nothing')).toBe(false);
    broken = true;
    await settle();
    expect(has('.page .nothing')).toBe(true);
    await tap('.page-head [data-act="shut"]');
    expect(S.full).toBeNull();
    complaints.mockClear();
  });
  it('that fails leaves the rest of the app, and is tried again', async () => {
    const complaints = vi.mocked(console.error);
    use(
      changed({
        areas() {
          throw new Error('broken on purpose');
        }
      })
    );
    await open('show:offline');
    const failed = [nameOf('.page .nothing button'), has('.page-head'), complaints.mock.calls.length > 0];
    expect(failed).toEqual(['Not loaded. Retry', true, true]);
    use(feed);
    await settle();
    expect(has('.page .nothing')).toBe(false);
    complaints.mockClear();
  });
  it('avoids cloning launch pages on desktop and steady-state mobile renders, and fades on section changes', async () => {
    const clone = vi.spyOn(Node.prototype, 'cloneNode');
    resize(DESKTOP);
    await open('open:elfer', 'page:meteogram');
    S.hasNoMotion = false;
    clone.mockClear();
    render();
    drawNow();
    expect(clone).not.toHaveBeenCalled();

    resize({ w: 412, h: 844 });
    await open('open:elfer', 'page:meteogram');
    S.hasNoMotion = false;
    clone.mockClear();
    render();
    drawNow();
    expect(clone).not.toHaveBeenCalled();

    clone.mockClear();
    await go('page:sounding');
    expect(clone).toHaveBeenCalled();
    expect(find('.story > .over[data-leaving]').dataset['section']).toBe('meteogram');
  });
});
