import { expect, it } from 'vitest';
import { promisesUnservedAreas } from '../../test/same.ts';
import { createLiveFeed } from './index.ts';

it('says whether it saves areas without loading anything', () => {
  let fetches = 0;
  const fetch = async (): Promise<Response> => {
    fetches++;
    return new Response('[]');
  };
  const live = createLiveFeed({ api: 'https://example.test', fetch });
  try {
    expect(live.savesAreas).toBe(false);
    expect(fetches).toBe(0);
    expect(promisesUnservedAreas(live)).toBe(false);
  } finally {
    live.dispose();
  }
});
