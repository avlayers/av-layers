/** `#rrggbb` as three bytes. */
export const rgb = (hex: string): [red: number, green: number, blue: number] =>
  [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
const hexOf = (bytes: readonly number[]): string =>
  `#${bytes.map(byte => Math.round(byte).toString(16).padStart(2, '0')).join('')}`;
/** This many colours, evenly spread between those of a list. */
export function between(colors: readonly string[], count: number): readonly string[] {
  return Array.from({ length: count }, (_, i) => {
    const at = (i / (count - 1)) * (colors.length - 1);
    const from = Math.min(Math.floor(at), colors.length - 2);
    const [a, b] = [rgb(colors[from]!), rgb(colors[from + 1]!)];
    return hexOf(a.map((byte, channel) => byte + (b[channel]! - byte) * (at - from)));
  });
}
/** A colour with an opacity from 0 to 1. */
export const fade = (hex: string, opacity: number): string => `rgb(${rgb(hex).join(' ')} / ${opacity})`;
