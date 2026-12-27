/** The head of an open place: the call, the name, and the buttons. */
import type { ComponentChildren } from 'preact';
import { valueOf } from '@av/feed';
import type { Pos, Spot } from '@av/pilot';
import { IconButton } from '@av/ui';
import { zonesOver } from '../core/airspace.ts';
import { assessNow } from '../core/assessment.ts';
import { goodHoursText } from '../core/bar.ts';
import { launchBars } from '../core/bars.ts';
import { canSaveAreas } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { offerBelow } from '../map/tools.ts';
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
/** The good hours of a day in words; undefined while some are loading. */
function hoursOf(spot: Spot, day: number): string | undefined {
  const bars = launchBars(spot, day);
  return bars.some(({ soon }) => soon) ? undefined : goodHoursText(bars);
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
  const { name } = spot;
  const { call } = assessNow(spot);
  const command = spot.kind === 'pin' && isSaved(spot) ? 'rename' : act;
  return (
    <>
      <Head {...judged(call)} title={name} sub={hoursOf(spot, dayOf(S.t))} act={command}>
        {children}
      </Head>
      <Zones over={spot.at} />
    </>
  );
}
