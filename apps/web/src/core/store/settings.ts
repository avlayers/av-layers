/** Settings: those of the pilot, which every window shares, and what the map of this window shows. */
import type { WindHeight } from '@av/feed';
import { kmh, PILOTS, type Limits, type PilotId, type Wing } from '@av/pilot';
import { isLayer } from '../link/index.ts';
import { OVERLAYS, S, THEMES, type State } from '../state.ts';
import { each, flag, oneOf, within, type Reader } from './fits.ts';
import { fieldsIn, fieldsOf, type Entry } from './shelf.ts';

const speed = within(0, kmh(200));
const limits = each<Omit<Limits, 'steps'>>({
  wind: speed,
  gust: speed,
  land: speed,
  climb: within(0, 20),
  gap: within(0, 3000)
});
const wing = each<Wing>({ ratio: within(1, 60), speed: within(kmh(10), kmh(200)), sink: within(0, 10) });
const height: Reader<WindHeight> = (value, now) => {
  const { kind, metres } = fieldsOf(value);
  if (kind === 'launch' || kind === 'top') return { kind };
  const isHeight = kind === 'sea' || kind === 'ground';
  return isHeight ? { kind, metres: within(1, 9000)(metres, 'metres' in now ? now.metres : 1500) } : now;
};
const flags = <K extends string>(names: readonly K[]) =>
  Object.fromEntries(names.map(name => [name, flag])) as Record<K, Reader<boolean>>;

const pilotReader = each<Pick<State, 'wing' | 'words' | 'keysOff'>>({ wing, words: flag, keysOff: flag });
const lookReader = each<Pick<State, 'theme' | 'model' | 'above'>>({
  theme: oneOf(THEMES),
  model: (value, now) => (value === null || typeof value === 'string' ? value : now),
  above: flag
});
type Map = State['map'];
const mapReader = each<Omit<Map, 'x' | 'y' | 'k' | 'bare'>>({
  layer: (value, now) => (typeof value === 'string' && isLayer(value) ? value : now),
  fade: within(0, 1),
  height,
  mark: oneOf(['barb', 'arrow']),
  ...flags(['flow', 'marks', 'numbers', 'peaks', ...OVERLAYS])
});

type Settings = Readonly<Record<string, unknown>>;
const pilotNow = (): Settings => ({ pilot: S.pilot, limits: S.limits, ...pilotReader(S, S) });
const mapNow = (): Settings => ({ ...lookReader(S, S), ...mapReader(S.map, S.map) });

/** What a link put in the place of the pilot's own settings. The phone keeps his until he changes one himself. */
let lent: { readonly his: Settings; readonly link: Settings } | null = null;
export function lend(change: () => void): void {
  const now = (): Settings => ({ ...pilotNow(), ...mapNow() });
  const his = now();
  change();
  lent = { his, link: now() };
}
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
function own(settings: Settings): Settings {
  if (!lent) return settings;
  const { his, link } = lent;
  return Object.fromEntries(
    Object.entries(settings).map(([name, value]) => [name, isSame(value, link[name]) ? his[name] : value])
  );
}

export const SETTINGS: readonly Entry[] = [
  {
    key: 'wm.pilot.v1',
    isShared: true,
    write: () => JSON.stringify(own(pilotNow())),
    read(text) {
      const fields = fieldsIn(text);
      S.pilot = oneOf(Object.keys(PILOTS) as PilotId[])(fields['pilot'], S.pilot);
      S.limits = limits(fields['limits'], PILOTS[S.pilot]);
      Object.assign(S, pilotReader(fields, S));
    }
  },
  {
    key: 'wm.map.v1',
    write: () => JSON.stringify(own(mapNow())),
    read(text) {
      const fields = fieldsIn(text);
      Object.assign(S, lookReader(fields, S));
      Object.assign(S.map, mapReader(fields, S.map));
    }
  }
];
