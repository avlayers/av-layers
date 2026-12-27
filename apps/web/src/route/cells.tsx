/** The air on the way: the wind along the route, and the climb rate. */
import { isHeadwind, signed } from '@av/pilot';
import { UNKNOWN } from '@av/sky';
import { liftStep } from '@av/tokens';
import { Icon } from '@av/ui';
import { format } from '../core/format.ts';

/** `of`: positive with the wind, negative against it, m/s. */
export const Push = ({ of }: { readonly of: number | null }) => (
  <span data-verdict={of !== null && isHeadwind(of) ? 'care' : undefined}>
    <Icon id="wind" size="sm" />
    {of === null ? UNKNOWN : signed(of, format().wind)}
  </span>
);
export const Climb = ({ rate }: { readonly rate: number | null }) => (
  <span data-lift={liftStep(rate ?? 0)}>
    <Icon id="lift" size="sm" />
    {rate === null ? UNKNOWN : format().climb(rate)}
  </span>
);
