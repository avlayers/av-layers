/**
 * The HTTP client alone, for the forecast serving check. Forecast publication is superseded by changes to the files this
 * entry reaches (scripts/publication-paths.test.ts keeps PUBLICATION_PATHS equal to that closure), not by map or UI changes.
 */
export * from './client-types.ts';
export * from './client-api.ts';
