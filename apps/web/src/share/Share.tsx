/** The share page: a picture, a link, and a page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { clockNow } from '../core/clock.ts';
import { dataVersion } from '../core/feed.ts';
import { writeLink } from '../core/link/index.ts';
import { act, define, toast, toastError } from '../core/run.ts';
import { S } from '../core/state.ts';
import { PageHead } from '../parts/Head.tsx';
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
      <PageHead title="" />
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

/* ---- sending ---- */
const currentLink = (): string => `${location.origin}${location.pathname}${writeLink(S, clockNow(), Date.now())}`;
/** Opens the share sheet of the device. False if it does not open; closing it counts as shared. */
const offer = (data: ShareData): Promise<boolean> =>
  navigator.share(data).then(
    () => true,
    (error: unknown) => error instanceof Error && error.name === 'AbortError'
  );
/** Time for the browser to save a file, ms. */
const SAVED_MS = 10_000;
function save(file: File): void {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), SAVED_MS);
}
define({
  async send() {
    const url = currentLink();
    const isOffered = 'share' in navigator;
    const text = isOffered ? (await shotNow())?.text : null;
    if (!isOffered || !(await offer({ title: 'Windmark', text: text ?? 'Windmark', url }))) act(`copy:${url}`);
  },
  'send-link': () => act(`copy:${currentLink()}`),
  async 'send-picture'() {
    const shot = await shotNow();
    if (!shot) {
      toastError('camera', 'The picture is not ready');
      return;
    }
    const file = new File([await pngOf(shot)], 'windmark.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] }) && (await offer({ files: [file] }))) return;
    save(file);
    toast('camera', 'Picture saved');
  }
});
