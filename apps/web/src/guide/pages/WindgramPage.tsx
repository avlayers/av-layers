/** Everything the pictures of the sky can show, each with an example. */
import { WORDS } from '@av/sky';
import { Example } from '../Example.tsx';
import { Text } from '../parts.tsx';
import { SKY_TOPICS, type SkyTopic } from '../words.ts';

function TopicCard({ of: [topic, sky, view] }: { readonly of: SkyTopic }) {
  const { name, see, means, how } = WORDS[topic];
  return (
    <Example id={topic} name={name} sky={sky} view={view} topic={topic}>
      <Text of={see} />
      <p>
        <b>{means}</b>
      </p>
      <Text of={how} isHow />
    </Example>
  );
}
export const WindgramPage = () => (
  <>
    {SKY_TOPICS.map(([title, topics]) => (
      <section key={title}>
        <h2>{title}</h2>
        <div class="guide-cards">
          {topics.map(topic => (
            <TopicCard key={topic[0]} of={topic} />
          ))}
        </div>
      </section>
    ))}
  </>
);
