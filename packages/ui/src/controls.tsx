/** The controls of the app. `act` is the name of a command (`open:elfer`), which the input handling runs (apps/web/src/shell/input). */
import type { ComponentChildren } from 'preact';
import { asSlider } from '@av/sky/svg';
import type { IconSize, MarkSize } from '@av/tokens';
import type { IconName } from '@av/tokens/icons';
import { chevronsSvg, iconSvg, markSvg, type IconLook, type MarkKind, type MarkLook } from './signs.ts';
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
export const Chevrons = ({ climb, size }: { readonly climb: number; readonly size?: IconSize }) => (
  <Svg of={chevronsSvg(climb, size)} />
);

interface Act {
  readonly act: string;
  readonly label: string;
}

/** The label for screen readers. It starts with the visible word, so that voice control finds the button by it. */
export const spoken = (word: string, label: string): string =>
  label.toLowerCase().includes(word.toLowerCase()) ? label : `${word}: ${label}`;

/** A button on the map. `word` is its name, shown on the first visits. */
export function Fab({
  act,
  label,
  icon,
  on,
  word = '',
  children
}: Act & {
  readonly icon?: IconName;
  readonly on?: boolean;
  readonly word?: string;
  readonly children?: ComponentChildren;
}) {
  return (
    <button class="fab" data-act={act} aria-label={spoken(word, label)} aria-pressed={on}>
      {children ?? <Icon id={icon!} />}
      {word && <em aria-hidden="true">{word}</em>}
    </button>
  );
}

interface IconButtonProps extends Act, IconLook {
  readonly icon: IconName;
  readonly size?: IconSize;
  readonly pressed?: boolean;
}
export const IconButton = ({ act, label, icon, pressed, ...look }: IconButtonProps) => (
  <button class="icon-button" data-act={act} aria-label={label} aria-pressed={pressed}>
    <Icon id={icon} size="lg" {...look} />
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

interface Option<T extends string> {
  readonly value: T;
  readonly show: ComponentChildren;
  readonly label?: string;
}
/** One of a few options. `act` is a command up to its value: `theme:`. */
export function Segments<T extends string>({
  act,
  value,
  options,
  label
}: {
  readonly act: string;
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
          data-act={act + option.value}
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
  /** Values at which the track is green, amber and red, rising or falling. */
  readonly colours?: readonly [green: number, amber: number, red: number];
  /** The value of the tick below the track. */
  readonly usual?: number;
}
/** A value on a track. */
export function Slider({ slide, colours, usual, ...value }: SliderProps) {
  const [from, to] = value.range;
  const shareOf = (at: number): number => (at - from) / (to - from);
  const isFalling = colours !== undefined && colours[0] > colours[2];
  const [green, amber, red] = (colours ?? []).map(shareOf).map(share => `${100 * (isFalling ? 1 - share : share)}%`);
  return (
    <div
      class="slider"
      data-slide={slide}
      data-colours={colours && (isFalling ? 'falling' : 'rising')}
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

/** An area without data: the icon of what is missing, a crossed cloud, and the reason where there is room. With `act` a tap requests it again. */
export function Blank({
  icon,
  label,
  act,
  size = 'row'
}: {
  readonly icon?: IconName;
  readonly label: string;
  readonly act?: string;
  readonly size?: 'row' | 'tile' | 'pane';
}) {
  const plate = (
    <span>
      {icon && <Icon id={icon} />}
      <Icon id="off" />
      {size !== 'row' && label}
      {act && <Icon id="loop" />}
    </span>
  );
  return act ? (
    <button class="blank" data-size={size} data-act={act} aria-label={label}>
      {plate}
    </button>
  ) : (
    <div class="blank" data-size={size} role="img" aria-label={label} data-hold={label}>
      {plate}
    </div>
  );
}

export const Loading = ({ label }: { readonly label: string }) => (
  <div class="loading" role="status" aria-label={label}>
    <i />
  </div>
);
