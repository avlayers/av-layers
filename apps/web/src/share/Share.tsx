/** What other people get to see: a picture that explains itself, a link, and one page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { writeLink } from '../core/link/index.ts';
import { act, define, sorry, tell } from '../core/run.ts';
import { S } from '../core/state.ts';
import { clockNow, feedVersion } from '../core/world.ts';
import { PageHead } from '../parts/Head.tsx';
import { pngOf, shotNow, type Shot } from './shot/index.ts';

/** The picture of what is open, made again when it changes. */
function useShot(): Shot | null {
  const [shot, set] = useState<Shot | null>(null);
  const key = [S.pane, S.site?.id, S.t, feedVersion()].join('|');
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
interface WayProps {
  readonly act: string;
  readonly icon: IconName;
  readonly label: string;
  readonly isMain?: boolean;
}
const Way = ({ act: name, icon, label, isMain }: WayProps) => (
  <button class="button" data-act={name} data-tone={isMain ? 'strong' : undefined}>
    <Icon id={icon} size={25} weight={2} />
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
          {shot && <Svg of={shot.svg} data-look="light" />}
        </div>
        <div class="ways">
          <Way act="send" icon="message" label="Send" isMain />
          <Way act="send-link" icon="link" label="Link" />
          <Way act="send-picture" icon="camera" label="Picture" />
          <Way act="show:driver" icon="car" label="Driver" />
        </div>
      </div>
    </>
  );
}

/* ---- ways out of the phone ---- */
const linkOut = (): string => `${location.origin}${location.pathname}${writeLink(S, clockNow(), Date.now())}`;
/** Opens the phone's own sheet. false when it does not open; a pilot who closes it has seen it. */
const offer = (data: ShareData): Promise<boolean> =>
  navigator.share(data).then(
    () => true,
    (error: unknown) => error instanceof Error && error.name === 'AbortError'
  );
/** How long the browser gets to save a file, ms. */
const SAVED_MS = 10_000;
function save(file: File): void {
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), SAVED_MS);
}
define({
  async send() {
    const url = linkOut();
    const isOffered = 'share' in navigator;
    const text = isOffered ? (await shotNow())?.words : null;
    if (!isOffered || !(await offer({ title: 'Windmark', text: text ?? 'Windmark', url }))) act(`copy:${url}`);
  },
  'send-link': () => act(`copy:${linkOut()}`),
  async 'send-picture'() {
    const shot = await shotNow();
    if (!shot) {
      sorry('camera', 'There is no picture yet');
      return;
    }
    const file = new File([await pngOf(shot)], 'windmark.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] }) && (await offer({ files: [file] }))) return;
    save(file);
    tell('camera', 'Picture saved');
  }
});
