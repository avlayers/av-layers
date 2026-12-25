/**
 * The offset of a time zone from UTC. `@av/client` has the same function, but in a file that also contains the grids of all models; this one
 * is in the first file of the app. clock.test.ts compares the two.
 */
const QUARTER_MS = 900_000;
const KEPT = 4096;
interface Zone {
  readonly format: Intl.DateTimeFormat | null;
  readonly ahead: Map<number, number>;
}
const zones = new Map<string, Zone>();

function open(name: string): Zone {
  let format: Intl.DateTimeFormat | null = null;
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: name,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    /* an unknown name counts as UTC */
  }
  const zone = { format, ahead: new Map<number, number>() };
  zones.set(name, zone);
  return zone;
}
/** Milliseconds ahead of UTC at a moment. Clocks change only at a quarter of an hour, so results are cached by quarter. */
export function aheadOf(ms: number, name: string): number {
  const { format, ahead } = zones.get(name) ?? open(name);
  const quarter = Math.floor(ms / QUARTER_MS);
  if (!format || !Number.isFinite(quarter)) return 0;
  let found = ahead.get(quarter);
  if (found === undefined) {
    const at = quarter * QUARTER_MS;
    const shown = Object.fromEntries(
      format.formatToParts(at).map(({ type, value }) => [type, Number(value)])
    ) as Readonly<Record<'year' | 'month' | 'day' | 'hour' | 'minute', number>>;
    found = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute) - at;
    if (ahead.size >= KEPT) ahead.clear();
    ahead.set(quarter, found);
  }
  return found;
}
