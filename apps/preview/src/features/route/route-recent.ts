/** The newest route first, without repeats, at most `max`. */
export function withRecent(list: readonly string[], encoded: string, savedMs: number, max = 5): string[] {
  return [`${encoded} ${savedMs}`, ...list.filter(item => item.split(' ')[0] !== encoded)].slice(0, max);
}
