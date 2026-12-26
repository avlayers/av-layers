/** The look of airspace by its rules: solid for a clearance, dashed for a radio call or a notice. */
import type { ColorName } from './theme.ts';

interface ZoneLook {
  /** Of areas and of plates with white text. */
  readonly fill: ColorName;
  readonly line: ColorName;
  /** px */
  readonly dash: readonly number[];
  /** Opacity of the area in pictures from the side. */
  readonly tint: number;
}
export const zones = {
  ctl: { fill: 'airspace', line: 'airspace-line', dash: [], tint: 0.08 },
  radio: { fill: 'airspace', line: 'airspace-line', dash: [8, 6], tint: 0.04 },
  nogo: { fill: 'no', line: 'no-text', dash: [], tint: 0.12 },
  danger: { fill: 'no', line: 'no-text', dash: [8, 6], tint: 0.05 },
  notice: { fill: 'notam', line: 'notam-line', dash: [3, 6], tint: 0.03 }
} as const satisfies Record<string, ZoneLook>;
export type ZoneName = keyof typeof zones;
