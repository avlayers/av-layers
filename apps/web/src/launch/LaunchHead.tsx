/** The head of an open place: the call, the name, and the buttons. */
import type { ComponentChildren } from 'preact';
import { valueOf } from '@av/feed';
import { VERDICTS, type Pos, type Spot } from '@av/pilot';
import {
  assessNow,
  dayOf,
  goodHours,
  isIn3d,
  isLandscape,
  launchBars,
  S,
  zonesOver,
  type Command
} from '@av/state/view';
import { Fab, Icon, IconButton } from '@av/ui';
import { Tools } from '../map/starts.tsx';
import { offerBelow } from '../map/tools.ts';
import { buttonRows } from '../parts/pane/index.ts';
import { Head, judged } from '../parts/Head.tsx';
import { isSaved, savedLabel } from '../places/known.ts';
import { paneIcons } from '@av/tokens/pane-icons';

export function SaveButton({ spot }: { readonly spot: Spot }) {
  const saved = isSaved(spot);
  return (
    <IconButton
      act="save"
      icon="star"
      label={saved ? savedLabel(spot) : 'Save'}
      word={saved ? 'Saved' : 'Save'}
      filled={saved}
    />
  );
}
export const RouteButton = () => <IconButton act="route-from" icon="route" label="Route" />;
/** Rows of buttons that Glide and Route need on the map of a phone, with those that are always there. */
const FROM_ROWS = 6;
/** Whether they are on the map. Else they are in the head. */
const startsOnMap = (): boolean => !isLandscape() && !isIn3d() && buttonRows() >= FROM_ROWS;
/** What the open place is for: the start of a glide or a route, or a place in the one below it. */
export function FromHere() {
  if (!S.site || !startsOnMap()) return null;
  const offer = offerBelow();
  return offer ? <Fab act="offer" icon="plus" label={offer.label} word="Add" from /> : <Tools />;
}
export function FromHead({ w }: { readonly w: number }) {
  if (startsOnMap()) return null;
  const offer = offerBelow();
  if (offer) return <IconButton act="offer" icon={offer.icon} label={offer.label} word="Add" />;
  return (
    <>
      <IconButton act="glide" icon="slope" label="Glide" />
      {(!S.words || w >= 380) && <RouteButton />}
    </>
  );
}
export const ShareButton = () => <IconButton act="show:share" icon={paneIcons.share} label="Share" />;

/** The field for the name of a saved place. */
export function Naming({ spot }: { readonly spot: Spot }) {
  const { call } = assessNow(spot);
  const field = (
    <input
      data-type="name"
      data-focus
      value={S.nameDraft?.name ?? spot.name}
      aria-label="Name of this place"
      autoComplete="off"
      enterKeyHint="done"
    />
  );
  return (
    <Head {...judged(call)} tools={field}>
      <IconButton act="named" icon={paneIcons.check} label="Done" bold />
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
        {!isOk && <Icon id={paneIcons.check} size="xs" bold />}
        {hours}
      </>
    )
  };
}
interface LaunchHeadProps {
  readonly spot: Spot;
  /** The command of a tap on the name. A saved place is renamed instead. */
  readonly act?: Command;
  /** Whether the pages that `act` opens are open. */
  readonly expanded?: boolean;
  /** The buttons. */
  readonly children: ComponentChildren;
}
export function LaunchHead({ spot, act, expanded, children }: LaunchHeadProps) {
  const isRenamed = spot.kind === 'pin' && isSaved(spot);
  return (
    <>
      <Head
        {...judgedDay(spot)}
        title={spot.name}
        act={isRenamed ? 'rename' : act}
        expanded={isRenamed ? undefined : expanded}
      >
        {children}
      </Head>
      <Zones over={spot.at} />
    </>
  );
}
