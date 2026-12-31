/** The head of an open place: the call, the name, and the buttons. */
import type { ComponentChildren } from 'preact';
import { valueOf } from '@av/feed';
import { VERDICTS, type Pos, type Spot } from '@av/pilot';
import { Icon, IconButton } from '@av/ui';
import { zonesOver } from '../core/airspace.ts';
import { assessNow } from '../core/assessment.ts';
import { goodHours } from '../core/bar.ts';
import { launchBars } from '../core/bars.ts';
import { canSaveAreas } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { offerBelow } from '../map/tools.ts';
import { startsOnMap } from '../map/starts.tsx';
import { Head, judged } from '../parts/Head.tsx';
import { isSaved } from '../places/known.ts';

export function SaveButton({ spot }: { readonly spot: Spot }) {
  const saved = isSaved(spot);
  const label = canSaveAreas() ? 'Saved for offline use' : 'Saved';
  return (
    <IconButton
      act="save"
      icon="star"
      label={saved ? label : 'Save'}
      word={saved ? 'Saved' : 'Save'}
      pressed={saved}
      filled={saved}
    />
  );
}
export const GlideButton = () => <IconButton act="glide" icon="slope" label="Glide" />;
export const RouteButton = ({ wide }: { readonly wide?: boolean }) =>
  wide && (offerBelow() || S.words || startsOnMap()) ? null : (
    <IconButton act="route-from" icon="route" label="Route" />
  );
/** Gives the place to the pane below, for example as a turnpoint. */
export function OfferButton() {
  const offer = offerBelow();
  return offer && <IconButton act="offer" icon={offer.icon} label={offer.label} word="Add" />;
}
export const ShareButton = () => <IconButton act="show:share" icon="share" label="Share" />;

/** The field for the name of a saved place. */
function Naming({ spot }: { readonly spot: Spot }) {
  const { call } = assessNow(spot);
  const field = (
    <input
      data-type="name"
      data-focus
      value={spot.name}
      aria-label="Name of this place"
      autoComplete="off"
      enterKeyHint="done"
    />
  );
  return (
    <Head {...judged(call)} tools={field}>
      <IconButton act="named" icon="check" label="Done" bold />
    </Head>
  );
}
/** Buttons for the airspace over a place, for keyboards and screen readers. In the drawings only a touch finds it. */
const Zones = ({ over }: { readonly over: Pos }) => (
  <>
    {(valueOf(zonesOver(over)) ?? []).map(({ id, name }) => (
      <button key={id} class="sr-only" data-act={`zone:${id}`}>
        {name}
      </button>
    ))}
  </>
);
/** The verdict and the hours of the day within the limits, which have a sign beside another verdict. */
function judgedDay(spot: Spot): Partial<Parameters<typeof Head>[0]> {
  const { call } = assessNow(spot);
  const now = judged(call);
  const bars = launchBars(spot, dayOf(S.t));
  const hours = bars.some(({ soon }) => soon) ? '' : goodHours(bars);
  if (!hours) return now;
  const isOk = call.verdict === 'ok';
  return {
    ...now,
    text: isOk ? `${now.text} ${hours}` : `${now.text}. ${VERDICTS.ok} ${hours}`,
    sub: (
      <>
        {!isOk && <Icon id="check" size="xs" bold />}
        {hours}
      </>
    )
  };
}
interface LaunchHeadProps {
  readonly spot: Spot;
  /** The command of a tap on the name. A saved place is renamed instead. */
  readonly act?: string;
  /** The buttons. */
  readonly children: ComponentChildren;
}
export function LaunchHead({ spot, act, children }: LaunchHeadProps) {
  if (S.naming) return <Naming spot={spot} />;
  const command = spot.kind === 'pin' && isSaved(spot) ? 'rename' : act;
  return (
    <>
      <Head {...judgedDay(spot)} title={spot.name} act={command}>
        {children}
      </Head>
      <Zones over={spot.at} />
    </>
  );
}
