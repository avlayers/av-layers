/** The head of an open place: the call, its name, and what to do with it. */
import type { ComponentChildren } from 'preact';
import { valueOf } from '@av/feed';
import { REASONS, type Pos, type Spot } from '@av/pilot';
import { IconButton } from '@av/ui';
import { S } from '../core/state.ts';
import { keepsAreas, lookNow, zonesOver } from '../core/world.ts';
import { Head, judged } from '../parts/Head.tsx';
import { isSaved } from '../places/known.ts';

export function SaveButton({ spot }: { readonly spot: Spot }) {
  const saved = isSaved(spot);
  const label = keepsAreas() ? 'Saved, works without signal' : 'Saved';
  return (
    <IconButton
      act="save"
      icon="star"
      label={saved ? label : 'Save'}
      pressed={saved}
      fill={saved ? 'currentColor' : 'none'}
    />
  );
}
export const GlideButton = () => <IconButton act="glide" icon="slope" label="Glide from here" />;
export const ShareButton = () => <IconButton act="show:share" icon="share" label="Share" />;

/** A place of the pilot's own gets its name here. */
function Naming({ spot }: { readonly spot: Spot }) {
  const { call } = lookNow(spot);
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
    <Head {...judged(call)} title={field}>
      <IconButton act="named" icon="check" label="Done" weight={2.8} />
    </Head>
  );
}
/** Airspace over the place, for the keyboard and a screen reader: in the drawings only a finger finds it. */
const Zones = ({ over }: { readonly over: Pos }) => (
  <>
    {(valueOf(zonesOver(over)) ?? []).map(({ id, name }) => (
      <button key={id} class="for-ears" data-act={`zone:${id}`}>
        {name}
      </button>
    ))}
  </>
);
interface LaunchHeadProps {
  readonly spot: Spot;
  /** What a tap on the name of a launch does; that of a place of the pilot's own can be changed. */
  readonly act?: string;
  /** The buttons. */
  readonly children: ComponentChildren;
}
export function LaunchHead({ spot, act, children }: LaunchHeadProps) {
  if (S.naming) return <Naming spot={spot} />;
  const { name } = spot;
  const { call, facts } = lookNow(spot);
  const { verdict, reason } = call;
  const does = spot.kind === 'pin' && isSaved(spot) ? 'rename' : act;
  return (
    <>
      <Head
        {...judged(call)}
        title={name}
        words={name}
        sub={S.words && reason ? REASONS[reason].name : undefined}
        climb={verdict === 'ok' ? (facts?.climb ?? null) : null}
        act={does}
        name={name}
      >
        {children}
      </Head>
      <Zones over={spot.at} />
    </>
  );
}
