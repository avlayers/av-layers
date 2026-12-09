import { expect, it } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import type { PreviewCommands } from '../../app/preview-commands';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { layerOptions } from '../forecast/forecast-model';
import { FieldRow } from './field-row';

/** The Field row for a build with `layers` and Terrain and wave on. */
function row(layers: Parameters<typeof fixtureBuild>[0] & object, strip: boolean): string {
  const build = fixtureBuild(layers);
  build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  if (strip) delete (build.manifest.descriptors.layers as Partial<typeof build.manifest.descriptors.layers>)['bl-w'];
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build, layers: layerOptions(build), selectedFrame: build.manifest.frames[0]!.id! });
  store.writer.intent({ terrainWave: true });
  return renderToString(<FieldRow store={store} commands={{} as PreviewCommands} />);
}
const ramp = (html: string) => /data-field="bl-convergence"[^>]*>.*?<\/button>/.exec(html)![0].includes('field-ramp');

it('keys Convergence on a build from before the all-motion layer', () => {
  expect(ramp(row({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] }, true))).toBe(true);
  expect(ramp(row({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence', 'bl-w'] }, false))).toBe(true);
});
