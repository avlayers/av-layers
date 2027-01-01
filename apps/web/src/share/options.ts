/** What the buttons of the share page do. */
import { act, define, toast } from '@av/state';
import { linkTo, sendLink, sendPicture } from './send.ts';
import { pngOf, shotNow } from './shot/index.ts';

const sharedLink = (): string => linkTo({ sent: Date.now() });
define({
  send: () => sendLink(sharedLink(), async () => (await shotNow())?.text),
  'send-link': () => act(`copy-link:${sharedLink()}`),
  async 'send-picture'() {
    try {
      const shot = await shotNow();
      if (shot) await sendPicture(await pngOf(shot));
      else toast('camera', shot === null ? 'Image unavailable' : 'Image not ready yet');
    } catch {
      toast('camera', 'Image could not be saved');
    }
  }
});
