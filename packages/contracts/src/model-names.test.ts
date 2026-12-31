import { expect, it } from 'vitest';
import { modelNames } from './model-names.ts';

it('names models by their labels, as words', () => {
  expect([[], ['rrfs'], ['gfs', 'rrfs'], ['gfs', 'icon-eu', 'hrdps'], ['nope']].map(modelNames)).toEqual(['', 'RRFS', 'GFS and RRFS', 'GFS, ICON-EU and HRDPS', 'nope']);
});
