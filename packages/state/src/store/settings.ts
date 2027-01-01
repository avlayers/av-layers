/** Settings of the pilot, which all windows share, and settings of the map in this window. */
import { windHeight, type WindHeight } from '@av/feed';
import { DEFAULT_LIMITS, GLIDE_RANGES, LIMIT_RANGES, WING_RANGES, type Limits } from '@av/pilot';
import { themeFrom, xcPolar, xcShape, xcWindow } from '../choices.ts';
import { isLayer } from '../link/index.ts';
import { assign, DRAWINGS, OPACITY, OVERLAYS, S, type GlideSettings, type State } from '../state.ts';
import { ownValue, receive } from './borrowed.ts';
import { each, flag, within, type Reader } from './readers.ts';
import { fieldsIn, fieldsOf, mergeFields, type Entry } from './storage.ts';

const limits = each<Omit<Limits, 'step'>>({
  wind: within(LIMIT_RANGES.wind),
  gust: within(LIMIT_RANGES.gust)
});
const wing = each<GlideSettings>({
  ratio: within(WING_RANGES.ratio),
  speed: within(WING_RANGES.speed),
  sink: within(WING_RANGES.sink),
  goalHeight: within(GLIDE_RANGES.goal)
});
const height: Reader<WindHeight> = (value, now) => {
  const { kind, metres } = fieldsOf(value);
  if (kind === 'top' || kind === 'surface') return { kind };
  if ((kind !== 'sea' && kind !== 'ground') || typeof metres !== 'number') return now;
  return windHeight(kind, metres) ?? now;
};
const flags = <K extends string>(names: readonly K[]) =>
  Object.fromEntries(names.map(name => [name, flag])) as Record<K, Reader<boolean>>;

const pilotReader = each<Pick<State, 'hasLimits' | 'wing' | 'words' | 'hasNoLetterKeys'>>({
  hasLimits: flag,
  wing,
  words: flag,
  hasNoLetterKeys: flag
});
const lookReader = each<Pick<State, 'theme' | 'model' | 'above' | 'hasList'>>({
  theme: themeFrom,
  model: (value, now) => (value === null || typeof value === 'string' ? value : now),
  above: flag,
  hasList: flag
});
type Map = State['map'];
const mapReader = each<Omit<Map, 'x' | 'y' | 'k' | 'hidesLayer'>>({
  layer: (value, now) => (typeof value === 'string' && isLayer(value) ? value : now),
  opacity: within(OPACITY),
  height,
  ...flags([...DRAWINGS, ...OVERLAYS])
});

type Settings = Readonly<Record<string, unknown>>;
const NO_LIMITS: Limits = { wind: NaN, gust: NaN };
/** Whether all limits are stored and valid. */
const isComplete = (stored: unknown): boolean => Object.values(limits(stored, NO_LIMITS)).every(Number.isFinite);
const pilotNow = (): Settings => ({ limits: S.limits, ...pilotReader(S, S), xcPolar: S.xc.polar });
const mapNow = (): Settings => ({
  ...lookReader(S, S),
  ...mapReader(S.map, S.map),
  xcShape: S.xc.shape,
  xcWindow: S.xc.window,
  xcHatches: S.xc.hatches,
  xcStart: S.xc.start
});

export const settingsNow = (): Settings => ({ ...pilotNow(), ...mapNow() });
const textOf = (settings: Settings): string =>
  JSON.stringify(Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, ownValue(name, value)])));

export const SETTINGS: readonly Entry[] = [
  {
    key: 'wm.pilot.v1',
    isShared: true,
    isUserData: true,
    write: () => textOf(pilotNow()),
    merge: (before, own, latest) => JSON.stringify(mergeFields(fieldsIn(before), fieldsIn(own), fieldsIn(latest))),
    read(text) {
      const fields = fieldsIn(text);
      assign(S, pilotReader(fields, S));
      S.limits = limits(fields['limits'], DEFAULT_LIMITS);
      /* the storage can be cleared, or damaged */
      S.hasLimits &&= isComplete(fields['limits']);
      S.xc = { ...S.xc, polar: receive('xcPolar', S.xc.polar, xcPolar(fields['xcPolar'], undefined)) };
    }
  },
  {
    key: 'wm.map.v2',
    write: () => textOf(mapNow()),
    read(text) {
      const fields = fieldsIn(text);
      assign(S, lookReader(fields, S));
      assign(S.map, mapReader(fields, S.map));
      const { shape, window: win, hatches, start } = S.xc;
      S.xc = {
        ...S.xc,
        shape: xcShape(fields['xcShape'], shape),
        window: xcWindow(fields['xcWindow'], win),
        hatches: flag(fields['xcHatches'], hatches),
        start: xcWindow(fields['xcStart'], start)
      };
    }
  }
];
