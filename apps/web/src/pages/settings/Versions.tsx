/** The switch between the versions of the app. It opens the same view in the other one (docs/swap.md). */
import { useEffect, useState } from 'preact/hooks';
import { clockNow, define, routeRun, S } from '@av/state';
import { writeLink } from '@av/state/link';
import { Segments } from '@av/ui';
import { loadVersions, type AppVersion } from '@av/versions';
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
          act={path => `version:${path}`}
          label="Version"
          value={own.path}
          options={versions.map(({ name, path }) => ({ value: path, show: name }))}
        />
      </Row>
    </section>
  );
}
define({
  version: path => location.assign(`${path}${writeLink(S, clockNow(), { run: routeRun() })}`)
});
