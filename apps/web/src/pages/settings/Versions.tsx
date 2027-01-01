/** The switch between the versions of the app. It opens the same view in the other one (docs/swap.md). */
import { useEffect, useState } from 'preact/hooks';
import { Segments } from '@av/ui';
import { loadVersions, type AppVersion } from '@av/versions';
import './commands.ts';
import { Row } from '../../parts/Line.tsx';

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
