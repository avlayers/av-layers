/** The controls of the app. `act` is the name of a command (`open:elfer`), which the input handling runs (apps/web/src/shell/input). */
import type { ComponentChildren } from 'preact';
import { asSlider } from '@av/sky/svg';
import type { Command, Slide } from '@av/state';
import type { IconSize, MarkSize } from '@av/tokens';
import type { IconRef } from '@av/tokens/icons';
import { iconParts, markParts, type IconLook, type MarkKind, type MarkLook } from './signs.ts';
import { Svg } from './svg.tsx';

interface IconProps extends IconLook {
  readonly id: IconRef;
  readonly size?: IconSize;
}
export const Icon = ({ id, size, ...look }: IconProps) => <Svg of={iconParts(id, size, look)} />;
interface MarkProps extends MarkLook {
  readonly kind: MarkKind;
  readonly size?: MarkSize;
  readonly label?: string;
}
export const Mark = ({ kind, size, label, ...look }: MarkProps) => <Svg of={markParts(kind, size, look, label)} />;

interface Act {
  readonly act: Command;
  readonly label: string;
}

/** The label for screen readers. It starts with the visible word, so that voice control finds the button by it. */
export const spoken = (word: string, label: string): string =>
  label.toLowerCase().includes(word.toLowerCase()) ? label : `${word}: ${label}`;

/** The name below the icon of a button, with labels on (`data-words`). On the first visits it is beside the buttons of the map (`data-hello`). */
export const Word = ({ is }: { readonly is: string }) =>
  is ? (
    <em class="word" aria-hidden="true">
      {is}
    </em>
  ) : null;

interface SignProps {
  readonly icon: IconRef;
  /** The word that it stands for. */
  readonly name: string;
  /** The word with its details, for example a number. */
  readonly more?: string;
  readonly verdict?: string | undefined;
}
/** An icon in place of a word. A tap, a long press or the mouse shows the word. With labels on it is beside the icon. */
export const Sign = ({ icon, name, more = name, verdict }: SignProps) => (
  <span class="sign" role="img" aria-label={more} data-hold={more} data-verdict={verdict}>
    <Icon id={icon} size="sm" />
    <Word is={name} />
  </span>
);

/** A button on the map. */
export function Fab({
  act,
  label,
  icon,
  on,
  from,
  word = '',
  children
}: Act & {
  /** Starts at the open place: has its name and the ring of the pin. */
  readonly from?: boolean;
  readonly icon?: IconRef;
  readonly on?: boolean;
  readonly word?: string;
  readonly children?: ComponentChildren;
}) {
  return (
    <button class="fab" data-act={act} data-from={from || undefined} aria-label={spoken(word, label)} aria-pressed={on}>
      {children ?? <Icon id={icon!} />}
      <Word is={word} />
    </button>
  );
}

/** A command, or a change that stays in the view that draws the button. */
type Press =
  (Act & { readonly onPress?: never }) | { readonly act?: never; readonly label: string; readonly onPress: () => void };
type IconButtonProps = Press &
  IconLook & {
    readonly icon: IconRef;
    readonly size?: IconSize;
    readonly pressed?: boolean;
    /** '' for none. The default is the label. */
    readonly word?: string;
  };
export const IconButton = ({ act, label, icon, pressed, word = label, onPress, ...look }: IconButtonProps) => (
  <button class="icon-button" data-act={act} aria-label={spoken(word, label)} aria-pressed={pressed} onClick={onPress}>
    <Icon id={icon} size="lg" {...look} />
    <Word is={word} />
  </button>
);

export const Button = ({
  act,
  label,
  tone,
  wide,
  children
}: Act & {
  readonly tone?: 'strong' | 'plan';
  readonly wide?: boolean;
  readonly children: ComponentChildren;
}) => (
  <button class="button" data-act={act} aria-label={label} data-tone={tone} data-wide={wide ? '' : undefined}>
    {children}
  </button>
);

/** An option that is on or off. */
export const Toggle = ({
  act,
  label,
  on,
  disabled,
  children
}: Act & { readonly on: boolean; readonly disabled?: boolean; readonly children: ComponentChildren }) => (
  <button class="toggle" data-act={act} aria-label={label} aria-pressed={on} disabled={disabled}>
    {children}
  </button>
);

interface Option<T extends string> {
  readonly value: T;
  readonly show: ComponentChildren;
  readonly label?: string;
}
/** One of a few options. */
export function Segments<T extends string>({
  act,
  value,
  options,
  label
}: {
  /** The command that selects an option. */
  readonly act: (value: T) => Command;
  readonly value: T;
  readonly options: readonly Option<T>[];
  readonly label: string;
}) {
  return (
    <div class="segments" role="radiogroup" aria-label={label}>
      {options.map(option => (
        <button
          key={option.value}
          role="radio"
          aria-checked={option.value === value}
          tabIndex={option.value === value ? 0 : -1}
          aria-label={option.label}
          data-act={act(option.value)}
        >
          {option.show}
        </button>
      ))}
    </div>
  );
}

interface SliderProps {
  /** Its slider with an argument (`limit:wind`), as in `data-slide`. */
  readonly slide: Slide;
  readonly label: string;
  readonly now: number;
  readonly range: readonly [from: number, to: number];
  /** The value in words. */
  readonly text?: string;
  /** Values at which the track is green, amber and red. */
  readonly colours?: readonly [green: number, amber: number, red: number];
  /** The value of the tick below the track. */
  readonly usual?: number;
}
/** A value on a track. */
export function Slider({ slide, colours, usual, ...value }: SliderProps) {
  const [from, to] = value.range;
  const shareOf = (at: number): number => (at - from) / (to - from);
  const [green, amber, red] = (colours ?? []).map(shareOf).map(share => `${100 * share}%`);
  return (
    <div
      class="slider"
      data-slide={slide}
      data-colours={colours && ''}
      {...asSlider(value)}
      style={{ '--at': shareOf(value.now), '--green': green, '--amber': amber, '--red': red }}
    >
      {usual !== undefined && <s style={{ '--usual': shareOf(usual) }} />}
      <b />
    </div>
  );
}

export const Switch = ({
  act,
  label,
  on,
  children
}: Act & { readonly on: boolean; readonly children?: ComponentChildren }) => (
  <button class="switch" role="switch" data-act={act} aria-label={label} aria-checked={on}>
    {children}
    <i />
  </button>
);

/** An area without data. With `act` a tap requests it again. */
export function Blank({
  icon,
  label,
  retry,
  size = 'row',
  verdict
}: {
  readonly icon?: IconRef;
  readonly label: string;
  /** The command that tries again. */
  readonly retry?: Command | undefined;
  readonly size?: 'row' | 'tile' | 'pane';
  readonly verdict?: 'no' | undefined;
}) {
  const plate = (
    <span>
      {icon && <Icon id={icon} />}
      {label}
      {retry && <Icon id="loop" />}
    </span>
  );
  return retry ? (
    <button class="blank" data-size={size} data-verdict={verdict} data-act={retry} aria-label={`${label}. Retry`}>
      {plate}
    </button>
  ) : (
    <div class="blank" data-size={size} data-verdict={verdict}>
      {plate}
    </div>
  );
}

/** A wait, said as text when it appears. `live={false}` inside a status that is always there, which screen readers follow better. */
export const Loading = ({ label, live = true }: { readonly label: string; readonly live?: boolean }) => (
  <div class="loading" role={live ? 'status' : undefined}>
    <i />
    <span class="sr-only">{label}</span>
  </div>
);
