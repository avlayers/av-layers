/** How to read the windgram: its colours, its lines and everything that it can show, each with an example. */
import { NAMES, WORDS } from '@av/sky';
import { format } from '@av/state/view';
import { Svg } from '@av/ui';
import {
  CHART_CLOUDS,
  CHART_LINES,
  CHART_ROWS,
  CLIMB_RATE,
  climbSteps,
  cloudSample,
  lineSample,
  rowSample
} from '@av/charts';
import { Example } from '../Example.tsx';
import { Barbs, Line, Text } from '../parts.tsx';
import { SKY_TOPICS, type SkyTopic } from '../words.ts';

const Bands = () => (
  <div class="guide-bands">
    {climbSteps(format()).map(({ step, text }) => (
      <span key={text} data-lift={step}>
        {text}
      </span>
    ))}
    <small>{format().units.climb}</small>
  </div>
);
const Clouds = () => (
  <div class="guide-clouds">
    {CHART_CLOUDS.map((cloud, i) => (
      <figure key={cloud.name}>
        <Svg of={cloudSample(cloud, i)} />
        <figcaption>{cloud.name}</figcaption>
      </figure>
    ))}
  </div>
);
const Chart = () => (
  <section>
    <h2>Chart</h2>
    <Line sign={null} title="Colour: climb rate" of={[CLIMB_RATE]} />
    <Bands />
    <Clouds />
    {CHART_LINES.map(([name, title, ...entry]) => (
      <Line key={name} sign={<Svg of={lineSample(name)} />} title={title} of={entry} />
    ))}
    {CHART_ROWS.map(([id, title, ...entry]) => (
      <Line key={id} sign={<Svg of={rowSample(id, format())} />} title={title} of={entry} />
    ))}
    <Barbs />
  </section>
);
function TopicCard({ of: [topic, sky, view] }: { readonly of: SkyTopic }) {
  const { see, means, how } = WORDS[topic];
  return (
    <Example id={topic} name={NAMES[topic]} sky={sky} view={view} topic={topic}>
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
    <Chart />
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
