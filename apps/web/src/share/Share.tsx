/** The share page: a picture, a link, and a page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import { dataVersion, type Command } from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { paneIcons } from '@av/tokens/pane-icons';
import { Icon, Loading, spoken, Svg, Word } from '@av/ui';
import { PageHead } from '../parts/Head.tsx';
import { copyLink, hasShareSheet, linkTo, sendLink, sendPicture } from './send.ts';
import { shotNow, type Shot } from './shot/index.ts';

type OptionProps = {
  readonly icon: IconRef;
  readonly word: string;
  readonly label: string;
  readonly isMain?: boolean;
} & ({ readonly 'data-act': Command } | { readonly onClick: () => void });
const Option = ({ icon, word, label, isMain, ...action }: OptionProps) => (
  <button class="button" {...action} aria-label={spoken(word, label)} data-tone={isMain ? 'strong' : undefined}>
    <Icon id={icon} size="lg" />
    <Word is={word} />
  </button>
);

/** Share exactly what is shown. A feed refresh clears the picture without replacing the focused button. */
function ShareBody({ url, version }: { readonly url: string; readonly version: number }) {
  const [preview, setPreview] = useState<{ url: string; version: number; shot: Shot | null | undefined }>();
  const [attempt, retry] = useState(0);
  const shot = preview?.version === version && preview.url === url ? preview.shot : undefined;
  useEffect(() => {
    let isCurrent = true;
    const ready = (made: Shot | null | undefined): void => {
      if (isCurrent) setPreview({ url, version, shot: made });
    };
    void shotNow().then(ready, () => ready(null));
    return () => {
      isCurrent = false;
    };
  }, [url, version, attempt]);
  const canSend = hasShareSheet();
  return (
    <>
      {shot === null ? (
        <div class="shot">
          <button
            class="button"
            data-act="retry"
            onClick={() => {
              setPreview(undefined);
              retry(attempt + 1);
            }}
          >
            Preview unavailable. Retry
          </button>
        </div>
      ) : (
        <div class="shot" data-wait={shot ? undefined : ''}>
          {shot ? <Svg of={shot.svg} /> : <Loading label="Preparing preview" />}
        </div>
      )}
      <div class="share-options">
        {canSend && (
          <Option
            onClick={() => void sendLink(url, shot?.text)}
            icon={paneIcons.message}
            word="Send"
            label="Send link and forecast"
            isMain
          />
        )}
        <Option onClick={() => copyLink(url)} icon={paneIcons.link} word="Link" label="Copy link" isMain={!canSend} />
        <Option onClick={() => void sendPicture(shot)} icon="camera" word="Image" label="Send image" />
        <Option data-act="show:pickup" icon={paneIcons.car} word="Pickup" label="Pickup: place and time" />
      </div>
    </>
  );
}
export function Share() {
  const [sent] = useState(() => Date.now());
  const url = linkTo({ sent });
  return (
    <>
      <PageHead />
      <div class="share" data-scroll>
        <ShareBody url={url} version={dataVersion()} />
      </div>
    </>
  );
}
