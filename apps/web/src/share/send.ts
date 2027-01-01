/** Sends pictures and links: with the share sheet of the device, or else by saving the picture and copying the link. */
import { act, clockNow, routeRun, S, toast } from '@av/state';
import { prepareLink, routeExport, stampLink, type Sending } from '@av/state/link/write';
import { beginCopy } from '../dom/clipboard.ts';
import { saveFile } from '../dom/files.ts';
import type { Shot } from './shot/card.ts';
import { pngOf } from './shot/png.ts';

export const exportStatus = () => routeExport(S, clockNow(), routeRun()).kind;
export function viewLink(how: Omit<Sending, 'run'>) {
  const { kind, query } = prepareLink(S, clockNow(), { run: routeRun(), ...how });
  const url = query === null ? null : `${location.origin}${location.pathname}${query}`;
  return { kind, url, query };
}
/** Only Share offers a labelled choice to send an unverified route without its schedule. */
export function linkTo(how: Omit<Sending, 'run'>): string | null {
  const { kind, url } = viewLink(how);
  return kind === 'unavailable' ? null : url;
}
const copyLink = (url: string): void => act(`copy-link:${url}`);
export function shareForecast(preview: string, action: 'copy' | 'send', text?: string): void {
  const url = stampLink(preview, Date.now());
  if (action === 'copy') copyLink(url);
  else void sendLink(url, text);
}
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
  const current = beginCopy();
  if (!(await offer({ title: TITLE, text, url })) && current()) copyLink(url);
}
export async function sendPicture(shot: Shot | null | undefined): Promise<void> {
  if (!shot) {
    toast('camera', shot === null ? 'Image unavailable' : 'Image not ready yet');
    return;
  }
  try {
    const picture = await pngOf(shot);
    const file = new File([picture], 'windmark.png', { type: picture.type });
    if (navigator.canShare?.({ files: [file] }) && (await offer({ files: [file] }))) return;
    saveFile(file, file.name);
    toast('camera', 'Download requested');
  } catch {
    toast('camera', 'Image could not be saved');
  }
}
