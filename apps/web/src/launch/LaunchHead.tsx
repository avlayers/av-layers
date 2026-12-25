/** The head of an open place: the call, the name, and the buttons. */
import type { ComponentChildren } from 'preact';
import { valueOf } from '@av/feed';
import { REASONS, type Pos, type Spot } from '@av/pilot';
import { IconButton } from '@av/ui';
import { zonesOver } from '../core/airspace.ts';
import { assessNow } from '../core/assessment.ts';
import { canSaveAreas } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { Head, judged } from '../parts/Head.tsx';
import { isSaved } from '../places/known.ts';

export function SaveButton({ spot }: { readonly spot: Spot }) {
  const saved = isSaved(spot);
  const label = canSaveAreas() ? 'Saved for offline use' : 'Saved';
  return <IconButton act="save" icon="star" label={saved ? label : 'Save'} pressed={saved} filled={saved} />;
}
export const GlideButton = () => <IconButton act="glide" icon="slope" label="Glide from here" />;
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
    <Head {...judged(call)} title={field}>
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
  const { call, facts } = assessNow(spot);
  const { verdict, reason } = call;
  const command = spot.kind === 'pin' && isSaved(spot) ? 'rename' : act;
  return (
    <>
      <Head
        {...judged(call)}
        title={name}
        words={name}
        sub={S.words && reason ? REASONS[reason].name : undefined}
        climb={verdict === 'ok' ? (facts?.climb ?? null) : null}
        act={command}
        name={name}
      >
        {children}
      </Head>
      <Zones over={spot.at} />
    </>
  );
}
