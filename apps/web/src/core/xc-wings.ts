/** Short wing labels and selector options for XC reach and route controls. */
import { XC_POLARS_LIST, type XcPolar } from '@av/feed';
import { XC_SHAPES, XC_WING_NAMES, XC_WINDOWS } from './state.ts';

export { XC_SHAPES, XC_WING_NAMES, XC_WINDOWS };

export const XC_WING_OPTIONS: readonly { readonly value: XcPolar; readonly show: string; readonly label?: string }[] =
  XC_POLARS_LIST.map(value => ({
    value,
    show: XC_WING_NAMES[value],
    ...(value === 'hang-glider' && { label: 'HG: Hang glider' })
  }));
