/** Okabe-Ito FAI sector and closing-ring palette with dash-pattern redundancy for colour-vision deficiency. */
import { FAI_COLORS } from '@av/contracts/fai';

export const FAI_DASHES = [[], [7, 4], [2, 4], [8, 5], []] as const;
export const faiPalette = (dark: boolean) => {
  const [halo, red, green, blue, ring] = dark ? FAI_COLORS.dark : FAI_COLORS.light;
  return [`${halo}${dark ? 'bf' : 'de'}`, red, green, blue, ring, dark ? '2b' : '24', '#facc1521'] as const;
};
