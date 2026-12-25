/** The share page: a picture, a link, and a page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { dataVersion } from '../core/feed.ts';
import { act, define, toastError } from '../core/run.ts';
import { S } from '../core/state.ts';
import { PageHead } from '../parts/Head.tsx';
import { linkTo, sendLink, sendPicture } from './send.ts';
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
  readonly label: string;
  readonly isMain?: boolean;
}
const Option = ({ act: name, icon, label, isMain }: OptionProps) => (
  <button class="button" data-act={name} data-tone={isMain ? 'strong' : undefined}>
    <Icon id={icon} size="lg" />
    {label}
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
          <Option act="send" icon="message" label="Send" isMain />
          <Option act="send-link" icon="link" label="Link" />
          <Option act="send-picture" icon="camera" label="Picture" />
          <Option act="show:driver" icon="car" label="Driver" />
        </div>
      </div>
    </>
  );
}

const sharedLink = (): string => linkTo({ sent: Date.now() });
define({
  send: () => sendLink(sharedLink(), async () => (await shotNow())?.text),
  'send-link': () => act(`copy:${sharedLink()}`),
  async 'send-picture'() {
    const shot = await shotNow();
    if (shot) await sendPicture(await pngOf(shot));
    else toastError('camera', "The picture isn't ready yet");
  }
});
