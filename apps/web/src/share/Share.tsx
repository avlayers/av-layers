/** The share page: a picture, a link, and a page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import type { IconName } from '@av/tokens/icons';
import { Icon, spoken, Svg, Word } from '@av/ui';
import { dataVersion } from '../core/feed.ts';
import { act, define, toast } from '../core/run.ts';
import { S } from '../core/state.ts';
import { PageHead } from '../parts/Head.tsx';
import { hasShareSheet, linkTo, sendLink, sendPicture } from './send.ts';
import { pngOf, shotNow, type Shot } from './shot/index.ts';

function useShot(): Shot | null {
  const [shot, set] = useState<Shot | null>(null);
  const key = [S.pane, S.site?.id, S.t, dataVersion()].join('|');
  useEffect(() => {
    let isCurrent = true;
    void shotNow().then(made => {
      if (isCurrent) set(made);
    });
    return () => {
      isCurrent = false;
    };
  }, [key]);
  return shot;
}
interface OptionProps {
  readonly act: string;
  readonly icon: IconName;
  readonly word: string;
  readonly label: string;
  readonly isMain?: boolean;
}
const Option = ({ act: name, icon, word, label, isMain }: OptionProps) => (
  <button class="button" data-act={name} aria-label={spoken(word, label)} data-tone={isMain ? 'strong' : undefined}>
    <Icon id={icon} size="lg" />
    <Word is={word} />
  </button>
);
export function Share() {
  const shot = useShot();
  return (
    <>
      <PageHead />
      <div class="share" data-scroll>
        <div class="shot" data-wait={shot ? undefined : ''}>
          {shot && <Svg of={shot.svg} />}
        </div>
        <div class="share-options">
          {hasShareSheet() && <Option act="send" icon="message" word="Send" label="Send link and forecast" isMain />}
          <Option act="send-link" icon="link" word="Link" label="Copy link" isMain={!hasShareSheet()} />
          <Option act="send-picture" icon="camera" word="Image" label="Send image" />
          <Option act="show:pickup" icon="car" word="Pickup" label="Pickup: place and time" />
        </div>
      </div>
    </>
  );
}

const sharedLink = (): string => linkTo({ sent: Date.now() });
define({
  send: () => sendLink(sharedLink(), async () => (await shotNow())?.text),
  'send-link': () => act(`copy-link:${sharedLink()}`),
  async 'send-picture'() {
    try {
      const shot = await shotNow();
      if (shot) await sendPicture(await pngOf(shot));
      else toast('camera', 'Image not ready yet');
    } catch {
      toast('camera', 'Image could not be saved');
    }
  }
});
