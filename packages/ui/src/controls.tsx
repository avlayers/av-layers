/** The controls of the app. `act` is the name of a command (`open:elfer`), which the input handling runs (apps/web/src/shell/input). */
import type { ComponentChildren } from 'preact';
import { asSlider } from '@av/sky/svg';
import type { Command, CommandName } from '@av/state';
import type { IconSize, MarkSize } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import { iconSvg, markSvg, type IconLook, type MarkKind, type MarkLook } from './signs.ts';
import { Svg } from './svg.tsx';

interface IconProps extends IconLook {
  readonly id: IconName;
  readonly size?: IconSize;
}
export const Icon = ({ id, size, ...look }: IconProps) => <Svg of={iconSvg(id, size, look)} />;
interface MarkProps extends MarkLook {
  readonly kind: MarkKind;
  readonly size?: MarkSize;
  readonly label?: string;
}
export const Mark = ({ kind, size, label, ...look }: MarkProps) => <Svg of={markSvg(kind, size, look, label)} />;

/** The attributes that carry a command: of a tap, of a tap on a mark of the map, of a button that the finger drags, and of a field, whose text follows. */
declare module 'preact' {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Preact declares its attributes in one
  namespace JSX {
    interface HTMLAttributes {
      'data-act'?: Command | undefined;
      'data-mark'?: Command | '' | undefined;
      'data-key-act'?: Command | undefined;
      'data-type'?: CommandName | undefined;
    }
  }
}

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
  readonly icon: IconName;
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
  readonly icon?: IconName;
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

interface IconButtonProps extends Act, IconLook {
  readonly icon: IconName;
  readonly size?: IconSize;
  readonly pressed?: boolean;
  /** '' for none. The default is the label. */
  readonly word?: string;
}
export const IconButton = ({ act, label, icon, pressed, word = label, ...look }: IconButtonProps) => (
  <button class="icon-button" data-act={act} aria-label={spoken(word, label)} aria-pressed={pressed}>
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
  readonly slide: string;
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
  readonly icon?: IconName;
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

export const Loading = ({ label }: { readonly label: string }) => (
  <div class="loading" role="status" aria-label={label}>
    <i />
  </div>
);
