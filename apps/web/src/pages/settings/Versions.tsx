/** The switch between the versions of the app. It opens the same view in the other one (docs/swap.md). */
import { useEffect, useState } from 'preact/hooks';
import { latLon } from '@av/pilot';
import { Segments } from '@av/ui';
import { loadVersions, type AppVersion } from '@av/versions';
import { clockNow } from '../../core/clock.ts';
import { runAt } from '../../core/forecast.ts';
import { writeLink } from '../../core/link/index.ts';
import { define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { Row } from './Row.tsx';

const OWN = 'v2';
export function Versions() {
  const [versions, setVersions] = useState<readonly AppVersion[]>([]);
  useEffect(() => void loadVersions().then(setVersions), []);
  const own = versions.find(({ name }) => name === OWN);
  if (!own || versions.length < 2) return null;
  return (
    <section>
      <Row name="Version">
        <Segments
          act="version:"
          label="Version"
          value={own.path}
          options={versions.map(({ name, path }) => ({ value: path, show: name }))}
        />
      </Row>
    </section>
  );
}
define({
  version(path) {
    const run = S.route.points[0] ? runAt(latLon(S.route.points[0]), S.t) : null;
    location.assign(`${path}${writeLink(S, clockNow(), { run })}`);
  }
});
