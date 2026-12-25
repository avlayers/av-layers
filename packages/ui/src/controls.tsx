/** The handful of controls every screen is made of. `act` names a command (`open:elfer`); one listener at the root runs it (apps/web/src/shell/hands). */
import type { ComponentChildren } from 'preact';
import type { IconName } from '@av/tokens/icons';
import { chevronsSvg, iconSvg, markSvg, type MarkKind } from './signs.ts';
import { Svg } from './svg.tsx';

export const Icon = ({
  id,
  size,
  weight,
  fill
}: {
  readonly id: IconName;
  readonly size?: number;
  readonly weight?: number;
  readonly fill?: string;
}) => <Svg of={iconSvg(id, size, weight, fill)} />;
export const Mark = ({
  kind,
  size,
  soft,
  inverse,
  label
}: {
  readonly kind: MarkKind;
  readonly size?: number;
  readonly soft?: boolean;
  readonly inverse?: boolean;
  readonly label?: string;
}) => <Svg of={markSvg(kind, size, soft, inverse, label)} />;
export const Chevrons = ({
  climb,
  size,
  color
}: {
  readonly climb: number;
  readonly size?: number;
  readonly color?: string;
}) => <Svg of={chevronsSvg(climb, size, color)} />;

interface Act {
  readonly act: string;
  readonly label: string;
}

/** A round button on the map. `word` is what it calls itself on a first visit. */
export function Fab({
  act,
  label,
  icon,
  on,
  word,
  children
}: Act & {
  readonly icon?: IconName;
  readonly on?: boolean;
  readonly word?: string;
  readonly children?: ComponentChildren;
}) {
  return (
    <button class="fab" data-act={act} aria-label={label} aria-pressed={on}>
      {children ?? <Icon id={icon!} />}
      {word && <em aria-hidden="true">{word}</em>}
    </button>
  );
}

export const IconButton = ({
  act,
  label,
  icon,
  size,
  weight,
  fill,
  pressed
}: Act & {
  readonly icon: IconName;
  readonly size?: number;
  readonly weight?: number;
  readonly fill?: string;
  readonly pressed?: boolean;
}) => (
  <button class="icon-button" data-act={act} aria-label={label} aria-pressed={pressed}>
    <Icon id={icon} size={size} weight={weight} fill={fill} />
  </button>
);

export const Button = ({
  act,
  label,
  tone,
  wide,
  disabled,
  children
}: Act & {
  readonly tone?: 'strong' | 'plan';
  readonly wide?: boolean;
  readonly disabled?: boolean;
  readonly children: ComponentChildren;
}) => (
  <button
    class="button"
    data-act={act}
    aria-label={label}
    data-tone={tone}
    data-wide={wide ? '' : undefined}
    disabled={disabled}
  >
    {children}
  </button>
);

interface Option<T extends string> {
  readonly value: T;
  readonly show: ComponentChildren;
  readonly label?: string;
}
/** One of a few. `act` is a command that ends where the value begins: `shade:`. */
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

/** A number with less and more. `act` is a command that ends where the step begins: `limit:wind,`. */
export function Stepper({
  act,
  icon,
  label,
  value,
  unit
}: Act & { readonly icon: ComponentChildren; readonly value: string; readonly unit?: string }) {
  return (
    <div class="stepper" data-hold={label}>
      {icon}
      <button data-act={`${act}-1`} aria-label={`Less: ${label}`}>
        <Icon id="minus" size={20} weight={2.6} />
      </button>
      <output>
        {value}
        {unit && <small>{unit}</small>}
      </output>
      <button data-act={`${act}1`} aria-label={`More: ${label}`}>
        <Icon id="plus" size={20} weight={2.6} />
      </button>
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

/**
 * A blank spot: nothing to show here right now. It keeps the place of what is missing, with its sign and the crossed cloud of a source
 * that is out. With `act` it can be asked again.
 */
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
  const signs = (
    <span>
      {icon && <Icon id={icon} size={22} weight={2} />}
      <Icon id="off" size={22} weight={2} />
      {act && <Icon id="loop" size={22} weight={2.2} />}
    </span>
  );
  return act ? (
    <button class="blank" data-size={size} data-act={act} aria-label={label}>
      {signs}
    </button>
  ) : (
    <div class="blank" data-size={size} role="img" aria-label={label} data-hold={label}>
      {signs}
    </div>
  );
}

export const Toast = ({ children }: { readonly children: ComponentChildren }) => (
  <div class="toast" role="status">
    {children}
  </div>
);
export const Loading = ({ label }: { readonly label: string }) => (
  <div class="loading" role="status" aria-label={label}>
    <i />
  </div>
);
