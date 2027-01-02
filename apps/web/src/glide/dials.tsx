/** The settings of a glide as dials, dragged sideways or tapped at the ends. */
import { asSlider } from '@av/sky/svg';
import type { IconRef } from '@av/tokens/icons';
import { Icon, Word } from '@av/ui';
import { DIAL_IDS, DIALS, type DialId } from './settings.ts';
import { paneIcons } from '@av/tokens/pane-icons';

interface FaceProps {
  readonly icon: IconRef;
  /** The attributes of a slider, on a dial. */
  readonly slider?: ReturnType<typeof asSlider>;
  readonly name: string;
  readonly value: string;
  readonly unit: string;
}
/** A longer unit does not fit beside the value. It is read aloud. */
const FITS = 4;
export const Face = ({ icon, name, value, unit, slider }: FaceProps) => (
  <span {...slider}>
    <b>
      {value}
      {unit.length <= FITS && <small>{unit}</small>}
    </b>
    <i>
      <Icon id={icon} size="xs" />
      <Word is={name} />
    </i>
  </span>
);
function DialView({ id }: { readonly id: DialId }) {
  const { icon, short, name, range, value, say } = DIALS[id];
  const [words, unit] = say();
  /* the value before the buttons, so a screen reader finds it first; the buttons are placed over the ends */
  return (
    <div class="dial" role="group" data-slide={`dial:${id}`}>
      <Face
        icon={icon}
        name={short}
        value={words}
        unit={unit}
        slider={asSlider({ label: name, now: Math.round(value() * 10) / 10, range, text: `${words} ${unit}` })}
      />
      <button data-act={`dial:${id},-1`} data-hold={name} aria-label={`${name}: less`} tabIndex={-1}>
        <Icon id={paneIcons.prev} size="xs" />
      </button>
      <button data-act={`dial:${id},1`} data-hold={name} aria-label={`${name}: more`} tabIndex={-1}>
        <Icon id={paneIcons.next} size="xs" />
      </button>
    </div>
  );
}
export const Dials = () => (
  <>
    {DIAL_IDS.map(id => (
      <DialView key={id} id={id} />
    ))}
  </>
);
