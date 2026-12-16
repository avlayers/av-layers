import { describe, expect, it } from 'vitest';
import { homeScreenBrowser } from '../packs/ios-keep';
import { installState } from './install-offer';

describe('installState', () => {
  it('reads off, a first day with its shows, and anything else as a first visit', () => {
    expect(installState('off')).toBe('off');
    expect(installState('20431:1')).toEqual({ first: 20431, shows: 1 });
    expect(installState(null)).toBeNull();
    expect(installState('junk')).toBeNull();
  });
});

describe('homeScreenBrowser', () => {
  const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
  it('accepts iPhone Safari, Chrome on iOS and iPad in desktop mode', () => {
    expect(homeScreenBrowser(safari, 5)).toBe(true);
    expect(homeScreenBrowser(safari.replace('Version/18.6', 'CriOS/140.0.0.0'), 5)).toBe(true);
    expect(homeScreenBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15', 5)).toBe(true);
  });
  it('rejects Mac Safari, in-app browsers and Android', () => {
    expect(homeScreenBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15', 0)).toBe(false);
    expect(homeScreenBrowser(`${safari} [FBAN/FBIOS;FBAV/500.0]`, 5)).toBe(false);
    expect(homeScreenBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148', 5)).toBe(false);
    expect(homeScreenBrowser('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', 5)).toBe(false);
  });
});
