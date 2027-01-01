/** The share page: a link with the forecast in words, the place in a maps app, and a page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import { latLon, type LatLon } from '@av/pilot';
import { dataVersion, keptRoute, S, type Command } from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { paneIcons } from '@av/tokens/pane-icons';
import { Icon, spoken, Word } from '@av/ui';
import { PageHead } from '../parts/Head.tsx';
import { InMaps } from '../places/InMaps.tsx';
import { copyLink, hasShareSheet, linkTo, sendLink } from './send.ts';
import { textNow } from './text/index.ts';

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

const sharedLink = (): string => linkTo({ sent: Date.now() });
/** Where the view starts: the start of the route or glide, or the open launch or place. Null without one. */
function startOfView(): { readonly at: LatLon; readonly name: string } | null {
  if (S.pane === 'route') {
    const { points } = S.route;
    return points[0] ? { at: latLon(points[0]), name: keptRoute(points)?.name ?? '' } : null;
  }
  if (S.pane === 'glide') {
    const { from } = S.glide;
    return from ? { at: from.spot ?? latLon(from.at), name: from.spot?.name ?? '' } : null;
  }
  return S.site && { at: S.site, name: S.site.name };
}

/**
 * The words are ready before a tap, because a share sheet opens only during one. A feed refresh drops them without replacing the
 * focused button; a late answer for an older view is ignored.
 */
function ShareBody() {
  const version = dataVersion();
  const [told, setTold] = useState<{ version: number; text: string | null | undefined }>();
  const text = told?.version === version ? told.text : undefined;
  useEffect(() => {
    let isCurrent = true;
    const ready = (made: string | null | undefined): void => {
      if (isCurrent) setTold({ version, text: made });
    };
    void textNow().then(ready, () => ready(null));
    return () => {
      isCurrent = false;
    };
  }, [version]);
  const canSend = hasShareSheet();
  const start = startOfView();
  return (
    <>
      <div class="share-options">
        {canSend && (
          <Option
            onClick={() => void sendLink(sharedLink(), text ?? undefined)}
            icon={paneIcons.message}
            word="Send"
            label="Send link and forecast"
            isMain
          />
        )}
        <Option
          onClick={() => copyLink(sharedLink())}
          icon={paneIcons.link}
          word="Link"
          label="Copy link"
          isMain={!canSend}
        />
        <Option data-act="show:pickup" icon={paneIcons.car} word="Pickup" label="Pickup: place and time" />
      </div>
      {start && (
        <div class="share-maps">
          <InMaps {...start} />
        </div>
      )}
    </>
  );
}
export function Share() {
  const key = [S.pane, S.site?.id, S.t, linkTo({})].join('|');
  return (
    <>
      <PageHead />
      <div class="share" data-scroll>
        <ShareBody key={key} />
      </div>
    </>
  );
}
