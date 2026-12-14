import { describe, expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { About } from './about';

describe('About', () => {
  it('credits Copernicus DEM GLO-90/30 and links /THIRD_PARTY_NOTICES.txt', () => {
    const html = renderToString(<About view={() => ({ model: null, run: null, time: null })} />);
    expect(html).toContain('Copernicus DEM GLO-90/30');
    expect(html).toContain('href="https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM"');
    expect(html).toContain('href="/THIRD_PARTY_NOTICES.txt"');
  });
});
