/** Example days, checked against the limits of the pilot. */
import { valueOf } from '@av/feed';
import { limitsNow } from '../../core/limits.ts';
import { Example } from '../Example.tsx';
import { skies } from '../skies/library.ts';
import type { Sky } from '../skies/packed.ts';
import { RARE, TALL } from '../words.ts';

/** Height of the picture of most days, m above the ground. */
const UP = 3400;
function DayCard({ of: { id, name: title } }: { readonly of: Sky }) {
  const [name = '', model] = (RARE[id] ?? title).split(' · ');
  const view = { up: TALL[id] ?? UP, key: `day${id}` };
  return (
    <Example id={`day-${id}`} name={name} sky={id} view={view} topic={id} limits={limitsNow()}>
      {model && <p class="how">{model}</p>}
    </Example>
  );
}
function groups(): readonly { readonly title: string; readonly days: readonly Sky[] }[] {
  const all = valueOf(skies()) ?? [];
  const isRare = ({ id }: Sky): boolean => id in RARE;
  return [
    { title: 'Recorded days', days: all.filter(({ real }) => real) },
    { title: 'Typical days', days: all.filter(sky => !sky.real && !isRare(sky)) },
    { title: 'Rare cases', days: all.filter(isRare) }
  ];
}
export const DaysPage = () => (
  <>
    {groups().map(({ title, days }) => (
      <section key={title}>
        <h2>{title}</h2>
        <div class="guide-cards">
          {days.map(sky => (
            <DayCard key={sky.id} of={sky} />
          ))}
        </div>
      </section>
    ))}
  </>
);
