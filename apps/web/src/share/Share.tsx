/** The share page: a link with the forecast in words, the place in a maps app, and a page for the driver. */
import { useEffect, useState } from 'preact/hooks';
import { latLon, type LatLon } from '@av/pilot';
import { dataVersion, keptRoute, S, type Command } from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { paneIcons } from '@av/tokens/pane-icons';
import { Icon, Loading, spoken, Word } from '@av/ui';
import { PageHead } from '../parts/Head.tsx';
import { InMaps } from '../places/InMaps.tsx';
import { hasShareSheet, pendingLabel, shareForecast, viewLink } from './send.ts';
import { textNow } from './text/index.ts';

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
function useForecastText(url: string | null, version: number) {
  const [told, setTold] = useState<{ url: string; version: number; text: string | null | undefined }>();
  useEffect(() => {
    if (!url) return;
    let current = true;
    const ready = (text: string | null | undefined): void => {
      if (current) setTold({ url, version, text });
    };
    void textNow(() => current && dataVersion() === version).then(ready, () => ready(null));
    return () => {
      current = false;
    };
  }, [url, version]);
  return told?.version === version && told.url === url ? told.text : undefined;
}

export function Share() {
  const { url, kind } = viewLink({ sent: 'preview' });
  const text = useForecastText(url, dataVersion());
  const unscheduled = kind === 'unavailable';
  const canSend = hasShareSheet();
  const start = startOfView();
  return (
    <>
      <PageHead />
      <div class="share" data-scroll>
        {!url && <Loading label={pendingLabel()} />}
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
              onClick={() => url && shareForecast(url, 'send', text ?? undefined)}
              disabled={!url}
              icon={paneIcons.message}
              word="Send"
              label={unscheduled ? 'Send without XC schedule' : 'Send link and forecast'}
              isMain
            />
          )}
          <Option
            onClick={() => url && shareForecast(url, 'copy')}
            disabled={!url}
            icon={paneIcons.link}
            word="Link"
            label={unscheduled ? 'Copy link without XC schedule' : 'Copy link'}
            isMain={!canSend}
          />
          <Option data-act="show:pickup" icon={paneIcons.car} word="Pickup" label="Pickup: place and time" />
        </div>
        {start && (
          <div class="share-maps">
            <InMaps {...start} />
          </div>
        )}
      </div>
    </>
  );
}
