/** What other people get to see: a picture that explains itself, a link, and one page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { writeLink } from '../core/link/index.ts';
import { act, define, toast } from '../core/run.ts';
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
/** The pilot closed the phone's own sheet. */
const isCancelled = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError';
/** How long the browser gets to save a file, ms. */
const SAVED_MS = 10_000;
function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), SAVED_MS);
}
define({
  async send() {
    const url = linkOut();
    if (!navigator.share) {
      act(`copy:${url}`);
      return;
    }
    const text = (await shotNow())?.words ?? 'Windmark';
    await navigator.share({ title: 'Windmark', text, url }).catch((error: unknown) => {
      if (!isCancelled(error)) act(`copy:${url}`);
    });
  },
  'send-link': () => act(`copy:${linkOut()}`),
  async 'send-picture'() {
    const shot = await shotNow();
    if (!shot) return;
    const blob = await pngOf(shot);
    const file = new File([blob], 'windmark.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] }).catch(() => {});
      return;
    }
    save(blob, file.name);
    toast('camera');
  }
});
