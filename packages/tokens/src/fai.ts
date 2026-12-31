/** Okabe-Ito FAI sector and closing-ring palette with dash-pattern redundancy for colour-vision deficiency. */

/** `[halo, red, green, blue, ring]` of FAI sectors and closing rings, in both front ends. */
export const FAI_COLORS = {
  dark: ['#0a1524', '#e87ab4', '#ff9640', '#56b4e9', '#fde047'],
  light: ['#ffffff', '#b03070', '#c95b00', '#0072b2', '#a16207']
} as const;

export const FAI_DASHES = [[], [7, 4], [2, 4], [8, 5], []] as const;
export const faiPalette = (dark: boolean) => {
  const [halo, red, green, blue, ring] = dark ? FAI_COLORS.dark : FAI_COLORS.light;
  return [`${halo}${dark ? 'bf' : 'de'}`, red, green, blue, ring, dark ? '2b' : '24', '#facc1521'] as const;
};
