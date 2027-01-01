/** The share page: a picture, a link, and a page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import { dataVersion, S, type Command } from '@av/state';
import type { IconRef } from '@av/tokens/icons';
import { Icon, Loading, spoken, Svg, Word } from '@av/ui';
import { PageHead } from '../parts/Head.tsx';
import './options.ts';
import { hasShareSheet, linkTo } from './send.ts';
import { shotNow, type Shot } from './shot/index.ts';
import { paneIcons } from '@av/tokens/pane-icons';

/** A new target gets a new preview, even before the effect runs. */
function Preview() {
  const [shot, set] = useState<Shot | null>();
  const [attempt, retry] = useState(0);
  const version = dataVersion();
  useEffect(() => {
    let isCurrent = true;
    void shotNow().then(
      made => {
        if (isCurrent) set(made);
      },
      () => {
        if (isCurrent) set(null);
      }
    );
    return () => {
      isCurrent = false;
    };
  }, [version, attempt]);
  if (shot === null)
    return (
      <div class="shot">
        <button
          class="button"
          data-act="retry"
          onClick={() => {
            set(undefined);
            retry(attempt + 1);
          }}
        >
          Preview unavailable. Retry
        </button>
      </div>
    );
  return (
    <div class="shot" data-wait={shot ? undefined : ''}>
      {shot ? <Svg of={shot.svg} /> : <Loading label="Preparing preview" />}
    </div>
  );
}
interface OptionProps {
  readonly act: Command;
  readonly icon: IconRef;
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
  const key = [S.pane, S.site?.id, S.t, linkTo({})].join('|');
  return (
    <>
      <PageHead />
      <div class="share" data-scroll>
        <Preview key={key} />
        <div class="share-options">
          {hasShareSheet() && (
            <Option act="send" icon={paneIcons.message} word="Send" label="Send link and forecast" isMain />
          )}
          <Option act="send-link" icon={paneIcons.link} word="Link" label="Copy link" isMain={!hasShareSheet()} />
          <Option act="send-picture" icon="camera" word="Image" label="Send image" />
          <Option act="show:pickup" icon={paneIcons.car} word="Pickup" label="Pickup: place and time" />
        </div>
      </div>
    </>
  );
}
