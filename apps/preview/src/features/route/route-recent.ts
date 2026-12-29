/** The newest route first, without repeats, at most five. */
export function withRecent(list: readonly string[], encoded: string, savedMs: number, controlled = false): string[] {
  return [`${encoded} ${savedMs}${controlled ? ' 1' : ''}`, ...list.filter(item => item.split(' ')[0] !== encoded)].slice(0, 5);
}
