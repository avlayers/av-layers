/** Sends links: with the share sheet of the device, or else by copying them. */
import { act, clockNow, routeRun, S } from '@av/state';
import { writeLink, type Sending } from '@av/state/link';
import '../dom/clipboard.ts';

/** A link to the current view. */
export const linkTo = (how: Sending): string =>
  `${location.origin}${location.pathname}${writeLink(S, clockNow(), { run: routeRun(), ...how })}`;
export const copyLink = (url: string): void => act(`copy-link:${url}`);
export const hasShareSheet = (): boolean => typeof navigator.share === 'function';
/** False if there is no share sheet, or if it does not open. Closing it counts as shared. */
async function offer(data: ShareData): Promise<boolean> {
  if (!hasShareSheet()) return false;
  try {
    await navigator.share(data);
    return true;
  } catch (error) {
    return error instanceof Error && error.name === 'AbortError';
  }
}
const TITLE = 'Windmark';
/** The link can be sent even while the forecast loads. */
export async function sendLink(url: string, text = TITLE): Promise<void> {
  if (!(await offer({ title: TITLE, text, url }))) copyLink(url);
}
