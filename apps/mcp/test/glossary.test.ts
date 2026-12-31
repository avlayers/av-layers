import { afterAll, expect, it, vi } from 'vitest';

// The rating's gust hazard moved from 50 to 55 km/h: what the assistant is told moves with it.
vi.mock('@av/soaring/parameters', async original => {
  const own = await original<typeof import('@av/soaring/parameters')>();
  return { ...own, STAR_RATING_PARAMETERS: { ...own.STAR_RATING_PARAMETERS, gustHazardKmh: 55 } };
});

// Files share modules here: leave the real limits to the next one.
afterAll(() => { vi.doUnmock('@av/soaring/parameters'); vi.resetModules(); });

it('explains the rating\'s own limits, not ones typed beside them', async () => {
  // Other files may have loaded the texts already, before the mock.
  vi.resetModules();
  const [{ catalogAnswer }, { INSTRUCTIONS }] = await Promise.all([import('../src/forecast.ts'), import('../src/instructions.ts')]);
  const { glossary } = await catalogAnswer({} as never, { place: null, words: ['hazards', 'cautions'] }, { now: () => 0, signal: new AbortController().signal });
  expect(glossary?.hazards).toContain('gusts (55 km/h or more on v19 runs; 44 km/h on legacy runs)');
  expect(glossary?.cautions).toContain('36-54.9 km/h gusts');
  expect(INSTRUCTIONS).toContain('gust cautions 36 km/h, hazards 55 km/h, 44 on earlier runs');
});
