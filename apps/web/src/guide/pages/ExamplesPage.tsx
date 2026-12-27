/** Example days, checked against the limits of the pilot. */
import { valueOf } from '@av/feed';
import { topicOf, WORDS, type Found } from '@av/sky';
import { limitsNow } from '../../core/limits.ts';
import { Example } from '../Example.tsx';
import { Line } from '../parts.tsx';
import { dayOf, skies } from '../skies/library.ts';
import type { Sky } from '../skies/packed.ts';
import { TALL } from '../words.ts';

/** What there is in the sky of a day, and what it means for a flight. */
function Meanings({ id }: Pick<Sky, 'id'>) {
  const topics = dayOf(id).features.flatMap(({ kind, layers }) =>
    layers.map(layer => topicOf({ kind, layer } as Found))
  );
  return [...new Set(topics)].map(topic => (
    <Line key={topic} sign={null} title={WORDS[topic].name} of={[WORDS[topic].means]} />
  ));
}
function DayCard({ of: { id, name: title } }: { readonly of: Sky }) {
  const [name = '', model] = title.split(' · ');
  const view = { up: TALL[id], key: `day${id}` };
  return (
    <Example id={`day-${id}`} name={name} sky={id} view={view} limits={limitsNow()}>
      {model && <p class="how">{model}</p>}
      <Meanings id={id} />
    </Example>
  );
}
const GROUPS = [
  ['typical', 'Typical days'],
  ['other', 'Other weather'],
  ['recorded', 'Recorded days']
] as const;
export const ExamplesPage = () => (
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
