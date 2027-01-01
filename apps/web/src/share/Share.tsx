/** The share page: a picture, a link, and a page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import { dataVersion, type Command } from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { paneIcons } from '@av/tokens/pane-icons';
import { Icon, Loading, spoken, Svg, Word } from '@av/ui';
import { PageHead } from '../parts/Head.tsx';
import { copyLink, hasShareSheet, viewLink, sendLink, sendPicture } from './send.ts';
import { shotNow, type Shot } from './shot/index.ts';

type OptionProps = {
  readonly icon: IconRef;
  readonly word: string;
  readonly label: string;
  readonly isMain?: boolean;
  readonly disabled?: boolean;
} & ({ readonly 'data-act': Command } | { readonly onClick: () => void });
const Option = ({ icon, word, label, isMain, ...action }: OptionProps) => (
  <button class="button" {...action} aria-label={spoken(word, label)} data-tone={isMain ? 'strong' : undefined}>
    <Icon id={icon} size="lg" />
    <Word is={word} />
  </button>
);

/** Share exactly what is shown. A feed refresh clears the picture without replacing the focused button. */
function usePreview(url: string | null, version: number) {
  const [preview, setPreview] = useState<{ url: string; version: number; shot: Shot | null | undefined }>();
  const [attempt, retry] = useState(0);
  const shot = preview?.version === version && preview.url === url ? preview.shot : undefined;
  useEffect(() => {
    if (!url) return;
    let isCurrent = true;
    const ready = (made: Shot | null | undefined): void => {
      if (isCurrent) setPreview({ url, version, shot: made });
    };
    void shotNow(() => isCurrent && dataVersion() === version).then(ready, () => ready(null));
    return () => {
      isCurrent = false;
    };
  }, [url, version, attempt]);
  return {
    shot,
    retry: () => {
      setPreview(undefined);
      retry(attempt + 1);
    }
  };
}
interface ShareProps {
  readonly url: string | null;
  readonly version: number;
  readonly unscheduled: boolean;
}
function ShareBody({ url, version, unscheduled }: ShareProps) {
  const { shot, retry } = usePreview(url, version);
  const canSend = hasShareSheet();
  return (
    <>
      {shot === null ? (
        <div class="shot">
          <button class="button" data-act="retry" onClick={retry}>
            Preview unavailable. Retry
          </button>
        </div>
      ) : (
        <div class="shot" data-wait={shot ? undefined : ''}>
          {shot ? <Svg of={shot.svg} /> : <Loading label={url ? 'Preparing preview' : 'Checking XC schedule'} />}
        </div>
      )}
      {unscheduled && (
        <div class="forecast-status" role="status">
          <p>Sharing without XC schedule</p>
          <button data-act="retry" aria-label="Retry XC schedule">
            Retry
          </button>
        </div>
      )}
      <div class="share-options">
        {canSend && (
          <Option
            onClick={() => url && void sendLink(url, shot?.text)}
            disabled={!url}
            icon={paneIcons.message}
            word="Send"
            label={unscheduled ? 'Send without XC schedule' : 'Send link and forecast'}
            isMain
          />
        )}
        <Option
          onClick={() => url && copyLink(url)}
          disabled={!url}
          icon={paneIcons.link}
          word="Link"
          label={unscheduled ? 'Copy link without XC schedule' : 'Copy link'}
          isMain={!canSend}
        />
        <Option onClick={() => void sendPicture(shot)} disabled={!url} icon="camera" word="Image" label="Send image" />
        <Option data-act="show:pickup" icon={paneIcons.car} word="Pickup" label="Pickup: place and time" />
      </div>
    </>
  );
}
export function Share() {
  const [sent] = useState(() => Date.now());
  const { url, kind } = viewLink({ sent });
  return (
    <>
      <PageHead />
      <div class="share" data-scroll>
        <ShareBody url={url} version={dataVersion()} unscheduled={kind === 'unavailable'} />
      </div>
    </>
  );
}
