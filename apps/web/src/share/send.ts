/** Sends pictures and links: with the share sheet of the device, or else by saving the picture and copying the link. */
import { latLon } from '@av/pilot';
import { clockNow } from '../core/clock.ts';
import { saveFile } from '../core/files.ts';
import { runAt } from '../core/forecast.ts';
import { writeLink, type Sending } from '../core/link/index.ts';
import { act, toast } from '../core/run.ts';
import { S } from '../core/state.ts';

/** A link to the current view. */
export const linkTo = (how: Sending): string => {
  const run = S.route.points[0] ? runAt(latLon(S.route.points[0]), S.t) : null;
  return `${location.origin}${location.pathname}${writeLink(S, clockNow(), { run, ...how })}`;
};
/** False if there is no share sheet, or if it does not open. Closing it counts as shared. */
const offer = (data: ShareData): Promise<boolean> =>
  navigator.share(data).then(
    () => true,
    (error: unknown) => error instanceof Error && error.name === 'AbortError'
  );
const TITLE = 'Windmark';
/** Without a share sheet the link can only be copied. */
export const hasShareSheet = (): boolean => 'share' in navigator;
/** The text goes with the link in a message. */
export async function sendLink(url: string, textOf: () => Promise<string | undefined>): Promise<void> {
  /* a link without its text is better than none */
  const text = async (): Promise<string> => (await textOf().catch(() => undefined)) ?? TITLE;
  const isSent = hasShareSheet() && (await offer({ title: TITLE, text: await text(), url }));
  if (!isSent) act(`copy-link:${url}`);
}
export async function sendPicture(picture: Blob): Promise<void> {
  const file = new File([picture], 'windmark.png', { type: picture.type });
  if (navigator.canShare?.({ files: [file] }) && (await offer({ files: [file] }))) return;
  saveFile(file, file.name);
  toast('camera', 'Image saved');
}
