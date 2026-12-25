/** Every thing the sky can show, each on the example that shows it best. */
import { WORDS } from '@av/sky';
import { Example } from '../Example.tsx';
import { THINGS, type Thing } from '../words.ts';

function ThingCard({ of: [topic, sky, view] }: { readonly of: Thing }) {
  const { name, see, means, how } = WORDS[topic];
  return (
    <Example id={topic} name={name} sky={sky} view={view} topic={topic}>
      <p>{see}</p>
      <p>
        <b>{means}</b>
      </p>
      <p class="how">{how}</p>
    </Example>
  );
}
export const SkyPage = () => (
  <>
    {THINGS.map(([title, things]) => (
      <section key={title}>
        <h2>{title}</h2>
        <div class="guide-cards">
          {things.map(thing => (
            <ThingCard key={thing[0]} of={thing} />
          ))}
        </div>
      </section>
    ))}
  </>
);
