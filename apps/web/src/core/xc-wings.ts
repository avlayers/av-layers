/** Short wing labels and selector options for XC reach and route controls. */
import { XC_POLARS_LIST, type XcPolar } from '@av/feed';

export const XC_WING_NAMES: Readonly<Record<XcPolar, string>> = {
  'pg-club': 'Club',
  'pg-sport': 'Sport',
  'pg-comp': 'Comp',
  'hang-glider': 'HG'
};

export const XC_WING_OPTIONS: readonly { readonly value: XcPolar; readonly show: string }[] = /* @__PURE__ */ (() =>
  XC_POLARS_LIST.map(value => ({ value, show: XC_WING_NAMES[value] })))();
