import type { Site } from './client-sites.ts';

const TOWN_LETTERS = 4;
const folded = new WeakMap<readonly Site[], Keys>();

/** Letters that NFD leaves whole, as typed on a keyboard without them. */
const PLAIN: Record<string, string> = { ø: 'o', ł: 'l', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i', đ: 'd', ð: 'd', þ: 'th' };

/** Lower case without accents, every run of punctuation or spaces one space: "Sørli (Nord)" is "sorli nord". */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[øłßæœıđðþ]/g, letter => PLAIN[letter]!).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Spellings typed for one another; each stands for the rest as a whole name word. */
const ALIKE = [['st', 'saint', 'sainte', 'sankt'], ['mt', 'mont', 'monte', 'mount', 'mountain']];
/** A typed word this long may be one letter off when nothing matches as typed. */
const TYPO_LETTERS = 6;

export type CountryLabel = (code: string) => string;
interface Keys { readonly name: string[]; readonly area: string[]; readonly label: CountryLabel | undefined }

/** Folded names (with the English name) and areas (region, its English name, country) per `sites` array, built once. */
function keysOf(sites: readonly Site[], label?: CountryLabel): Keys {
  let keys = folded.get(sites);
  if (!keys || keys.label !== label) {
    keys = { name: [], area: [], label };
    const areas = new Map<string, string>();
    for (const site of sites) {
      const id = `${site.region}|${site.country}`;
      let area = areas.get(id);
      if (area === undefined) {
        const country = site.country ? countryName(site.country) : '';
        const alias = site.country && label ? label(site.country) : '';
        area = fold(`${site.region ?? ''} ${site.regionEnglish ?? ''} ${country} ${alias === country ? '' : alias}`);
        areas.set(id, area);
      }
      keys.name.push(fold(site.english ? `${site.name} ${site.english}` : site.name));
      keys.area.push(area);
    }
    folded.set(sites, keys);
  }
  return keys;
}

/** Folds the names of `sites` ahead of the first search. */
export function prepareSearch(sites: readonly Site[], label?: CountryLabel): void { keysOf(sites, label); }

const starts = (key: string, word: string) => key.startsWith(word) || key.includes(` ${word}`);
const whole = (key: string, word: string) => ` ${key} `.includes(` ${word} `);

/** Whether `a` becomes `b` by at most one inserted, dropped, changed or swapped letter. */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const rest = (x: number, y: number) => a.slice(i + x) === b.slice(i + y);
  return rest(1, 1) || rest(1, 0) || rest(0, 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && rest(2, 2));
}

/** Whether a word of `key` begins like `word` give or take one letter after the first. */
function startsNearly(key: string, word: string): boolean {
  for (const token of key.split(' ')) {
    if (token[0] !== word[0]) continue;
    for (let length = word.length - 1; length <= word.length + 1; length++) if (oneOff(word, token.slice(0, length))) return true;
  }
  return false;
}

interface MatchOptions {
  readonly priority?: (place: Site) => number;
  readonly extra?: readonly Site[];
  readonly label?: CountryLabel;
  readonly country?: string | undefined;
}

/** Name matches before each caller limits the rows. The optional country also scopes the spelling fallback. */
export function matchSites(sites: readonly Site[], places: readonly Site[], query: string, { priority, extra = [], label, country }: MatchOptions = {}) {
  const text = fold(query), words = text.split(' ').filter(Boolean);
  if (!words.length) return null;
  const townKeys = keysOf(places), alike = words.map(word => ALIKE.find(list => list.includes(word)));
  const named = (name: string, w: number) => starts(name, words[w]!) || alike[w]?.some(other => whole(name, other));
  // 0: every word is a whole name word, 1: every word starts one, 2: a word is found only in the region or country, 3: a word sits mid-name.
  const ranked: Site[][] = [[], [], [], []];
  const lists = extra.length ? [sites, extra] : [sites];
  for (const list of lists) {
    const keys = keysOf(list, label);
    for (let i = 0; i < list.length; i++) {
      if (country && list[i]!.country !== country) continue;
      const name = keys.name[i]!;
      let rank = 0, nearMiss = false, namedCount = 0;
      for (let w = 0; w < words.length && rank >= 0; w++) {
        const word = words[w]!;
        if (named(name, w)) { namedCount++; rank = Math.max(rank, whole(name, word) || alike[w] ? 0 : 1); }
        else if (starts(keys.area[i]!, word)) rank = Math.max(rank, 2);
        else if (name.includes(word)) rank = 3;
        else if (!nearMiss && words.length >= 3 && word.length >= 2 && name.split(' ').some(token => token.length >= 2 && oneOff(word, token))) { nearMiss = true; rank = Math.max(rank, 1); }
        else rank = -1;
      }
      if (nearMiss && namedCount < 2) rank = -1;
      if (rank >= 0) ranked[rank]!.push(list[i]!);
    }
  }
  const towns = [];
  for (let i = 0; i < places.length; i++) {
    const key = townKeys.name[i]!;
    if (key !== text && (text.length < TOWN_LETTERS || !key.startsWith(text))) continue;
    const place = places[i]!;
    if (country && place.country !== country) continue;
    towns.push({ place, whole: key === text, away: priority?.(place) ?? 0 });
  }
  towns.sort((a, b) => Number(b.whole) - Number(a.whole) || a.away - b.away);
  if (!towns.length && ranked.every(list => !list.length) && words.some(word => word.length >= TYPO_LETTERS)) {
    for (const list of lists) {
      const keys = keysOf(list, label);
      for (let i = 0; i < list.length; i++) {
        if (country && list[i]!.country !== country) continue;
        const name = keys.name[i]!;
        if (words.every((word, w) => named(name, w) || word.length >= TYPO_LETTERS && startsNearly(name, word))) ranked[0]!.push(list[i]!);
      }
    }
    return { ranked, towns, similar: true };
  }
  return { ranked, towns, similar: false };
}

let regions: Intl.DisplayNames | null | undefined;
/** The country's name in the browser's language, or the code where the browser has none. */
export function countryName(code: string): string {
  if (regions === undefined) { try { regions = new Intl.DisplayNames(undefined, { type: 'region' }); } catch { regions = null; } }
  try { return regions?.of(code) ?? code; } catch { return code; }
}
