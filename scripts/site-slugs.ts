// Slug tables of a committed launch catalogue version, for `pnpm sites:build` and the web build.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeIndex } from '@av/client/sites';
import { createSiteSlugIndex, type SlugAliases } from '../apps/preview/src/features/sites/site-slug';
import { enrichSitesFromTiles } from '../apps/preview/src/features/sites/site-slug-tiles';

/** Slugs that launches had in earlier catalogue versions, kept so their links still open. */
export const SLUG_ALIASES = new URL('./site-slug-aliases.json', import.meta.url);

export const readSlugAliases = (): SlugAliases => JSON.parse(readFileSync(SLUG_ALIASES, 'utf8')) as SlugAliases;

/** The slug index of the catalogue in `dir`, with `aliases` for old links. */
export function readSlugIndex(dir: string, aliases?: SlugAliases) {
  const read = (file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const sites = enrichSitesFromTiles(decodeIndex(read('index.json')).sites, key => existsSync(join(dir, `${key}.json`)) ? read(`${key}.json`) : undefined);
  return createSiteSlugIndex(sites, aliases);
}

/** One alias a line, so a rebuild's diff shows each old slug it adds or drops. */
export const formatSlugAliases = (aliases: SlugAliases): string =>
  `{\n${Object.entries(aliases).map(([slug, [lat, lon]]) => `  ${JSON.stringify(slug)}: [${lat}, ${lon}]`).join(',\n')}\n}\n`;
