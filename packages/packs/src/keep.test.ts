import { describe, expect, it } from 'vitest';
import { iosDevice, keepNoted, keepToasted } from './keep';

describe('iOS browser tab keep line', () => {
  it('shows over the sheet in an iOS browser tab while the device holds packs', () => {
    expect(keepNoted(true, 1)).toBe(true);
    expect(keepNoted(true, 0)).toBe(false);
    expect(keepNoted(false, 3)).toBe(false);
  });
  it('follows a download as a toast only when the device held no packs', () => {
    expect(keepToasted(true, 0)).toBe(true);
    expect(keepToasted(true, 1)).toBe(false);
    expect(keepToasted(false, 0)).toBe(false);
  });
});

describe('iosDevice', () => {
  const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15';
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
  const ANDROID_DESKTOP_SITE = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  it('counts an iPad behind its Mac user agent, and an iPhone', () => {
    expect(iosDevice(IPAD, 5)).toBe(true);
    expect(iosDevice(IPHONE, 5)).toBe(true);
  });
  it('leaves out a Mac and Android phones and tablets, also asking for desktop sites', () => {
    expect(iosDevice(IPAD, 0)).toBe(false);
    expect(iosDevice(ANDROID, 5)).toBe(false);
    expect(iosDevice(ANDROID_DESKTOP_SITE, 5)).toBe(false);
  });
});
