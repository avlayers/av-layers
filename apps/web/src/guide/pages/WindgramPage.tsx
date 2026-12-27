/** How to read the windgram: its colours, its lines and everything that it can show, each with an example. */
import { shapes, WORDS } from '@av/sky';
import { dots, path, rect, words } from '@av/sky/svg';
import { liftStep, scales } from '@av/tokens';
import { format } from '../../core/format.ts';
import { climbChip } from '../../paint/sky/index.ts';
import { Example } from '../Example.tsx';
import { Art, Line, Text } from '../parts.tsx';
import { CHART_LINES, CHART_ROWS, SKY_TOPICS, type ChartRow, type SkyTopic } from '../words.ts';

const Bands = () => (
  <div class="guide-bands">
    {scales.climb.steps.map((from, i) => (
      <span key={from} data-lift={liftStep(from)}>
        {i ? format().climb(from) : '0'}
      </span>
    ))}
    <small>{format().units.climb}</small>
  </div>
);
const WIND = { speed: 9, from: 250 };
const ROWS: Readonly<Record<ChartRow, () => string>> = {
  climb: () => climbChip(20, format().climb(2.6), 2.6, 40),
  cover: () => rect('cover', { y: 8, width: 40, height: 4 }, { share: 0.9 }),
  ground: () =>
    rect('thumb-ground', { y: 2, width: 40, height: 16 }) +
    words('ground-number', 20, 14, format().degrees(18), { size: 'xs', anchor: 'middle' }),
  humid: () => dots('guide-humid', 5) + rect('', { width: 40, height: 20 }, { fill: 'guide-humid' }),
  barb: () => shapes.barb(28, 14, WIND)
};
const Chart = () => (
  <section>
    <h2>Chart</h2>
    <Line
      sign={null}
      title="Colour: climb rate"
      of={['Core updraft minus sink rate, at each height', 'Pale: no climb rate']}
    />
    <Bands />
    {CHART_LINES.map(([name, title, ...entry]) => (
      <Line key={name} sign={<Art w={40} h={14} of={path(name, 'M2 7H38')} />} title={title} of={entry} />
    ))}
    {CHART_ROWS.map(([id, title, ...entry]) => (
      <Line key={id} sign={<Art w={40} h={20} of={ROWS[id]()} />} title={title} of={entry} />
    ))}
  </section>
);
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
