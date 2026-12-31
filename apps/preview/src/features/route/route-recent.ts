/** The newest route first, without repeats or the entry it `replaces`, at most five. */
export function withRecent(list: readonly string[], encoded: string, savedMs: number, controlled = false, replaces: string | null = null): string[] {
  return [`${encoded} ${savedMs}${controlled ? ' 1' : ''}`, ...list.filter(item => { const route = item.split(' ')[0]; return route !== encoded && route !== replaces; })].slice(0, 5);
}
