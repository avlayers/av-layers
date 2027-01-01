/** The switch between the versions of the app. It opens the same view in the other one (docs/swap.md). */
import { useEffect, useState } from 'preact/hooks';
import { canSaveAreas } from '@av/state/view';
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
        <div class="segments" role="group" aria-label="Version">
          {versions.map(({ name, path }) => (
            <button key={name} data-act={`version:${path}`} aria-pressed={name === OWN}>
              {name}
            </button>
          ))}
        </div>
      </Row>
      {!canSaveAreas() && versions.some(({ name }) => name === 'v1') && <p class="words">Use v1 for offline areas.</p>}
    </section>
  );
}
