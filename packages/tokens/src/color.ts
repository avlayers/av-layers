/** `#rrggbb` as three bytes. */
export const rgb = (hex: string): [red: number, green: number, blue: number] =>
  [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
/** A colour with an opacity from 0 to 1. */
export const fade = (hex: string, opacity: number): string => `rgb(${rgb(hex).join(' ')} / ${opacity})`;
