/** Example days, checked against the limits of the pilot. */
import { valueOf } from '@av/feed';
import { limitsNow } from '../../core/limits.ts';
import { Example } from '../Example.tsx';
import { skies } from '../skies/library.ts';
import type { Sky } from '../skies/packed.ts';
import { TALL } from '../words.ts';

/** Height of the picture of most days, m above the ground. */
const UP = 3400;
function DayCard({ of: { id, name: title } }: { readonly of: Sky }) {
  const [name = '', model] = title.split(' · ');
  const view = { up: TALL[id] ?? UP, key: `day${id}` };
  return (
    <Example id={`day-${id}`} name={name} sky={id} view={view} topic={id} limits={limitsNow()}>
      {model && <p class="how">{model}</p>}
    </Example>
  );
}
const GROUPS = [
  ['recorded', 'Recorded days'],
  ['typical', 'Typical days'],
  ['other', 'Other weather']
] as const;
export const DaysPage = () => (
  <>
    {GROUPS.map(([kind, title]) => (
      <section key={kind}>
        <h2>{title}</h2>
        <div class="guide-cards">
          {(valueOf(skies()) ?? [])
            .filter(sky => sky.kind === kind)
            .map(sky => (
              <DayCard key={sky.id} of={sky} />
            ))}
        </div>
      </section>
    ))}
  </>
);
