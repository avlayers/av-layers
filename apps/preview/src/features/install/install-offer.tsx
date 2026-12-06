import { render } from 'preact';
import { hasPacks } from '../packs/pack-flag';
import { readStored, writeStored } from '../../platform/storage';
import { COARSE_MEDIA } from '../../platform/layout';
import { Glyph } from '../../ui/glyphs';
import './install-offer.css';
import { heldInstallEvent, type InstallEvent } from './capture';

/** `off`, or the first visit's day and the times the offer showed: `20431:1`. */
const KEY = 'av.install';
const MAX_SHOWS = 2, SHOW_MS = 12_000, DAY_MS = 86_400_000;

type Offer = 'prompt' | 'ios';

/** The stored offer state: null before the first visit. */
export function installState(stored: string | null): 'off' | { first: number; shows: number } | null {
  if (stored === 'off') return 'off';
  const [first, shows] = (stored ?? '').split(':').map(Number);
  return Number.isInteger(first) && Number.isInteger(shows) ? { first: first!, shows: shows! } : null;
}

/** iPhone and iPad browsers that have Add to Home Screen; in-app browsers (Facebook, Instagram, Google app) do not. */
export function homeScreenBrowser(ua: string, touchPoints: number): boolean {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  return ios && /Safari\/|CriOS\/|FxiOS\//.test(ua) && !/FBAN|FBAV|Instagram|Line\/|GSA\//.test(ua);
}

/**
 * Offers the app in `host` (in the toast stack) after the first forecast, on a later day than the first
 * visit, to a touch device browsing in a tab: Chromium's install dialog once it fires `beforeinstallprompt`,
 * iOS's Share menu otherwise. At most `MAX_SHOWS` times; ✕, either install answer or an install ends it.
 * Skipped while another toast shows.
 */
export function startInstallOffer(host: HTMLElement, signal: AbortSignal): void {
  if (signal.aborted || !matchMedia('(display-mode: browser)').matches || (navigator as { standalone?: boolean }).standalone) return;
  let event: InstallEvent | null = null, timer: ReturnType<typeof setTimeout> | undefined;
  const hide = (off: boolean) => {
    clearTimeout(timer);
    render(null, host);
    if (off) writeStored(KEY, 'off');
  };
  addEventListener('appinstalled', () => hide(true), { signal });
  signal.addEventListener('abort', () => hide(false), { once: true });
  const today = Math.floor(Date.now() / DAY_MS), state = installState(readStored(KEY));
  if (state === null) writeStored(KEY, `${today}:0`);
  if (state === null || state === 'off' || today <= state.first || state.shows >= MAX_SHOWS || !matchMedia(COARSE_MEDIA).matches) return;
  const ios = homeScreenBrowser(navigator.userAgent, navigator.maxTouchPoints);
  // A home-screen app on iOS starts with empty storage: downloaded areas would not come with it.
  if (ios && hasPacks()) return;
  const install = () => {
    const pending = event;
    event = null;
    hide(true);
    void pending?.prompt().catch(() => {});
  };
  const show = (offer: Offer) => {
    if (signal.aborted || host.firstChild || document.querySelector('#toasts .toast:not([hidden])')) return;
    writeStored(KEY, `${state.first}:${state.shows + 1}`);
    timer = setTimeout(() => hide(false), SHOW_MS);
    render(
      <p class="toast glass" data-tone="info" role="status">
        <Glyph id={offer === 'ios' ? 'share' : 'install'} class="toast-glyph" width={18} height={18} />
        <span class="toast-text">{offer === 'ios' ? '› Add to Home Screen' : <button type="button" onClick={install}>Install app</button>}</span>
        <button type="button" class="install-close" aria-label="Close" onClick={() => hide(true)}><Glyph id="close" width={12} height={12} /></button>
      </p>,
      host
    );
  };
  event = heldInstallEvent();
  if (event) show('prompt');
  else if (ios) show('ios');
  else addEventListener('beforeinstallprompt', late => { event = late as InstallEvent; show('prompt'); }, { signal, once: true });
}
